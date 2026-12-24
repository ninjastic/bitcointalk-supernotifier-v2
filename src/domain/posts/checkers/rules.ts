import { NotificationType } from '##/domain/notifications/notifications';
import type {
  Post,
  User,
  PostVersion,
  TrackedUser,
  TrackedTopic,
  TrackedTopicUser,
  TrackedBoard,
  AdvancedMatchWithRelations,
} from '##/platform/db/types';
import type { MentionType } from '##/platform/queues/types';
import type { TrackedBoardTopicChecks } from './telegram/tracked-board-topics';
import type { PreparedAdvancedMatch } from './telegram/prepared-checker-data';
import {
  getIgnoreFlags,
  createMentionRegex,
  getCachedRegex,
  isUserMentionedInPreparedContent,
  preparePostMentionContent,
  type NotificationIgnoreIndex,
  type NotificationIgnorePolicy,
} from '##/platform/forum/utils';

export { getIgnoreFlags };

export const IGNORE_POLICIES = {
  default: {},
  trackedTopic: { checkIgnoredTopic: false, checkIgnoredBoard: false },
  trackedBoard: { checkIgnoredTopic: false, checkIgnoredBoard: false },
  trackedUser: { checkIgnoredAuthor: false, checkIgnoredTopic: false, checkIgnoredBoard: false },
} as const;

interface RuleContext {
  post: Post;
  user: User;
  ignoreIndex: NotificationIgnoreIndex;
}

export type AdvancedRule = Pick<
  AdvancedMatchWithRelations,
  'id' | 'telegram_id' | 'name' | 'title_regex' | 'content_regex' | 'only_topics'
> & {
  authors: Array<{ author: string }>;
  boards: Array<{ board_id: number }>;
  topics: Array<{ topic_id: number }>;
};

export interface ExplainMatcherResult {
  type: NotificationType;
  label: string;
  status: 'would_notify' | 'suppressed' | 'no_match';
  mentionType?: MentionType;
  reasons: string[];
}

function matcherResult(
  type: NotificationType,
  label: string,
  status: ExplainMatcherResult['status'],
  reasons: string[],
): ExplainMatcherResult {
  return { type, label, status, reasons };
}

export function formatIgnoreReasons(
  post: Post,
  ignores: ReturnType<typeof getIgnoreFlags>,
  policy: NotificationIgnorePolicy = IGNORE_POLICIES.default,
): string[] {
  const reasons: string[] = [];
  if (ignores.isUserBlocked) reasons.push('User is marked blocked');
  if (ignores.isSameUsername) reasons.push('Post author matches user username (self-author)');
  if (ignores.isSameUid) reasons.push('Post author_uid matches user user_id (self-author)');
  if ((policy.checkIgnoredAuthor ?? true) && ignores.isAuthorIgnored) {
    reasons.push(`Author "${post.author}" is ignored by user`);
  }
  if ((policy.checkIgnoredTopic ?? true) && ignores.isTopicIgnored) {
    reasons.push(`Topic #${post.topic_id} is ignored by user`);
  }
  if ((policy.checkIgnoredBoard ?? true) && ignores.isBoardIgnored) {
    reasons.push(`Board #${post.board_id} is ignored by user`);
  }
  return reasons;
}

// Most production candidates miss. Reuse the result and skip diagnostic matching.
const noMention = matcherResult(NotificationType.POST_MENTION, 'Mention', 'no_match', []);
export function evaluateMentionRule(
  ctx: RuleContext & {
    prepared: ReturnType<typeof preparePostMentionContent>;
    versions?: PostVersion[];
    explain?: boolean;
  },
): ExplainMatcherResult {
  const { versions = [], user } = ctx;
  const label = 'Mention';

  if (user.is_group) {
    return matcherResult(NotificationType.POST_MENTION, label, 'no_match', [
      'Groups are excluded from mention matching',
    ]);
  }
  if (!user.enable_mentions) {
    return matcherResult(NotificationType.POST_MENTION, label, 'no_match', [
      'enable_mentions is disabled',
    ]);
  }
  if (!user.username) {
    return matcherResult(NotificationType.POST_MENTION, label, 'no_match', [
      'User has no forum username configured',
    ]);
  }

  const actualMention = isUserMentionedInPreparedContent(
    ctx.prepared,
    user,
    user.enable_only_direct_mentions,
    user.enable_ignore_nested_quotes,
  );
  if (!ctx.explain && !actualMention.isMentioned && !versions.length) return noMention;
  const relaxedMention =
    ctx.explain && isUserMentionedInPreparedContent(ctx.prepared, user, false, false);

  let versionActualHit: { versionId: string; mentionType: MentionType } | null = null;
  let versionRelaxedHit: { versionId: string; mentionType: MentionType } | null = null;
  for (const v of versions) {
    if (!v.new_content || v.deleted) continue;
    const vp = preparePostMentionContent(v.new_content);
    if (!versionActualHit) {
      const va = isUserMentionedInPreparedContent(
        vp,
        user,
        user.enable_only_direct_mentions,
        user.enable_ignore_nested_quotes,
      );
      if (va.isMentioned && va.mentionType) {
        versionActualHit = { versionId: v.id, mentionType: va.mentionType };
      }
    }
    if (ctx.explain && !versionRelaxedHit) {
      const vr = isUserMentionedInPreparedContent(vp, user, false, false);
      if (vr.isMentioned && vr.mentionType) {
        versionRelaxedHit = { versionId: v.id, mentionType: vr.mentionType };
      }
    }
  }

  if (actualMention.isMentioned || versionActualHit) {
    const ignores = getIgnoreFlags(ctx.post, ctx.user, ctx.ignoreIndex);
    const ignoreReasons = formatIgnoreReasons(ctx.post, ignores, IGNORE_POLICIES.default);
    if (ignoreReasons.length) {
      return matcherResult(NotificationType.POST_MENTION, label, 'suppressed', ignoreReasons);
    }
    return {
      ...matcherResult(NotificationType.POST_MENTION, label, 'would_notify', [
        actualMention.isMentioned
          ? `Matched in post content (${actualMention.mentionType})`
          : `Matched in edited post version ${versionActualHit!.versionId} (${versionActualHit!.mentionType})`,
      ]),
      mentionType: actualMention.mentionType ?? versionActualHit?.mentionType,
    };
  }

  if (relaxedMention?.isMentioned || versionRelaxedHit) {
    const reasons: string[] = [];
    const ignoreNestedOnly = isUserMentionedInPreparedContent(
      ctx.prepared,
      user,
      user.enable_only_direct_mentions,
      false,
    );
    const directOnlyCheck = isUserMentionedInPreparedContent(
      ctx.prepared,
      user,
      false,
      user.enable_ignore_nested_quotes,
    );
    if (user.enable_only_direct_mentions && directOnlyCheck.isMentioned) {
      reasons.push(
        `Blocked by enable_only_direct_mentions (matched as "${directOnlyCheck.mentionType}")`,
      );
    }
    if (user.enable_ignore_nested_quotes && ignoreNestedOnly.isMentioned) {
      reasons.push(
        `Blocked by enable_ignore_nested_quotes (matched as "${ignoreNestedOnly.mentionType}")`,
      );
    }
    if (!reasons.length) {
      const relaxedType =
        relaxedMention?.mentionType ?? versionRelaxedHit?.mentionType ?? 'unknown';
      reasons.push(`Matched only under relaxed mention settings (${relaxedType})`);
    }
    return matcherResult(NotificationType.POST_MENTION, label, 'suppressed', reasons);
  }

  return matcherResult(NotificationType.POST_MENTION, label, 'no_match', [
    'Username and aliases not found in post or edited versions',
  ]);
}

export function evaluateTrackedTopicRule(
  ctx: RuleContext & { trackedTopic: TrackedTopic | null; trackedTopicUsers: TrackedTopicUser[] },
): ExplainMatcherResult {
  const { post, user, trackedTopic, trackedTopicUsers } = ctx;
  const label = 'Tracked Topic';
  if (
    !trackedTopic ||
    trackedTopic.telegram_id !== user.telegram_id ||
    trackedTopic.topic_id !== post.topic_id
  ) {
    return matcherResult(NotificationType.TRACKED_TOPIC, label, 'no_match', [
      `User is not tracking topic #${post.topic_id}`,
    ]);
  }

  const ignores = getIgnoreFlags(ctx.post, ctx.user, ctx.ignoreIndex);
  const ignoreReasons = formatIgnoreReasons(ctx.post, ignores, IGNORE_POLICIES.trackedTopic);
  if (ignoreReasons.length) {
    return matcherResult(NotificationType.TRACKED_TOPIC, label, 'suppressed', ignoreReasons);
  }

  const whitelist = trackedTopicUsers.map((row) => row.username);
  if (
    whitelist.length &&
    !whitelist.some((name) => name.toLowerCase() === post.author.toLowerCase())
  ) {
    return matcherResult(NotificationType.TRACKED_TOPIC, label, 'suppressed', [
      `Author "${post.author}" is not in tracked topic author whitelist: ${whitelist.join(', ')}`,
    ]);
  }

  const reasons = [`User tracks topic #${post.topic_id}`];
  if (ignores.isTopicIgnored) reasons.push('Note: tracked_topic bypasses ignored topic');
  if (ignores.isBoardIgnored) reasons.push('Note: tracked_topic bypasses ignored board');
  return matcherResult(NotificationType.TRACKED_TOPIC, label, 'would_notify', reasons);
}

export function evaluateTrackedUserRule(
  ctx: RuleContext & { trackedUser: TrackedUser | null; isTopicOp: boolean },
): ExplainMatcherResult {
  const { post, trackedUser } = ctx;
  const label = 'Tracked User';
  if (!trackedUser) {
    return matcherResult(NotificationType.TRACKED_USER, label, 'no_match', [
      `User is not tracking author "${post.author}"`,
    ]);
  }
  if (trackedUser.only_topics && !ctx.isTopicOp) {
    return matcherResult(NotificationType.TRACKED_USER, label, 'suppressed', [
      `User tracks "${post.author}" with only_topics=true, and post #${post.post_id} is a reply (not topic OP)`,
    ]);
  }

  const ignores = getIgnoreFlags(ctx.post, ctx.user, ctx.ignoreIndex);
  const ignoreReasons = formatIgnoreReasons(ctx.post, ignores, IGNORE_POLICIES.trackedUser);
  if (ignoreReasons.length) {
    return matcherResult(NotificationType.TRACKED_USER, label, 'suppressed', ignoreReasons);
  }

  const reasons = [
    trackedUser.only_topics
      ? `User tracks new topics by "${post.author}"`
      : `User tracks all posts by "${post.author}"`,
  ];
  if (ignores.isAuthorIgnored) reasons.push('Note: tracked_user bypasses ignored author');
  if (ignores.isTopicIgnored) reasons.push('Note: tracked_user bypasses ignored topic');
  if (ignores.isBoardIgnored) reasons.push('Note: tracked_user bypasses ignored board');
  return matcherResult(NotificationType.TRACKED_USER, label, 'would_notify', reasons);
}

export function evaluateTrackedBoardRule(
  ctx: RuleContext & {
    trackedBoard: TrackedBoard | null;
    trackedBoardChecks: TrackedBoardTopicChecks | null;
    isTopicOp: boolean;
  },
): ExplainMatcherResult {
  const { post, trackedBoard, trackedBoardChecks } = ctx;
  const label = 'Tracked Board';
  if (post.board_id === null || post.board_id === undefined) {
    return matcherResult(NotificationType.TRACKED_BOARD, label, 'no_match', [
      'Post has no board_id',
    ]);
  }
  if (!trackedBoard) {
    return matcherResult(NotificationType.TRACKED_BOARD, label, 'no_match', [
      `User is not tracking board #${post.board_id}`,
    ]);
  }
  if (!ctx.isTopicOp) {
    return matcherResult(NotificationType.TRACKED_BOARD, label, 'suppressed', [
      'Tracked board alerts only fire for topic OP posts, not replies',
    ]);
  }

  const ignores = getIgnoreFlags(ctx.post, ctx.user, ctx.ignoreIndex);
  const ignoreReasons = formatIgnoreReasons(ctx.post, ignores, IGNORE_POLICIES.trackedBoard);
  if (ignoreReasons.length) {
    return matcherResult(NotificationType.TRACKED_BOARD, label, 'suppressed', ignoreReasons);
  }

  if (trackedBoardChecks) {
    if (trackedBoardChecks.authorTotalPosts < 10 && trackedBoardChecks.authorDuplicateTitle) {
      return matcherResult(NotificationType.TRACKED_BOARD, label, 'suppressed', [
        `Suppressed as duplicate-title low-post author (posts=${trackedBoardChecks.authorTotalPosts} < 10)`,
      ]);
    }
    if (trackedBoardChecks.isPotentialSpam) {
      return matcherResult(NotificationType.TRACKED_BOARD, label, 'suppressed', [
        'Suppressed by potential spam check (duplicate topic title in last 24h)',
      ]);
    }
    if (trackedBoardChecks.isTopicMoved) {
      return matcherResult(NotificationType.TRACKED_BOARD, label, 'suppressed', [
        'Suppressed because title is a MOVED: duplicate of a recent topic',
      ]);
    }
    if (trackedBoardChecks.authorTotalPosts < ctx.user.min_tracked_board_posts) {
      return matcherResult(NotificationType.TRACKED_BOARD, label, 'suppressed', [
        `Author has ${trackedBoardChecks.authorTotalPosts} posts, below user minPosts=${ctx.user.min_tracked_board_posts}`,
      ]);
    }
  }

  const reasons = [`User tracks board #${post.board_id} and topic passed spam/minPosts checks`];
  if (ignores.isTopicIgnored) reasons.push('Note: tracked_board bypasses ignored topic');
  if (ignores.isBoardIgnored) reasons.push('Note: tracked_board bypasses ignored board');
  return matcherResult(NotificationType.TRACKED_BOARD, label, 'would_notify', reasons);
}

export function evaluateAutoTrackRule(
  ctx: RuleContext & { isTopicOp: boolean },
): ExplainMatcherResult {
  const { post, user } = ctx;
  const label = 'Auto-Track Topic';

  if (user.is_group) {
    return matcherResult(NotificationType.AUTO_TRACK_TOPIC_REQUEST, label, 'no_match', [
      'Groups are excluded from auto-track topic requests',
    ]);
  }
  if (!user.enable_auto_track_topics) {
    return matcherResult(NotificationType.AUTO_TRACK_TOPIC_REQUEST, label, 'no_match', [
      'enable_auto_track_topics is disabled',
    ]);
  }
  if (user.user_id === null) {
    return matcherResult(NotificationType.AUTO_TRACK_TOPIC_REQUEST, label, 'no_match', [
      'User has no forum user_id configured',
    ]);
  }
  if (!ctx.isTopicOp) {
    return matcherResult(NotificationType.AUTO_TRACK_TOPIC_REQUEST, label, 'no_match', [
      'Post is not a topic OP',
    ]);
  }
  if (post.author_uid !== user.user_id) {
    return matcherResult(NotificationType.AUTO_TRACK_TOPIC_REQUEST, label, 'no_match', [
      `Post author_uid (${post.author_uid}) does not match user_id (${user.user_id})`,
    ]);
  }
  if (user.blocked) {
    return matcherResult(NotificationType.AUTO_TRACK_TOPIC_REQUEST, label, 'suppressed', [
      'User is marked blocked',
    ]);
  }

  return matcherResult(NotificationType.AUTO_TRACK_TOPIC_REQUEST, label, 'would_notify', [
    'User authored this topic OP with auto-track enabled',
  ]);
}

function matched(ctx: RuleContext, type: NotificationType, label: string, reason: string) {
  const reasons = formatIgnoreReasons(
    ctx.post,
    getIgnoreFlags(ctx.post, ctx.user, ctx.ignoreIndex),
  );
  return reasons.length
    ? matcherResult(type, label, 'suppressed', reasons)
    : matcherResult(type, label, 'would_notify', [reason]);
}

const noPhrase = matcherResult(NotificationType.TRACKED_PHRASE, 'Tracked Phrase', 'no_match', []);
const noAdvancedMatch = matcherResult(
  NotificationType.ADVANCED_MATCH,
  'Advanced Match',
  'no_match',
  [],
);

export function evaluateTrackedPhraseRule(
  ctx: RuleContext & {
    phrase: string;
    contentLower: string;
    phraseLower?: string;
    expression?: RegExp;
  },
) {
  const type = NotificationType.TRACKED_PHRASE;
  if (
    !ctx.contentLower.includes(ctx.phraseLower ?? ctx.phrase.toLowerCase()) ||
    !(ctx.expression ?? createMentionRegex(ctx.phrase)).test(ctx.post.content)
  )
    return noPhrase;
  return matched(ctx, type, 'Tracked Phrase', ctx.phrase);
}

export function testAdvancedMatchFilters(
  post: Post,
  rule: AdvancedRule,
  isTopicOp: boolean,
  prepared?: PreparedAdvancedMatch,
  failures?: string[],
) {
  if (
    !rule.title_regex &&
    !rule.content_regex &&
    !rule.authors.length &&
    !rule.boards.length &&
    !rule.topics.length
  ) {
    if (!failures) return false;
    failures.push('Rule has no active filters');
  } else {
    if (rule.only_topics && !isTopicOp) {
      if (!failures) return false;
      failures.push('only_topics=true but post is not a topic OP');
    }
    if (
      rule.boards.length &&
      (post.board_id === null ||
        !(
          prepared?.boardIds?.has(post.board_id) ??
          rule.boards.some((b) => b.board_id === post.board_id)
        ))
    ) {
      if (!failures) return false;
      failures.push(`board_id=${post.board_id ?? 'null'} not in rule boards`);
    }
    if (
      rule.topics.length &&
      !(
        prepared?.topicIds?.has(post.topic_id) ??
        rule.topics.some((t) => t.topic_id === post.topic_id)
      )
    ) {
      if (!failures) return false;
      failures.push(`topic_id=${post.topic_id} not in rule topics`);
    }
    if (
      rule.authors.length &&
      !(
        prepared?.authorsLower?.has(post.author.toLowerCase()) ??
        rule.authors.some((a) => a.author.toLowerCase() === post.author.toLowerCase())
      )
    ) {
      if (!failures) return false;
      failures.push(`author="${post.author}" not in rule authors`);
    }

    if (rule.title_regex) {
      try {
        if (
          !(prepared?.titleExpression ?? getCachedRegex(rule.title_regex, 'i')).test(post.title)
        ) {
          if (!failures) return false;
          failures.push(`title_regex /${rule.title_regex}/i did not match`);
        }
      } catch (error) {
        if (!failures) return false;
        failures.push(
          `Invalid title_regex: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    if (rule.content_regex) {
      try {
        if (
          !(prepared?.contentExpression ?? getCachedRegex(rule.content_regex, 'i')).test(
            post.content,
          )
        ) {
          if (!failures) return false;
          failures.push(`content_regex /${rule.content_regex}/i did not match`);
        }
      } catch (error) {
        if (!failures) return false;
        failures.push(
          `Invalid content_regex: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  return !failures?.length;
}

export function evaluateAdvancedMatchRule(
  ctx: RuleContext & { rule: AdvancedRule; isTopicOp: boolean; prepared?: PreparedAdvancedMatch },
) {
  const failures = ctx.prepared ? undefined : [];
  const passed = testAdvancedMatchFilters(
    ctx.post,
    ctx.rule,
    ctx.isTopicOp,
    ctx.prepared,
    failures,
  );
  if (!passed && !failures) return noAdvancedMatch;
  const name = ctx.rule.name || ctx.rule.id;
  if (!passed)
    return matcherResult(NotificationType.ADVANCED_MATCH, 'Advanced Match', 'no_match', [
      `${name}: ${failures.join('; ')}`,
    ]);
  return matched(ctx, NotificationType.ADVANCED_MATCH, 'Advanced Match', name);
}
