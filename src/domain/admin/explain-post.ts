import { desc, eq } from 'drizzle-orm';

import { notificationDedupeKey, NotificationType } from '##/domain/notifications/notifications';
import { getBoardsByIdMap } from '##/domain/posts/boards';
import { notificationTypePriority } from '##/domain/posts/checkers/checker';
import {
  fetchTrackedBoardTopicChecks,
  type TrackedBoardTopicChecks,
} from '##/domain/posts/checkers/telegram/tracked-board-topics';
import {
  CHECKER_ADVANCED_MATCHES_CACHE,
  type CheckerAdvancedMatch,
  findAdvancedMatches,
} from '##/domain/tracking/advanced-matches';
import { findIgnoredBoardsByTelegramId } from '##/domain/tracking/ignored-boards';
import { findIgnoredTopicsByTelegramId } from '##/domain/tracking/ignored-topics';
import { findTrackedBoardsByTelegramId } from '##/domain/tracking/tracked-boards';
import { findTrackedPhrases, TRACKED_PHRASES_CACHE } from '##/domain/tracking/tracked-phrases';
import { findTrackedTopicUsers } from '##/domain/tracking/tracked-topics';
import { findTrackedUsersByTelegramId } from '##/domain/tracking/tracked-users';
import { findIgnoredUsersByTelegramId } from '##/domain/users/ignored-users';
import { cache } from '##/platform/cache/cache';
import { db } from '##/platform/db/client';
import { posts, postsVersions, topics, trackedTopics } from '##/platform/db/schema';
import type {
  AdvancedMatchWithRelations,
  IgnoredBoard,
  IgnoredTopic,
  IgnoredUser,
  Post,
  PostVersion,
  Topic,
  TrackedBoard,
  TrackedPhrase,
  TrackedTopic,
  TrackedTopicUser,
  TrackedUser,
  User,
} from '##/platform/db/types';
import {
  createMentionRegex,
  getCachedRegex,
  isUserMentionedInPreparedContent,
  preparePostMentionContent,
} from '##/platform/forum/utils';

import {
  classifyDeliveryVerdict,
  type ExplainDeliveryEvidence,
  type ExplainUserCandidate,
  fetchDeliveryEvidence,
  resolveSingleUser,
} from './explain-shared';
import { type AdminLogEntry, readRecentLogs } from './logs';

const THREE_HOURS_MS = 3 * 60 * 60 * 1000;

type ExplainVerdictStatus =
  | 'post_missing'
  | 'user_missing'
  | 'ambiguous_user'
  | 'delivered'
  | 'unconfirmed_delivery'
  | 'failed'
  | 'queued'
  | 'would_notify_not_sent'
  | 'suppressed'
  | 'not_matched';

interface ExplainMatcherResult {
  type: NotificationType;
  label: string;
  status: 'would_notify' | 'suppressed' | 'no_match';
  reasons: string[];
}

interface TrackedBoardChecks extends TrackedBoardTopicChecks {
  minPostsRequired: number;
}

export interface ExplainEvaluationInput {
  post: Post;
  topic: Topic | null;
  versions: PostVersion[];
  boardName: string | null;
  user: User;
  ignoredUsers: IgnoredUser[];
  ignoredTopics: IgnoredTopic[];
  ignoredBoards: IgnoredBoard[];
  trackedTopic: TrackedTopic | null;
  trackedTopicUsers: TrackedTopicUser[];
  trackedUser: TrackedUser | null;
  trackedBoard: TrackedBoard | null;
  trackedBoardChecks: TrackedBoardChecks | null;
  trackedPhrases: TrackedPhrase[];
  cachedTrackedPhrases: TrackedPhrase[] | null;
  advancedMatches: Array<
    Pick<
      AdvancedMatchWithRelations,
      'id' | 'telegram_id' | 'name' | 'title_regex' | 'content_regex' | 'only_topics'
    > & {
      authors: Array<{ author: string }>;
      boards: Array<{ board_id: number }>;
      topics: Array<{ topic_id: number }>;
    }
  >;
  cachedAdvancedMatches: CheckerAdvancedMatch[] | null;
  delivery: ExplainDeliveryEvidence;
}

interface ExplainEvaluationResult {
  verdict: {
    status: ExplainVerdictStatus;
    summary: string;
    likelyCauses: string[];
  };
  ingestion: {
    post_id: number;
    topic_id: number;
    board_id: number | null;
    board_name: string | null;
    title: string;
    author: string;
    author_uid: number;
    date: string;
    created_at: string;
    checked: boolean;
    archive: boolean;
    isTopicOp: boolean;
    scrapeLagMs: number;
    exceededThreeHourWindowAtScrape: boolean;
    versionsCount: number;
    uncheckedVersionsCount: number;
  };
  userState: {
    telegram_id: string;
    username: string | null;
    alternative_usernames: string[];
    blocked: boolean;
    is_group: boolean;
    enable_mentions: boolean;
    enable_only_direct_mentions: boolean;
    enable_ignore_nested_quotes: boolean;
  };
  ignores: {
    isUserBlocked: boolean;
    isSameUsername: boolean;
    isSameUid: boolean;
    isAuthorIgnored: boolean;
    isTopicIgnored: boolean;
    isBoardIgnored: boolean;
  };
  matchers: ExplainMatcherResult[];
  priority: {
    winner: NotificationType | null;
  };
  cacheDrift: {
    missingPhraseIds: string[];
    missingAdvancedMatchIds: string[];
  };
  delivery: ExplainDeliveryEvidence;
}

export interface ExplainPostNotificationResponse {
  verdict: {
    status: ExplainVerdictStatus;
    summary: string;
    likelyCauses: string[];
  };
  candidates?: ExplainUserCandidate[];
  evaluation?: ExplainEvaluationResult;
  logs: AdminLogEntry[];
}

interface IgnorePolicy {
  checkIgnoredAuthor?: boolean;
  checkIgnoredTopic?: boolean;
  checkIgnoredBoard?: boolean;
}

interface PostEvalContext {
  input: ExplainEvaluationInput;
  isTopicOp: boolean;
  authorLower: string;
  ignores: ExplainEvaluationResult['ignores'];
  prepared: ReturnType<typeof preparePostMentionContent>;
  contentLower: string;
}

function matcherResult(
  type: NotificationType,
  label: string,
  status: ExplainMatcherResult['status'],
  reasons: string[],
): ExplainMatcherResult {
  return { type, label, status, reasons };
}

function findMissingCachedIds(
  dbRows: Array<{ id: string }>,
  cachedRows: Array<{ id: string; telegram_id: string }> | null,
  telegramId: string,
): string[] {
  if (cachedRows === null) return [];
  const cachedIds = new Set(
    cachedRows.filter((row) => row.telegram_id === telegramId).map((row) => row.id),
  );
  return dbRows.filter((row) => !cachedIds.has(row.id)).map((row) => row.id);
}

function formatIgnoreReasons(ctx: PostEvalContext, policy: IgnorePolicy = {}): string[] {
  const { post } = ctx.input;
  const { ignores } = ctx;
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

function evalMentionMatcher(ctx: PostEvalContext): ExplainMatcherResult {
  const { versions, user } = ctx.input;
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
  const relaxedMention = isUserMentionedInPreparedContent(ctx.prepared, user, false, false);

  let versionActualHit: { versionId: string; mentionType: string } | null = null;
  let versionRelaxedHit: { versionId: string; mentionType: string } | null = null;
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
    if (!versionRelaxedHit) {
      const vr = isUserMentionedInPreparedContent(vp, user, false, false);
      if (vr.isMentioned && vr.mentionType) {
        versionRelaxedHit = { versionId: v.id, mentionType: vr.mentionType };
      }
    }
  }

  if (actualMention.isMentioned || versionActualHit) {
    const ignoreReasons = formatIgnoreReasons(ctx);
    if (ignoreReasons.length) {
      return matcherResult(NotificationType.POST_MENTION, label, 'suppressed', ignoreReasons);
    }
    return matcherResult(NotificationType.POST_MENTION, label, 'would_notify', [
      actualMention.isMentioned
        ? `Matched in post content (${actualMention.mentionType})`
        : `Matched in edited post version ${versionActualHit!.versionId} (${versionActualHit!.mentionType})`,
    ]);
  }

  if (relaxedMention.isMentioned || versionRelaxedHit) {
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
      const relaxedType = relaxedMention.mentionType ?? versionRelaxedHit?.mentionType ?? 'unknown';
      reasons.push(`Matched only under relaxed mention settings (${relaxedType})`);
    }
    return matcherResult(NotificationType.POST_MENTION, label, 'suppressed', reasons);
  }

  return matcherResult(NotificationType.POST_MENTION, label, 'no_match', [
    'Username and aliases not found in post or edited versions',
  ]);
}

function evalTrackedTopicMatcher(ctx: PostEvalContext): ExplainMatcherResult {
  const { post, user, trackedTopic, trackedTopicUsers } = ctx.input;
  const label = 'Tracked Topic';
  if (!trackedTopic || !trackedTopic.tracking.includes(user.telegram_id)) {
    return matcherResult(NotificationType.TRACKED_TOPIC, label, 'no_match', [
      `User is not tracking topic #${post.topic_id}`,
    ]);
  }

  const ignoreReasons = formatIgnoreReasons(ctx, {
    checkIgnoredTopic: false,
    checkIgnoredBoard: false,
  });
  if (ignoreReasons.length) {
    return matcherResult(NotificationType.TRACKED_TOPIC, label, 'suppressed', ignoreReasons);
  }

  const whitelist = trackedTopicUsers.map((row) => row.username);
  if (whitelist.length && !whitelist.some((name) => name.toLowerCase() === ctx.authorLower)) {
    return matcherResult(NotificationType.TRACKED_TOPIC, label, 'suppressed', [
      `Author "${post.author}" is not in tracked topic author whitelist: ${whitelist.join(', ')}`,
    ]);
  }

  const reasons = [`User tracks topic #${post.topic_id}`];
  if (ctx.ignores.isTopicIgnored) reasons.push('Note: tracked_topic bypasses ignored topic');
  if (ctx.ignores.isBoardIgnored) reasons.push('Note: tracked_topic bypasses ignored board');
  return matcherResult(NotificationType.TRACKED_TOPIC, label, 'would_notify', reasons);
}

function evalTrackedUserMatcher(ctx: PostEvalContext): ExplainMatcherResult {
  const { post, trackedUser } = ctx.input;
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

  const ignoreReasons = formatIgnoreReasons(ctx, {
    checkIgnoredAuthor: false,
    checkIgnoredTopic: false,
    checkIgnoredBoard: false,
  });
  if (ignoreReasons.length) {
    return matcherResult(NotificationType.TRACKED_USER, label, 'suppressed', ignoreReasons);
  }

  const reasons = [
    trackedUser.only_topics
      ? `User tracks new topics by "${post.author}"`
      : `User tracks all posts by "${post.author}"`,
  ];
  if (ctx.ignores.isAuthorIgnored) reasons.push('Note: tracked_user bypasses ignored author');
  if (ctx.ignores.isTopicIgnored) reasons.push('Note: tracked_user bypasses ignored topic');
  if (ctx.ignores.isBoardIgnored) reasons.push('Note: tracked_user bypasses ignored board');
  return matcherResult(NotificationType.TRACKED_USER, label, 'would_notify', reasons);
}

function evalTrackedBoardMatcher(ctx: PostEvalContext): ExplainMatcherResult {
  const { post, trackedBoard, trackedBoardChecks } = ctx.input;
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

  const ignoreReasons = formatIgnoreReasons(ctx, {
    checkIgnoredTopic: false,
    checkIgnoredBoard: false,
  });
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
    if (trackedBoardChecks.authorTotalPosts < trackedBoardChecks.minPostsRequired) {
      return matcherResult(NotificationType.TRACKED_BOARD, label, 'suppressed', [
        `Author has ${trackedBoardChecks.authorTotalPosts} posts, below user minPosts=${trackedBoardChecks.minPostsRequired}`,
      ]);
    }
  }

  const reasons = [`User tracks board #${post.board_id} and topic passed spam/minPosts checks`];
  if (ctx.ignores.isTopicIgnored) reasons.push('Note: tracked_board bypasses ignored topic');
  if (ctx.ignores.isBoardIgnored) reasons.push('Note: tracked_board bypasses ignored board');
  return matcherResult(NotificationType.TRACKED_BOARD, label, 'would_notify', reasons);
}

function evalTrackedPhraseMatcher(ctx: PostEvalContext): {
  matcher: ExplainMatcherResult;
  missingPhraseIds: string[];
} {
  const { post, user, trackedPhrases, cachedTrackedPhrases } = ctx.input;
  const missingPhraseIds = findMissingCachedIds(
    trackedPhrases,
    cachedTrackedPhrases,
    user.telegram_id,
  );
  const label = 'Tracked Phrase';

  const matchedPhrases = trackedPhrases
    .filter(
      (row) =>
        ctx.contentLower.includes(row.phrase.toLowerCase()) &&
        createMentionRegex(row.phrase).test(post.content),
    )
    .map((row) => row.phrase);

  let status: ExplainMatcherResult['status'];
  let reasons: string[];
  if (!trackedPhrases.length) {
    status = 'no_match';
    reasons = ['User has no tracked phrases'];
  } else if (!matchedPhrases.length) {
    status = 'no_match';
    reasons = [`None of user's ${trackedPhrases.length} tracked phrase(s) matched`];
  } else {
    const ignoreReasons = formatIgnoreReasons(ctx);
    if (ignoreReasons.length) {
      status = 'suppressed';
      reasons = ignoreReasons;
    } else {
      status = 'would_notify';
      reasons = [`Matched phrase(s): ${matchedPhrases.join(', ')}`];
    }
  }

  if (missingPhraseIds.length) {
    reasons.push(
      `Cache drift: ${missingPhraseIds.length} phrase(s) missing from Redis ${TRACKED_PHRASES_CACHE}`,
    );
  }

  return {
    matcher: matcherResult(NotificationType.TRACKED_PHRASE, label, status, reasons),
    missingPhraseIds,
  };
}

function evalAdvancedMatchMatcher(ctx: PostEvalContext): {
  matcher: ExplainMatcherResult;
  missingAdvancedMatchIds: string[];
} {
  const { post, user, advancedMatches, cachedAdvancedMatches } = ctx.input;
  const missingAdvancedMatchIds = findMissingCachedIds(
    advancedMatches,
    cachedAdvancedMatches,
    user.telegram_id,
  );
  const label = 'Advanced Match';

  const ruleReports: Array<{ name: string; matched: boolean; failures: string[] }> = [];
  for (const rule of advancedMatches) {
    const failures: string[] = [];
    if (
      !rule.title_regex &&
      !rule.content_regex &&
      !rule.authors.length &&
      !rule.boards.length &&
      !rule.topics.length
    ) {
      failures.push('Rule has no active filters');
    } else {
      if (rule.only_topics && !ctx.isTopicOp) {
        failures.push('only_topics=true but post is not a topic OP');
      }
      if (
        rule.boards.length &&
        (post.board_id === null || !rule.boards.some((b) => b.board_id === post.board_id))
      ) {
        failures.push(`board_id=${post.board_id ?? 'null'} not in rule boards`);
      }
      if (rule.topics.length && !rule.topics.some((t) => t.topic_id === post.topic_id)) {
        failures.push(`topic_id=${post.topic_id} not in rule topics`);
      }
      if (
        rule.authors.length &&
        !rule.authors.some((a) => a.author.toLowerCase() === ctx.authorLower)
      ) {
        failures.push(`author="${post.author}" not in rule authors`);
      }
      if (rule.title_regex) {
        try {
          if (!getCachedRegex(rule.title_regex, 'i').test(post.title)) {
            failures.push(`title_regex /${rule.title_regex}/i did not match`);
          }
        } catch (error) {
          failures.push(
            `Invalid title_regex: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      if (rule.content_regex) {
        try {
          if (!getCachedRegex(rule.content_regex, 'i').test(post.content)) {
            failures.push(`content_regex /${rule.content_regex}/i did not match`);
          }
        } catch (error) {
          failures.push(
            `Invalid content_regex: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    }
    ruleReports.push({ name: rule.name || rule.id, matched: failures.length === 0, failures });
  }

  const matchedRules = ruleReports.filter((r) => r.matched);
  let status: ExplainMatcherResult['status'];
  let reasons: string[];

  if (!advancedMatches.length) {
    status = 'no_match';
    reasons = ['User has no advanced match rules'];
  } else if (!matchedRules.length) {
    status = 'no_match';
    reasons = [
      `None of user's ${advancedMatches.length} advanced rule(s) matched`,
      ...ruleReports.map((r) => `${r.name}: ${r.failures.join('; ')}`),
    ];
  } else {
    const ignoreReasons = formatIgnoreReasons(ctx);
    if (ignoreReasons.length) {
      status = 'suppressed';
      reasons = ignoreReasons;
    } else {
      status = 'would_notify';
      reasons = [`Matched rule(s): ${matchedRules.map((r) => r.name).join(', ')}`];
    }
  }

  if (missingAdvancedMatchIds.length) {
    reasons.push(
      `Cache drift: ${missingAdvancedMatchIds.length} rule(s) missing from Redis ${CHECKER_ADVANCED_MATCHES_CACHE}`,
    );
  }

  return {
    matcher: matcherResult(NotificationType.ADVANCED_MATCH, label, status, reasons),
    missingAdvancedMatchIds,
  };
}

function evalAutoTrackMatcher(ctx: PostEvalContext): ExplainMatcherResult {
  const { post, user } = ctx.input;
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

function synthesizePostVerdict(params: {
  post: Post;
  user: User;
  delivery: ExplainDeliveryEvidence;
  matchers: ExplainMatcherResult[];
  winner: NotificationType | null;
  scrapeLagMs: number;
  exceededThreeHourWindowAtScrape: boolean;
  missingPhraseIds: string[];
  missingAdvancedMatchIds: string[];
}): ExplainEvaluationResult['verdict'] {
  const {
    post,
    user,
    delivery,
    matchers,
    winner,
    scrapeLagMs,
    exceededThreeHourWindowAtScrape,
    missingPhraseIds,
    missingAdvancedMatchIds,
  } = params;

  const deliveryVerdict = classifyDeliveryVerdict(delivery);
  if (deliveryVerdict) {
    const likelyCauses = [...deliveryVerdict.reasons];
    if (
      deliveryVerdict.status === 'delivered' &&
      delivery.notification &&
      winner &&
      winner !== delivery.notification.type
    ) {
      likelyCauses.push(
        `Current rules would pick "${winner}", but receipt was recorded as "${delivery.notification.type}" (dedupe_key prevents duplicates).`,
      );
    }
    return {
      status: deliveryVerdict.status,
      summary: deliveryVerdict.summary,
      likelyCauses,
    };
  }

  if (winner) {
    const likelyCauses: string[] = [];
    if (post.archive) likelyCauses.push('Post is marked archive=true (skipped by checker).');
    if (!post.checked) likelyCauses.push('Post has checked=false (not yet processed by checker).');
    if (exceededThreeHourWindowAtScrape) {
      likelyCauses.push(
        `Post scrape lag was ${Math.round(scrapeLagMs / 60000)}m (>3h checker window in findLatestUncheckedPosts).`,
      );
    }
    if (missingPhraseIds.length) {
      likelyCauses.push(
        `${missingPhraseIds.length} tracked phrase(s) missing from Redis cache (${TRACKED_PHRASES_CACHE}).`,
      );
    }
    if (missingAdvancedMatchIds.length) {
      likelyCauses.push(
        `${missingAdvancedMatchIds.length} advanced match rule(s) missing from Redis cache (${CHECKER_ADVANCED_MATCHES_CACHE}).`,
      );
    }
    if (!likelyCauses.length) {
      likelyCauses.push(
        'User may have added/enabled the matching rule or unblocked the bot after the post was checked, or BullMQ retention expired.',
      );
    }
    return {
      status: 'would_notify_not_sent',
      summary: `Current rules WOULD notify via "${winner}", but no receipt, outbox row, or queue job exists.`,
      likelyCauses,
    };
  }

  const suppressed = matchers.filter((m) => m.status === 'suppressed');
  if (suppressed.length) {
    return {
      status: 'suppressed',
      summary: `Matched (${suppressed.map((m) => m.label).join(', ')}), but suppressed by user settings, ignores, or filters.`,
      likelyCauses: suppressed.flatMap((m) => m.reasons.map((reason) => `${m.label}: ${reason}`)),
    };
  }

  return {
    status: 'not_matched',
    summary: 'No active user rule matched this post.',
    likelyCauses: user.blocked ? ['Note: user is also currently marked blocked.'] : [],
  };
}

export function evaluatePostForUser(input: ExplainEvaluationInput): ExplainEvaluationResult {
  const { post, topic, versions, boardName, user, delivery } = input;
  const isTopicOp = Boolean(topic && topic.post_id === post.post_id);
  const scrapeLagMs = post.created_at.getTime() - post.date.getTime();
  const exceededThreeHourWindowAtScrape = scrapeLagMs > THREE_HOURS_MS;
  const authorLower = post.author.toLowerCase();

  const ignores: ExplainEvaluationResult['ignores'] = {
    isUserBlocked: user.blocked,
    isSameUsername: Boolean(user.username) && authorLower === user.username!.toLowerCase(),
    isSameUid: Boolean(user.user_id) && post.author_uid === user.user_id,
    isAuthorIgnored: input.ignoredUsers.some(
      (row) =>
        row.username?.toLowerCase() === authorLower && row.ignoring.includes(user.telegram_id),
    ),
    isTopicIgnored: input.ignoredTopics.some(
      (row) => row.topic_id === post.topic_id && row.ignoring.includes(user.telegram_id),
    ),
    isBoardIgnored:
      post.board_id !== null &&
      input.ignoredBoards.some(
        (row) => row.board_id === post.board_id && row.telegram_id === user.telegram_id,
      ),
  };

  const ctx: PostEvalContext = {
    input,
    isTopicOp,
    authorLower,
    ignores,
    prepared: preparePostMentionContent(post.content),
    contentLower: post.content.toLowerCase(),
  };

  const phraseResult = evalTrackedPhraseMatcher(ctx);
  const advancedResult = evalAdvancedMatchMatcher(ctx);
  const matchers: ExplainMatcherResult[] = [
    evalMentionMatcher(ctx),
    evalTrackedTopicMatcher(ctx),
    evalTrackedUserMatcher(ctx),
    evalTrackedBoardMatcher(ctx),
    phraseResult.matcher,
    advancedResult.matcher,
    evalAutoTrackMatcher(ctx),
  ];

  const winningMatchers = matchers
    .filter((m) => m.status === 'would_notify')
    .toSorted((a, b) => notificationTypePriority[a.type] - notificationTypePriority[b.type]);
  const winner = winningMatchers[0]?.type ?? null;

  const verdict = synthesizePostVerdict({
    post,
    user,
    delivery,
    matchers,
    winner,
    scrapeLagMs,
    exceededThreeHourWindowAtScrape,
    missingPhraseIds: phraseResult.missingPhraseIds,
    missingAdvancedMatchIds: advancedResult.missingAdvancedMatchIds,
  });

  return {
    verdict,
    ingestion: {
      post_id: post.post_id,
      topic_id: post.topic_id,
      board_id: post.board_id,
      board_name: boardName,
      title: post.title,
      author: post.author,
      author_uid: post.author_uid,
      date: post.date.toISOString(),
      created_at: post.created_at.toISOString(),
      checked: post.checked,
      archive: Boolean(post.archive),
      isTopicOp,
      scrapeLagMs,
      exceededThreeHourWindowAtScrape,
      versionsCount: versions.length,
      uncheckedVersionsCount: versions.filter((v) => !v.checked && !v.deleted && v.new_content)
        .length,
    },
    userState: {
      telegram_id: user.telegram_id,
      username: user.username,
      alternative_usernames: user.alternative_usernames ?? [],
      blocked: user.blocked,
      is_group: user.is_group,
      enable_mentions: user.enable_mentions,
      enable_only_direct_mentions: user.enable_only_direct_mentions,
      enable_ignore_nested_quotes: user.enable_ignore_nested_quotes,
    },
    ignores,
    matchers,
    priority: { winner },
    cacheDrift: {
      missingPhraseIds: phraseResult.missingPhraseIds,
      missingAdvancedMatchIds: advancedResult.missingAdvancedMatchIds,
    },
    delivery,
  };
}

export async function explainPostNotification(params: {
  postId: number;
  userQuery: string;
  logsDir?: string;
}): Promise<ExplainPostNotificationResponse> {
  const [postRows, resolvedUser] = await Promise.all([
    db.select().from(posts).where(eq(posts.post_id, params.postId)).limit(1),
    resolveSingleUser(params.userQuery),
  ]);

  const post = postRows[0] ?? null;

  if (!post) {
    return {
      verdict: {
        status: 'post_missing',
        summary: `Post #${params.postId} was not found in PostgreSQL (never scraped or deleted before ingestion).`,
        likelyCauses: [
          'Scraper may have skipped the post between polls or failed to parse the page.',
          'Verify the post ID exists and is visible to the scraper forum account.',
        ],
      },
      logs: readRecentLogs({
        logsDir: params.logsDir,
        services: ['scraper', 'checker', 'telegram'],
        query: String(params.postId),
        limit: 25,
      }).entries,
    };
  }

  if ('verdict' in resolvedUser) {
    return {
      verdict: resolvedUser.verdict,
      ...(resolvedUser.candidates ? { candidates: resolvedUser.candidates } : {}),
      logs: [],
    };
  }

  const { user } = resolvedUser;
  const dedupeKey = notificationDedupeKey.post(user.telegram_id, post.post_id);

  const [
    boardsById,
    topicRows,
    versions,
    ignoredUsersList,
    ignoredTopicsList,
    ignoredBoardsList,
    trackedTopicRows,
    trackedTopicUsersList,
    trackedUsersList,
    trackedBoardsList,
    trackedPhrasesList,
    cachedTrackedPhrases,
    advancedMatchesList,
    cachedAdvancedMatches,
    delivery,
  ] = await Promise.all([
    getBoardsByIdMap(),
    db.select().from(topics).where(eq(topics.topic_id, post.topic_id)).limit(1),
    db
      .select()
      .from(postsVersions)
      .where(eq(postsVersions.post_id, post.post_id))
      .orderBy(desc(postsVersions.created_at)),
    findIgnoredUsersByTelegramId(user.telegram_id),
    findIgnoredTopicsByTelegramId(user.telegram_id),
    findIgnoredBoardsByTelegramId(user.telegram_id),
    db.select().from(trackedTopics).where(eq(trackedTopics.topic_id, post.topic_id)).limit(1),
    findTrackedTopicUsers({ telegram_id: user.telegram_id, tracked_topic_id: post.topic_id }),
    findTrackedUsersByTelegramId(user.telegram_id),
    findTrackedBoardsByTelegramId(user.telegram_id),
    findTrackedPhrases({ telegram_id: user.telegram_id }),
    cache.recover<TrackedPhrase[]>(TRACKED_PHRASES_CACHE),
    findAdvancedMatches({ telegram_id: user.telegram_id }),
    cache.recover<CheckerAdvancedMatch[]>(CHECKER_ADVANCED_MATCHES_CACHE),
    fetchDeliveryEvidence({
      dedupeKey,
      telegramId: user.telegram_id,
      metadataField: 'post_id',
      metadataValue: String(post.post_id),
    }),
  ]);

  const topic = topicRows[0] ?? null;
  const isTopicOp = Boolean(topic && topic.post_id === post.post_id);
  const trackedUser =
    trackedUsersList.find((row) => row.username.toLowerCase() === post.author.toLowerCase()) ??
    null;
  const trackedBoard =
    post.board_id !== null
      ? (trackedBoardsList.find((row) => row.board_id === post.board_id) ?? null)
      : null;

  const trackedBoardChecks =
    trackedBoard && isTopicOp
      ? await Promise.all([
          fetchTrackedBoardTopicChecks(post),
          cache.recover<number>(`${user.telegram_id}:minTrackedBoardAuthorPostCount`),
        ]).then(([checks, minPosts]) => ({
          ...checks,
          minPostsRequired: minPosts ?? 1,
        }))
      : null;

  const evaluation = evaluatePostForUser({
    post,
    topic,
    versions,
    boardName: post.board_id !== null ? (boardsById.get(post.board_id)?.name ?? null) : null,
    user,
    ignoredUsers: ignoredUsersList,
    ignoredTopics: ignoredTopicsList,
    ignoredBoards: ignoredBoardsList,
    trackedTopic: trackedTopicRows[0] ?? null,
    trackedTopicUsers: trackedTopicUsersList,
    trackedUser,
    trackedBoard,
    trackedBoardChecks,
    trackedPhrases: trackedPhrasesList,
    cachedTrackedPhrases,
    advancedMatches: advancedMatchesList,
    cachedAdvancedMatches,
    delivery,
  });

  const postLogs = readRecentLogs({
    logsDir: params.logsDir,
    services: ['telegram', 'checker'],
    query: String(post.post_id),
    limit: 100,
  }).entries.filter(
    (entry) => entry.postId === post.post_id || entry.telegramId === user.telegram_id,
  );

  return {
    verdict: evaluation.verdict,
    evaluation,
    logs: postLogs.slice(-25),
  };
}
