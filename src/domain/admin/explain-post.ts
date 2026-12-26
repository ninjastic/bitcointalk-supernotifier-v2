import { pendingMentions } from '##/domain/posts/checkers/inputs';
import {
  type ExplainMatcherResult,
  type AdvancedRule,
  getIgnoreFlags,
  evaluateMentionRule,
  evaluateTrackedTopicRule,
  evaluateTrackedUserRule,
  evaluateTrackedBoardRule,
  evaluateTrackedPhraseRule,
  evaluateAdvancedMatchRule,
  evaluateAutoTrackRule,
} from '##/domain/posts/checkers/rules';
import { and, eq } from 'drizzle-orm';

import { notificationDedupeKey, NotificationType } from '##/domain/notifications/notifications';
import { getBoardsByIdMap } from '##/domain/posts/boards';
import { notificationTypePriority } from '##/domain/posts/checkers/checker';
import {
  fetchTrackedBoardTopicChecks,
  type TrackedBoardTopicChecks,
} from '##/domain/posts/checkers/telegram/tracked-board-topics';
import { findAdvancedMatches } from '##/domain/tracking/advanced-matches';
import { findIgnoredBoardsByTelegramId } from '##/domain/tracking/ignored-boards';
import { findIgnoredTopicsByTelegramId } from '##/domain/tracking/ignored-topics';
import { findTrackedBoardsByTelegramId } from '##/domain/tracking/tracked-boards';
import { findTrackedPhrases } from '##/domain/tracking/tracked-phrases';
import { findTrackedTopicUsers } from '##/domain/tracking/tracked-topics';
import { findTrackedUsersByTelegramId } from '##/domain/tracking/tracked-users';
import { findIgnoredUsersByTelegramId } from '##/domain/users/ignored-users';
import { db } from '##/platform/db/client';
import { posts, topics, trackedTopics } from '##/platform/db/schema';
import type {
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
import { createNotificationIgnoreIndex, preparePostMentionContent } from '##/platform/forum/utils';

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
  trackedBoardChecks: TrackedBoardTopicChecks | null;
  trackedPhrases: TrackedPhrase[];
  advancedMatches: AdvancedRule[];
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

function summarizeRules(
  type: NotificationType,
  label: string,
  results: ExplainMatcherResult[],
): ExplainMatcherResult {
  const matches = results.filter((row) => row.status === 'would_notify');
  if (matches.length)
    return {
      type,
      label,
      status: 'would_notify',
      reasons: [`Matched ${label}: ${matches.flatMap((row) => row.reasons).join(', ')}`],
    };
  return (
    results.find((row) => row.status === 'suppressed') ?? {
      type,
      label,
      status: 'no_match',
      reasons: [
        results.length
          ? `None of user's ${results.length} ${label} rule(s) matched`
          : `User has no ${label} rules`,
        ...results.flatMap((row) => row.reasons),
      ],
    }
  );
}
function synthesizePostVerdict(params: {
  post: Post;
  user: User;
  delivery: ExplainDeliveryEvidence;
  matchers: ExplainMatcherResult[];
  winner: NotificationType | null;
  scrapeLagMs: number;
  exceededThreeHourWindowAtScrape: boolean;
}): ExplainEvaluationResult['verdict'] {
  const { post, user, delivery, matchers, winner, scrapeLagMs, exceededThreeHourWindowAtScrape } =
    params;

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
    if (Date.now() >= +post.date + THREE_HOURS_MS)
      likelyCauses.push('Post alerts expired three hours after publication.');
    if (!post.checked) likelyCauses.push('Post has checked=false (not yet processed by checker).');
    if (exceededThreeHourWindowAtScrape) {
      likelyCauses.push(
        `Post scrape lag was ${Math.round(scrapeLagMs / 60000)}m (>3h checker window in findLatestUncheckedPosts).`,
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
  const ignoreIndex = createNotificationIgnoreIndex(
    input.ignoredUsers,
    input.ignoredTopics,
    input.ignoredBoards,
  );
  const ignores = getIgnoreFlags(post, user, ignoreIndex);
  const ctx = { ...input, isTopicOp, ignoreIndex };
  const contentLower = post.content.toLowerCase();
  const matchers = [
    evaluateMentionRule({
      ...ctx,
      prepared: preparePostMentionContent(post.content),
      explain: true,
    }),
    evaluateTrackedTopicRule(ctx),
    evaluateTrackedUserRule(ctx),
    evaluateTrackedBoardRule(ctx),
    summarizeRules(
      NotificationType.TRACKED_PHRASE,
      'Tracked Phrase',
      input.trackedPhrases.map(({ phrase }) =>
        evaluateTrackedPhraseRule({ ...ctx, phrase, contentLower }),
      ),
    ),
    summarizeRules(
      NotificationType.ADVANCED_MATCH,
      'Advanced Match',
      input.advancedMatches.map((rule) => evaluateAdvancedMatchRule({ ...ctx, rule })),
    ),
    evaluateAutoTrackRule(ctx),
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
    advancedMatchesList,
    delivery,
  ] = await Promise.all([
    getBoardsByIdMap(),
    db.select().from(topics).where(eq(topics.topic_id, post.topic_id)).limit(1),
    pendingMentions(post.post_id),
    findIgnoredUsersByTelegramId(user.telegram_id),
    findIgnoredTopicsByTelegramId(user.telegram_id),
    findIgnoredBoardsByTelegramId(user.telegram_id),
    db
      .select()
      .from(trackedTopics)
      .where(
        and(
          eq(trackedTopics.topic_id, post.topic_id),
          eq(trackedTopics.telegram_id, user.telegram_id),
        ),
      )
      .limit(1),
    findTrackedTopicUsers({ telegram_id: user.telegram_id, tracked_topic_id: post.topic_id }),
    findTrackedUsersByTelegramId(user.telegram_id),
    findTrackedBoardsByTelegramId(user.telegram_id),
    findTrackedPhrases({ telegram_id: user.telegram_id }),
    findAdvancedMatches({ telegram_id: user.telegram_id }),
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
    trackedBoard && isTopicOp ? await fetchTrackedBoardTopicChecks(post) : null;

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
    advancedMatches: advancedMatchesList,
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
