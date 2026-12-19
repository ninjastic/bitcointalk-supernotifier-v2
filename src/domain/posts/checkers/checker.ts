import type {
  AdvancedMatchWithRelations,
  Post,
  PostVersion,
  TrackedTopic,
  TrackedTopicUser,
  User,
} from '##/platform/db/types';
import type { NotificationResult, RecipeMetadata, RecipeNames } from '##/platform/queues/types';

import { sub } from 'date-fns';
import { and, eq, gte, isNotNull } from 'drizzle-orm';

import {
  findManyNotificationsByTelegramAndPostId,
  NotificationType,
} from '##/domain/notifications/notifications';
import { findLatestUncheckedPosts } from '##/domain/posts/posts';
import { findPendingTopics } from '##/domain/posts/topics';
import { getAdvancedMatches } from '##/domain/tracking/advanced-matches';
import { findIgnoredBoards } from '##/domain/tracking/ignored-boards';
import { findIgnoredTopicsWithUsers } from '##/domain/tracking/ignored-topics';
import { findAllTrackedBoards } from '##/domain/tracking/tracked-boards';
import { getTrackedPhrases } from '##/domain/tracking/tracked-phrases';
import {
  findTrackedTopicUsers,
  findTrackedTopicsWithUsers,
} from '##/domain/tracking/tracked-topics';
import { findTrackedUsers } from '##/domain/tracking/tracked-users';
import { findAllIgnoredUsersWithUsers } from '##/domain/users/ignored-users';
import { findUsersByTelegramIds, getUsersForPostAlerts } from '##/domain/users/users';
import { db } from '##/platform/db/client';
import { posts, postsVersions } from '##/platform/db/schema';
import {
  createMentionRegex,
  createNotificationIgnoreIndex,
  preparePostMentionContent,
} from '##/platform/forum/utils';
import logger from '##/platform/logger';
import { commitNotifications, type PendingNotification } from '##/domain/notifications/outbox';

import { telegramAdvancedMatchesChecker } from './telegram/advanced-matches';
import { telegramAutoTrackTopicsChecker } from './telegram/auto-track-topics';
import { telegramMentionsChecker } from './telegram/mentions';
import type {
  PreparedAdvancedMatch,
  PreparedCheckerPost,
  PreparedTrackedBoardContext,
  PreparedTrackedPhrase,
  PreparedTrackedTopicContext,
  PreparedTrackedUserContext,
} from './telegram/prepared-checker-data';
import { telegramTrackedBoardTopicsChecker } from './telegram/tracked-board-topics';
import { telegramTrackedPhrasesChecker } from './telegram/tracked-phrases';
import { telegramTrackedTopicsChecker } from './telegram/tracked-topics';
import { telegramTrackedUserTopicsChecker } from './telegram/tracked-user-topics';
import { telegramTrackedUsersChecker } from './telegram/tracked-users';

type AnyRecipeMetadata = RecipeMetadata[RecipeNames];
type ProcessorResult = NotificationResult<AnyRecipeMetadata>;

interface ProcessorResultWithJob {
  jobName: RecipeNames;
  result: ProcessorResult;
}

interface QueuedNotificationCandidate extends ProcessorResultWithJob {
  notificationKey: string;
}

interface PostVersionWithPost extends PostVersion {
  post: Post;
}

const notificationTypePriority: Record<NotificationType, number> = {
  [NotificationType.POST_MENTION]: 0,
  [NotificationType.TRACKED_TOPIC]: 1,
  [NotificationType.TRACKED_USER]: 2,
  [NotificationType.TRACKED_BOARD]: 3,
  [NotificationType.TRACKED_PHRASE]: 4,
  [NotificationType.ADVANCED_MATCH]: 5,
  [NotificationType.AUTO_TRACK_TOPIC_REQUEST]: 6,
  [NotificationType.MERIT]: 7,
  [NotificationType.REMOVE_TOPIC]: 8,
  [NotificationType.SIG_BAN]: 9,
  [NotificationType.SIG_BAN_REMOVED]: 10,
};

function groupByNumberKey<T>(
  items: T[],
  keySelector: (item: T) => number | null | undefined,
): Map<number, T[]> {
  const grouped = new Map<number, T[]>();

  items.forEach((item) => {
    const key = keySelector(item);
    if (key === null || key === undefined) return;

    const current = grouped.get(key) ?? [];
    current.push(item);
    grouped.set(key, current);
  });

  return grouped;
}

function groupByStringKey<T>(
  items: T[],
  keySelector: (item: T) => string | null | undefined,
): Map<string, T[]> {
  const grouped = new Map<string, T[]>();

  items.forEach((item) => {
    const key = keySelector(item)?.toLowerCase();
    if (!key) return;

    const current = grouped.get(key) ?? [];
    current.push(item);
    grouped.set(key, current);
  });

  return grouped;
}

function chunkArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
}

async function fetchCandidateData() {
  const [recentPosts, uncheckedTopics, versionRows] = await Promise.all([
    findLatestUncheckedPosts(),
    findPendingTopics(),
    db
      .select({ version: postsVersions, post: posts })
      .from(postsVersions)
      .innerJoin(posts, eq(postsVersions.post_id, posts.post_id))
      .where(
        and(
          isNotNull(postsVersions.new_content),
          eq(postsVersions.deleted, false),
          gte(posts.date, sub(new Date(), { hours: 3 })),
        ),
      ),
  ]);

  const versions: PostVersionWithPost[] = versionRows.map((row) => ({
    ...row.version,
    post: row.post,
  }));

  return { posts: recentPosts, uncheckedTopics, postsVersions: versions };
}

async function fetchSupportData() {
  const [
    usersList,
    trackedBoardsList,
    trackedUsersList,
    trackedPhrasesList,
    advancedMatchesList,
    trackedTopicsList,
    ignoredUsersList,
    ignoredTopicsList,
    ignoredBoardsList,
    trackedTopicUsersFilters,
  ] = await Promise.all([
    getUsersForPostAlerts(),
    findAllTrackedBoards(),
    findTrackedUsers(),
    getTrackedPhrases(),
    getAdvancedMatches(),
    findTrackedTopicsWithUsers(),
    findAllIgnoredUsersWithUsers(),
    findIgnoredTopicsWithUsers(),
    findIgnoredBoards(),
    findTrackedTopicUsers({}),
  ]);

  const trackedTopicTelegramIds = Array.from(
    new Set(trackedTopicsList.flatMap((topic) => topic.tracking)),
  );
  const trackedTopicUsers = await findUsersByTelegramIds(trackedTopicTelegramIds);

  return {
    users: usersList,
    trackedBoards: trackedBoardsList,
    trackedUsers: trackedUsersList,
    trackedPhrases: trackedPhrasesList,
    advancedMatches: advancedMatchesList,
    trackedTopics: trackedTopicsList,
    ignoredUsers: ignoredUsersList,
    ignoredTopics: ignoredTopicsList,
    ignoredBoards: ignoredBoardsList,
    trackedTopicUsers,
    trackedTopicUsersFilters,
  };
}

function preparePosts(postsList: Post[]): PreparedCheckerPost[] {
  return postsList.map((post) => ({
    post,
    preparedMentionContent: preparePostMentionContent(post.content),
  }));
}

function preparePostVersions(versions: PostVersionWithPost[]): PreparedCheckerPost[] {
  return versions
    .filter((postVersion) => postVersion.new_content)
    .map((postVersion) => ({
      post: {
        ...postVersion.post,
        content: postVersion.new_content!,
        title: postVersion.new_title ?? postVersion.post.title,
      },
      preparedMentionContent: preparePostMentionContent(postVersion.new_content!),
    }));
}

function prepareAdvancedMatches(
  advancedMatchesList: AdvancedMatchWithRelations[],
): PreparedAdvancedMatch[] {
  return advancedMatchesList.flatMap((advancedMatch) => {
    if (
      !advancedMatch.title_regex &&
      !advancedMatch.content_regex &&
      !advancedMatch.authors?.length &&
      !advancedMatch.boards?.length &&
      !advancedMatch.topics?.length
    ) {
      return [];
    }

    try {
      return [
        {
          advancedMatch,
          titleExpression: advancedMatch.title_regex
            ? new RegExp(advancedMatch.title_regex, 'i')
            : null,
          contentExpression: advancedMatch.content_regex
            ? new RegExp(advancedMatch.content_regex, 'i')
            : null,
        },
      ];
    } catch (error) {
      logger.error({ error, advancedMatchId: advancedMatch.id }, 'Invalid advanced match regex');
      return [];
    }
  });
}

function getResultMetadata(result: ProcessorResult): { post: Post | null; user: User | null } {
  let post: Post | null = null;
  let user: User | null = null;

  if ('post' in result.metadata) {
    post = result.metadata.post;
  } else if ('topic' in result.metadata && 'post' in result.metadata.topic) {
    post = (result.metadata.topic as { post: Post }).post;
  }

  if ('user' in result.metadata) {
    user = result.metadata.user;
  }

  return { post, user };
}

function selectPreferredCandidate(
  currentCandidate: QueuedNotificationCandidate | undefined,
  nextCandidate: QueuedNotificationCandidate,
): QueuedNotificationCandidate {
  if (!currentCandidate) return nextCandidate;

  return notificationTypePriority[nextCandidate.result.type] <
    notificationTypePriority[currentCandidate.result.type]
    ? nextCandidate
    : currentCandidate;
}

async function findExistingUserPostNotificationKeys(
  candidates: QueuedNotificationCandidate[],
): Promise<Set<string>> {
  const notificationConditions = new Map<string, { telegram_id: string; post_id: number }>();

  candidates.forEach((candidate) => {
    const { post, user } = getResultMetadata(candidate.result);
    if (!post || !user?.telegram_id) return;

    notificationConditions.set(candidate.notificationKey, {
      telegram_id: user.telegram_id,
      post_id: post.post_id,
    });
  });

  const existingKeys = new Set<string>();
  const conditionChunks = chunkArray(Array.from(notificationConditions.values()), 100);

  for (const conditionChunk of conditionChunks) {
    const existingNotifications = await findManyNotificationsByTelegramAndPostId(conditionChunk);

    existingNotifications.forEach((notification) => {
      const metadata = notification.metadata as { post_id?: number };
      if (!metadata.post_id || notification.type === NotificationType.MERIT) return;

      existingKeys.add(`post-${notification.telegram_id}-${metadata.post_id}`);
    });
  }

  return existingKeys;
}

async function processResults(results: ProcessorResultWithJob[]): Promise<PendingNotification[]> {
  const candidatesByUserPostKey = new Map<string, QueuedNotificationCandidate>();

  for (const item of results) {
    const { post, user } = getResultMetadata(item.result);
    if (!post || !user?.telegram_id) continue;

    const notificationKey = `post-${user.telegram_id}-${post.post_id}`;
    const candidate = { ...item, notificationKey };

    candidatesByUserPostKey.set(
      notificationKey,
      selectPreferredCandidate(candidatesByUserPostKey.get(notificationKey), candidate),
    );
  }

  const candidates = Array.from(candidatesByUserPostKey.values());
  const existing = await findExistingUserPostNotificationKeys(candidates);
  return candidates
    .filter((candidate) => !existing.has(candidate.notificationKey))
    .map((candidate) => ({
      job_id: candidate.notificationKey,
      recipe: candidate.jobName,
      payload: candidate.result.metadata,
    }));
}

export async function checkPosts(): Promise<void> {
  try {
    logger.debug('Starting checkPosts');

    const {
      posts: recentPosts,
      uncheckedTopics: pendingTopics,
      postsVersions: versions,
    } = await fetchCandidateData();

    // Apply freshness at discovery time. A checker outage must not expire pending work.
    const uncheckedTopics = pendingTopics.filter(
      ({ post, created_at }) => !post.archive && post.date >= sub(created_at, { hours: 24 }),
    );
    if (!recentPosts.length && !pendingTopics.length && !versions.length) {
      logger.debug('checkPosts skipped because there is no candidate work');
      return;
    }

    const {
      users: usersList,
      trackedBoards: trackedBoardsList,
      trackedUsers: trackedUsersList,
      trackedPhrases: trackedPhrasesList,
      advancedMatches: advancedMatchesList,
      trackedTopics: trackedTopicsList,
      ignoredUsers: ignoredUsersList,
      ignoredTopics: ignoredTopicsList,
      ignoredBoards: ignoredBoardsList,
      trackedTopicUsers,
      trackedTopicUsersFilters,
    } = await fetchSupportData();

    logger.debug(
      {
        postsCount: recentPosts.length,
        topicsCount: uncheckedTopics.length,
        postsVersionsCount: versions.length,
        usersCount: usersList.length,
      },
      'Fetched checker data',
    );

    const preparedPosts = preparePosts(recentPosts);
    const preparedPostVersions = preparePostVersions(versions);
    const preparedTrackedPhrases: PreparedTrackedPhrase[] = trackedPhrasesList.map(
      (trackedPhrase) => ({
        trackedPhrase,
        expression: createMentionRegex(trackedPhrase.phrase),
      }),
    );
    const preparedAdvancedMatches = prepareAdvancedMatches(advancedMatchesList);
    const regularAdvancedMatches = preparedAdvancedMatches.filter(
      (prepared) => !prepared.advancedMatch.only_topics,
    );
    const topicAdvancedMatches = preparedAdvancedMatches.filter(
      (prepared) => prepared.advancedMatch.only_topics,
    );
    const trackedUserContext: PreparedTrackedUserContext = {
      trackedUsersByUsername: groupByStringKey(
        trackedUsersList,
        (trackedUser) => trackedUser.username,
      ),
    };
    const trackedBoardContext: PreparedTrackedBoardContext = {
      trackedBoardsByBoardId: groupByNumberKey(
        trackedBoardsList,
        (trackedBoard) => trackedBoard.board_id,
      ),
      ignoredIndex: createNotificationIgnoreIndex(ignoredUsersList, [], []),
    };
    const trackedTopicContext: PreparedTrackedTopicContext = {
      trackedTopicsByTopicId: new Map<number, TrackedTopic>(
        trackedTopicsList.map((trackedTopic) => [trackedTopic.topic_id, trackedTopic]),
      ),
      usersByTelegramId: new Map<string, User>(
        trackedTopicUsers.map((user) => [user.telegram_id, user]),
      ),
      trackedTopicUsersByKey: groupByStringKey<TrackedTopicUser>(
        trackedTopicUsersFilters,
        (trackedTopicUser) =>
          `${trackedTopicUser.telegram_id}:${trackedTopicUser.tracked_topic_id}`,
      ),
      ignoredIndex: createNotificationIgnoreIndex(ignoredUsersList, [], []),
    };

    const processorResults: ProcessorResultWithJob[] = [];

    const runProcessor = async (jobName: RecipeNames, runner: () => Promise<ProcessorResult[]>) => {
      try {
        const res = await runner();
        processorResults.push(...res.map((result) => ({ result, jobName })));
      } catch (error) {
        logger.error({ error, jobName }, `${jobName} errored`);
        throw error;
      }
    };

    await runProcessor('sendMentionNotification', () =>
      telegramMentionsChecker({
        posts: preparedPosts,
        postsVersions: preparedPostVersions,
        users: usersList.filter((user) => user.enable_mentions),
        ignoredUsers: ignoredUsersList,
        ignoredTopics: ignoredTopicsList,
        ignoredBoards: ignoredBoardsList,
      }),
    );

    await runProcessor('sendPhraseTrackingNotification', () =>
      telegramTrackedPhrasesChecker({
        posts: recentPosts,
        trackedPhrases: preparedTrackedPhrases,
        ignoredUsers: ignoredUsersList,
        ignoredTopics: ignoredTopicsList,
        ignoredBoards: ignoredBoardsList,
      }),
    );

    await runProcessor('sendAdvancedMatchNotification', () =>
      telegramAdvancedMatchesChecker({
        posts: recentPosts,
        advancedMatches: regularAdvancedMatches,
        ignoredUsers: ignoredUsersList,
        ignoredTopics: ignoredTopicsList,
        ignoredBoards: ignoredBoardsList,
      }),
    );

    await runProcessor('sendAdvancedMatchNotification', () =>
      telegramAdvancedMatchesChecker({
        posts: uncheckedTopics.map((topic) => topic.post),
        advancedMatches: topicAdvancedMatches,
        ignoredUsers: ignoredUsersList,
        ignoredTopics: ignoredTopicsList,
        ignoredBoards: ignoredBoardsList,
      }),
    );

    await runProcessor('sendTopicTrackingNotification', () =>
      telegramTrackedTopicsChecker({ posts: recentPosts, context: trackedTopicContext }),
    );

    await runProcessor('sendTrackedUserNotification', () =>
      telegramTrackedUsersChecker({ posts: recentPosts, context: trackedUserContext }),
    );

    await runProcessor('sendTrackedBoardNotification', () =>
      telegramTrackedBoardTopicsChecker({ topics: uncheckedTopics, context: trackedBoardContext }),
    );

    await runProcessor('sendTrackedUserNotification', () =>
      telegramTrackedUserTopicsChecker({ topics: uncheckedTopics, context: trackedUserContext }),
    );

    await runProcessor('sendAutoTrackTopicRequestNotification', () =>
      telegramAutoTrackTopicsChecker({ topics: uncheckedTopics, users: usersList }),
    );

    await commitNotifications(await processResults(processorResults), {
      postIds: recentPosts.map((post) => post.post_id),
      topicIds: pendingTopics.map((topic) => topic.topic_id),
    });

    logger.debug('checkPosts completed successfully');
  } catch (error) {
    logger.error({ error }, 'checkPosts failed');
    throw error;
  }
}
