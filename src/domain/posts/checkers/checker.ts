import type { Post, PostVersion, TrackedTopic, TrackedTopicUser, User } from '##/platform/db/types';
import type { NotificationResult, RecipeMetadata, RecipeNames } from '##/platform/queues/types';

import { sub } from 'date-fns';
import { and, asc, eq, isNotNull } from 'drizzle-orm';

import {
  findExistingNotificationKeys,
  notificationDedupeKey,
  NotificationType,
} from '##/domain/notifications/notifications';
import { commitNotifications, type PendingNotification } from '##/domain/notifications/outbox';
import { getBoardsByIdMap } from '##/domain/posts/boards';
import { findLatestUncheckedPosts } from '##/domain/posts/posts';
import { findPendingTopics } from '##/domain/posts/topics';
import {
  type CheckerAdvancedMatch,
  getCheckerAdvancedMatches,
} from '##/domain/tracking/advanced-matches';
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
import { findActiveUsers } from '##/domain/users/users';
import { db } from '##/platform/db/client';
import { posts, postsVersions } from '##/platform/db/schema';
import {
  createMentionRegex,
  createNotificationIgnoreIndex,
  getCachedRegex,
  preparePostMentionContent,
} from '##/platform/forum/utils';
import logger from '##/platform/logger';

import { telegramAdvancedMatchesChecker } from './telegram/advanced-matches';
import { telegramAutoTrackTopicsChecker } from './telegram/auto-track-topics';
import { telegramMentionsChecker } from './telegram/mentions';
import type {
  CheckerContext,
  PreparedAdvancedMatch,
  PreparedCheckerPost,
  PreparedTrackedPhrase,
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

  for (const item of items) {
    const key = keySelector(item);
    if (key === null || key === undefined) continue;

    const current = grouped.get(key) ?? [];
    current.push(item);
    grouped.set(key, current);
  }

  return grouped;
}

function groupByStringKey<T>(
  items: T[],
  keySelector: (item: T) => string | null | undefined,
): Map<string, T[]> {
  const grouped = new Map<string, T[]>();

  for (const item of items) {
    const key = keySelector(item)?.toLowerCase();
    if (!key) continue;

    const current = grouped.get(key) ?? [];
    current.push(item);
    grouped.set(key, current);
  }

  return grouped;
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
          eq(postsVersions.checked, false),
          isNotNull(postsVersions.new_content),
          eq(postsVersions.deleted, false),
        ),
      )
      .orderBy(asc(postsVersions.id))
      .limit(500),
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
    boardsById,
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
    findActiveUsers(),
    getBoardsByIdMap(),
    findAllTrackedBoards(),
    findTrackedUsers(),
    getTrackedPhrases(),
    getCheckerAdvancedMatches(),
    findTrackedTopicsWithUsers(),
    findAllIgnoredUsersWithUsers(),
    findIgnoredTopicsWithUsers(),
    findIgnoredBoards(),
    findTrackedTopicUsers({}),
  ]);

  return {
    users: usersList,
    boardsById,
    trackedBoards: trackedBoardsList,
    trackedUsers: trackedUsersList,
    trackedPhrases: trackedPhrasesList,
    advancedMatches: advancedMatchesList,
    trackedTopics: trackedTopicsList,
    ignoredUsers: ignoredUsersList,
    ignoredTopics: ignoredTopicsList,
    ignoredBoards: ignoredBoardsList,
    trackedTopicUsersFilters,
  };
}

function preparePosts(postsList: Post[]): PreparedCheckerPost[] {
  return postsList.map((post) => ({
    post,
    preparedMentionContent: preparePostMentionContent(post.content),
    contentLower: post.content.toLowerCase(),
  }));
}

function preparePostVersions(versions: PostVersionWithPost[]): PreparedCheckerPost[] {
  return versions
    .filter((postVersion) => postVersion.new_content && !postVersion.post.archive)
    .map((postVersion) => {
      const content = postVersion.new_content!;
      return {
        post: {
          ...postVersion.post,
          content,
          title: postVersion.new_title ?? postVersion.post.title,
        },
        preparedMentionContent: preparePostMentionContent(content),
        contentLower: content.toLowerCase(),
      };
    });
}

function prepareAdvancedMatches(
  advancedMatchesList: CheckerAdvancedMatch[],
): PreparedAdvancedMatch[] {
  return advancedMatchesList.flatMap((advancedMatch) => {
    if (
      !advancedMatch.title_regex &&
      !advancedMatch.content_regex &&
      !advancedMatch.authors.length &&
      !advancedMatch.boards.length &&
      !advancedMatch.topics.length
    ) {
      return [];
    }

    try {
      return [
        {
          advancedMatch,
          titleExpression: advancedMatch.title_regex
            ? getCachedRegex(advancedMatch.title_regex, 'i')
            : null,
          contentExpression: advancedMatch.content_regex
            ? getCachedRegex(advancedMatch.content_regex, 'i')
            : null,
          authorsLower: advancedMatch.authors.length
            ? new Set(advancedMatch.authors.map((a) => a.author.toLowerCase()))
            : null,
          boardIds: advancedMatch.boards.length
            ? new Set(advancedMatch.boards.map((b) => b.board_id))
            : null,
          topicIds: advancedMatch.topics.length
            ? new Set(advancedMatch.topics.map((t) => t.topic_id))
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

async function processResults(results: ProcessorResultWithJob[]): Promise<PendingNotification[]> {
  const candidatesByUserPostKey = new Map<string, QueuedNotificationCandidate>();

  for (const item of results) {
    const { post, user } = getResultMetadata(item.result);
    if (!post || !user?.telegram_id) continue;

    const notificationKey = notificationDedupeKey.post(user.telegram_id, post.post_id);
    const candidate = { ...item, notificationKey };

    candidatesByUserPostKey.set(
      notificationKey,
      selectPreferredCandidate(candidatesByUserPostKey.get(notificationKey), candidate),
    );
  }

  const candidates = Array.from(candidatesByUserPostKey.values());
  const existing = await findExistingNotificationKeys(
    candidates.map((candidate) => candidate.notificationKey),
  );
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
      boardsById,
      trackedBoards: trackedBoardsList,
      trackedUsers: trackedUsersList,
      trackedPhrases: trackedPhrasesList,
      advancedMatches: advancedMatchesList,
      trackedTopics: trackedTopicsList,
      ignoredUsers: ignoredUsersList,
      ignoredTopics: ignoredTopicsList,
      ignoredBoards: ignoredBoardsList,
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
        phraseLower: trackedPhrase.phrase.toLowerCase(),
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

    const context: CheckerContext = {
      usersByTelegramId: new Map<string, User>(usersList.map((user) => [user.telegram_id, user])),
      mentionUsers: usersList.filter(
        (user) => !user.is_group && user.enable_mentions && Boolean(user.username),
      ),
      autoTrackUsersByUid: groupByNumberKey(
        usersList.filter(
          (user) => !user.is_group && user.enable_auto_track_topics && user.user_id !== null,
        ),
        (user) => user.user_id,
      ),
      boardsById,
      ignoreIndex: createNotificationIgnoreIndex(
        ignoredUsersList,
        ignoredTopicsList,
        ignoredBoardsList,
      ),
      trackedTopicsByTopicId: new Map<number, TrackedTopic>(
        trackedTopicsList.map((trackedTopic) => [trackedTopic.topic_id, trackedTopic]),
      ),
      trackedTopicUsersByKey: groupByStringKey<TrackedTopicUser>(
        trackedTopicUsersFilters,
        (trackedTopicUser) =>
          `${trackedTopicUser.telegram_id}:${trackedTopicUser.tracked_topic_id}`,
      ),
      trackedUsersByUsername: groupByStringKey(
        trackedUsersList,
        (trackedUser) => trackedUser.username,
      ),
      trackedBoardsByBoardId: groupByNumberKey(
        trackedBoardsList,
        (trackedBoard) => trackedBoard.board_id,
      ),
    };

    const processorResults: ProcessorResultWithJob[] = [];

    const pushResults = (jobName: RecipeNames, res: ProcessorResult[]) => {
      for (const result of res) {
        processorResults.push({ result, jobName });
      }
    };

    pushResults(
      'sendMentionNotification',
      telegramMentionsChecker({
        posts: preparedPosts,
        postsVersions: preparedPostVersions,
        context,
      }),
    );

    pushResults(
      'sendPhraseTrackingNotification',
      telegramTrackedPhrasesChecker({
        posts: preparedPosts,
        trackedPhrases: preparedTrackedPhrases,
        context,
      }),
    );

    pushResults(
      'sendAdvancedMatchNotification',
      telegramAdvancedMatchesChecker({
        posts: recentPosts,
        advancedMatches: regularAdvancedMatches,
        context,
      }),
    );

    pushResults(
      'sendAdvancedMatchNotification',
      telegramAdvancedMatchesChecker({
        posts: uncheckedTopics.map((topic) => topic.post),
        advancedMatches: topicAdvancedMatches,
        context,
      }),
    );

    pushResults(
      'sendTopicTrackingNotification',
      telegramTrackedTopicsChecker({ posts: recentPosts, context }),
    );

    pushResults(
      'sendTrackedUserNotification',
      telegramTrackedUsersChecker({ posts: recentPosts, context }),
    );

    pushResults(
      'sendTrackedBoardNotification',
      await telegramTrackedBoardTopicsChecker({ topics: uncheckedTopics, context }),
    );

    pushResults(
      'sendTrackedUserNotification',
      telegramTrackedUserTopicsChecker({ topics: uncheckedTopics, context }),
    );

    pushResults(
      'sendAutoTrackTopicRequestNotification',
      telegramAutoTrackTopicsChecker({ topics: uncheckedTopics, context }),
    );

    await commitNotifications(await processResults(processorResults), {
      postIds: recentPosts.map((post) => post.post_id),
      topicIds: pendingTopics.map((topic) => topic.topic_id),
      versionIds: versions.map((version) => version.id),
    });

    logger.debug('checkPosts completed successfully');
  } catch (error) {
    logger.error({ error }, 'checkPosts failed');
    throw error;
  }
}
