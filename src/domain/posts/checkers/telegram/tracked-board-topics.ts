import type { TopicWithPost } from '##/domain/posts/topics';
import type { Post } from '##/platform/db/types';
import type { NotificationResult, RecipeMetadata } from '##/platform/queues/types';

import { subDays } from 'date-fns';
import { and, eq, gte, ne, count, sql } from 'drizzle-orm';

import { NotificationType } from '##/domain/notifications/notifications';
import { cache } from '##/platform/cache/cache';
import { db } from '##/platform/db/client';
import { posts, topics } from '##/platform/db/schema';
import { shouldNotifyUserWithIndex } from '##/platform/forum/utils';

import type { PreparedTrackedBoardContext } from './prepared-checker-data';

type Result = NotificationResult<RecipeMetadata['sendTrackedBoardNotification']>;

interface Params {
  topics: TopicWithPost[];
  context: PreparedTrackedBoardContext;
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
    .where(and(eq(posts.title, post.title), gte(posts.date, subDays(new Date(), 1))));

  return matchingTopics.length > 1;
}

async function checkIsTopicMoved(post: Post): Promise<boolean> {
  if (!post.title.startsWith('MOVED: ')) return false;

  const originalTitle = post.title.replace(/^MOVED: /, '');

  const matchingTopics = await db
    .select({ id: topics.id })
    .from(topics)
    .innerJoin(posts, eq(topics.post_id, posts.post_id))
    .where(and(eq(posts.title, originalTitle), gte(posts.date, subDays(new Date(), 7))));

  return matchingTopics.length > 0;
}

async function processTopic(
  topic: TopicWithPost,
  context: PreparedTrackedBoardContext,
): Promise<Result[]> {
  const data: Result[] = [];
  if (topic.post.board_id === null || topic.post.board_id === undefined) return data;

  const trackedBoardsWithMatchingTopics =
    context.trackedBoardsByBoardId.get(topic.post.board_id) ?? [];

  if (!trackedBoardsWithMatchingTopics.length) return data;
  const { post } = topic;
  const stats = await authorPostStats(post);
  if (stats.total < 10 && stats.duplicate) return data;
  if ((await checkPotentialSpam(post)) || (await checkIsTopicMoved(post))) return data;

  for (const trackedBoard of trackedBoardsWithMatchingTopics) {
    const { user } = trackedBoard;
    if (!user || !shouldNotifyUserWithIndex(post, user, context.ignoredIndex)) continue;
    const minimum =
      (await cache.recover<number>(`${user.telegram_id}:minTrackedBoardAuthorPostCount`)) ?? 1;
    if (stats.total < minimum) continue;
    data.push({
      userId: user.id,
      type: NotificationType.TRACKED_BOARD,
      metadata: { post, user, trackedBoard },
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
