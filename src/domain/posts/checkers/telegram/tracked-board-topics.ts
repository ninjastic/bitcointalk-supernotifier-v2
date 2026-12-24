import { shouldNotifyUserWithIndex } from '##/platform/forum/utils';
import { IGNORE_POLICIES, evaluateTrackedBoardRule } from '../rules';
import type { TopicWithPost } from '##/domain/posts/topics';
import type { Board, Post } from '##/platform/db/types';
import type { NotificationResult, RecipeMetadata } from '##/platform/queues/types';

import { subDays } from 'date-fns';
import { and, count, eq, gte, ne, sql } from 'drizzle-orm';

import { NotificationType } from '##/domain/notifications/notifications';
import { db } from '##/platform/db/client';
import { posts, topics } from '##/platform/db/schema';

import type { CheckerContext } from './prepared-checker-data';

type Result = NotificationResult<RecipeMetadata['sendTrackedBoardNotification']>;

interface Params {
  topics: TopicWithPost[];
  context: CheckerContext;
}

async function authorPostStats(post: Post) {
  const [stats] = await db
    .select({
      total: count(),
      duplicate: sql<boolean>`bool_or(${posts.title} = ${post.title})`,
    })
    .from(posts)
    .where(and(eq(posts.author_uid, post.author_uid), ne(posts.post_id, post.post_id)));
  return { total: stats.total + 1, duplicate: stats.duplicate };
}

async function checkPotentialSpam(post: Post): Promise<boolean> {
  const matchingTopics = await db
    .select({ id: topics.id })
    .from(topics)
    .innerJoin(posts, eq(topics.post_id, posts.post_id))
    .where(and(eq(posts.title, post.title), gte(posts.date, subDays(new Date(), 1))))
    .limit(2);

  return matchingTopics.length > 1;
}

async function checkIsTopicMoved(post: Post): Promise<boolean> {
  if (!post.title.startsWith('MOVED: ')) return false;

  const originalTitle = post.title.replace(/^MOVED: /, '');

  const matchingTopics = await db
    .select({ id: topics.id })
    .from(topics)
    .innerJoin(posts, eq(topics.post_id, posts.post_id))
    .where(and(eq(posts.title, originalTitle), gte(posts.date, subDays(new Date(), 7))))
    .limit(1);

  return matchingTopics.length > 0;
}

export interface TrackedBoardTopicChecks {
  authorTotalPosts: number;
  authorDuplicateTitle: boolean;
  isPotentialSpam: boolean;
  isTopicMoved: boolean;
}

export async function fetchTrackedBoardTopicChecks(post: Post): Promise<TrackedBoardTopicChecks> {
  const stats = await authorPostStats(post);
  const duplicate = stats.total < 10 && stats.duplicate;
  const isPotentialSpam = !duplicate && (await checkPotentialSpam(post));
  const isTopicMoved = !duplicate && !isPotentialSpam && (await checkIsTopicMoved(post));

  return {
    authorTotalPosts: stats.total,
    authorDuplicateTitle: Boolean(stats.duplicate),
    isPotentialSpam,
    isTopicMoved,
  };
}

async function processTopic(topic: TopicWithPost, context: CheckerContext): Promise<Result[]> {
  const data: Result[] = [];
  const { post } = topic;
  if (post.board_id === null || post.board_id === undefined) return data;

  const trackedBoardsWithMatchingTopics = context.trackedBoardsByBoardId.get(post.board_id) ?? [];
  if (!trackedBoardsWithMatchingTopics.length) return data;

  let checks: TrackedBoardTopicChecks | undefined;
  for (const trackedBoard of trackedBoardsWithMatchingTopics) {
    const user = context.usersByTelegramId.get(trackedBoard.telegram_id);
    if (
      !user ||
      !shouldNotifyUserWithIndex(post, user, context.ignoreIndex, IGNORE_POLICIES.trackedBoard)
    )
      continue;
    if (!checks) {
      checks = await fetchTrackedBoardTopicChecks(post);
      if (
        (checks.authorTotalPosts < 10 && checks.authorDuplicateTitle) ||
        checks.isPotentialSpam ||
        checks.isTopicMoved
      )
        return data;
    }
    if (
      evaluateTrackedBoardRule({
        post,
        user,
        ignoreIndex: context.ignoreIndex,
        trackedBoard,
        trackedBoardChecks: checks,
        isTopicOp: true,
      }).status !== 'would_notify'
    )
      continue;
    data.push({
      userId: user.id,
      type: NotificationType.TRACKED_BOARD,
      metadata: {
        post,
        user,
        trackedBoard: {
          ...trackedBoard,
          board: (context.boardsById.get(trackedBoard.board_id) ?? null) as Board | null,
        } as RecipeMetadata['sendTrackedBoardNotification']['trackedBoard'],
      },
    });
  }

  return data;
}

export async function telegramTrackedBoardTopicsChecker({
  topics: topicsList,
  context,
}: Params): Promise<Result[]> {
  const data: Result[] = [];

  for (const topic of topicsList) {
    data.push(...(await processTopic(topic, context)));
  }

  return data;
}
