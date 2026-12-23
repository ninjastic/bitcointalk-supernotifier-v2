import { trackingResult, type TrackingResult } from './tracking-result';
import type { DeleteResult, Post, TrackedTopic, TrackedTopicUser } from '##/platform/db/types';

import { and, eq, sql } from 'drizzle-orm';

import { cache } from '##/platform/cache/cache';
import { db, pool } from '##/platform/db/client';
import { posts, trackedTopics, trackedTopicsUsers } from '##/platform/db/schema';
import { addForumScraperJob } from '##/platform/queues/forum-scraper';

export type TrackedTopicWithPost = TrackedTopic & { post?: Post | null };

export interface TrackedTopicWithReturningUser extends TrackedTopic {
  telegram_id: string | null;
  username: string | null;
}

export async function findTrackedTopicByTopicId(
  topicId: number,
): Promise<TrackedTopicWithPost | undefined> {
  const row = await db.query.trackedTopics.findFirst({
    where: eq(trackedTopics.topic_id, topicId),
    with: { post: true },
  });
  return row as TrackedTopicWithPost | undefined;
}

export async function findTrackedTopicByPostId(
  postId: number,
): Promise<TrackedTopicWithPost | undefined> {
  const row = await db.query.trackedTopics.findFirst({
    where: eq(trackedTopics.post_id, postId),
    with: { post: true },
  });
  return row as TrackedTopicWithPost | undefined;
}

export async function findTrackedTopicsByTelegramId(
  telegramId: string,
): Promise<TrackedTopicWithPost[]> {
  const rows = await db.query.trackedTopics.findMany({
    where: sql`${telegramId} = ANY(${trackedTopics.tracking})`,
    with: { post: true },
  });
  return rows as TrackedTopicWithPost[];
}

export async function getTrackedTopicsByTelegramIdCached(
  telegramId: string,
): Promise<TrackedTopicWithPost[]> {
  const cached = await cache.recover<TrackedTopicWithPost[]>(`trackedTopics:${telegramId}`);
  if (cached) return cached;

  const rows = await findTrackedTopicsByTelegramId(telegramId);
  await cache.save(`trackedTopics:${telegramId}`, rows, 'EX', 1800);
  return rows;
}

export async function findTrackedTopicsWithUsers(): Promise<TrackedTopic[]> {
  return db
    .select()
    .from(trackedTopics)
    .where(sql`array_length(${trackedTopics.tracking}, 1) > 0`);
}

export async function findAllTrackedTopicsReturningUsers(): Promise<
  TrackedTopicWithReturningUser[]
> {
  const result = await pool.query<TrackedTopicWithReturningUser>(
    `SELECT * FROM tracked_topics
     LEFT JOIN users ON users.telegram_id = ANY(tracked_topics.tracking)
     WHERE array_length(tracked_topics.tracking, 1) > 0`,
  );
  return result.rows;
}

export async function ensureTrackedTopic(topicId: number): Promise<TrackedTopicWithPost> {
  const existing = await findTrackedTopicByTopicId(topicId);
  if (existing) return existing;

  const { post: topicPost } = await addForumScraperJob('scrapeTopic', { topic_id: topicId }, true, {
    priority: 1,
  });

  if (!topicPost || topicPost.topic_id !== topicId) {
    throw new Error(`Could not scrape topic ${topicId}`);
  }

  await db
    .insert(trackedTopics)
    .values({
      post_id: topicPost.post_id,
      topic_id: topicPost.topic_id,
      tracking: [],
    })
    .onConflictDoNothing();
  const topic = await findTrackedTopicByTopicId(topicId);
  if (!topic) throw new Error(`Could not store topic ${topicId}`);
  return topic;
}

export async function addTrackedTopic(
  topicId: number,
  telegramId: string,
): Promise<TrackingResult<TrackedTopicWithPost>> {
  const topic = await ensureTrackedTopic(topicId);
  const [updated] = await db
    .update(trackedTopics)
    .set({ tracking: sql`array_append(${trackedTopics.tracking}, ${telegramId}::bigint)` })
    .where(
      and(
        eq(trackedTopics.topic_id, topicId),
        sql`NOT (${telegramId}::bigint = ANY(${trackedTopics.tracking}))`,
      ),
    )
    .returning();
  if (!updated) return { status: 'already_tracked' };
  await cache.invalidate(`trackedTopics:${telegramId}`);
  return trackingResult({ ...topic, ...updated });
}

export async function removeTrackedTopic(
  topicId: number,
  telegramId?: string,
): Promise<TrackedTopicWithPost> {
  const existing = await findTrackedTopicByTopicId(topicId);

  if (!existing) {
    throw new Error('Tracked topic does not exist.');
  }

  if (telegramId) {
    const [updated] = await db
      .update(trackedTopics)
      .set({ tracking: sql`array_remove(${trackedTopics.tracking}, ${telegramId}::bigint)` })
      .where(eq(trackedTopics.id, existing.id))
      .returning();

    await cache.invalidate(`trackedTopics:${telegramId}`);
    return { ...existing, ...updated };
  }

  return existing;
}

export async function findPostByTrackedTopic(topicId: number): Promise<Post | undefined> {
  const cacheKey = `trackedTopics:topicId:${topicId}`;
  const cached = await cache.recover<Post>(cacheKey);
  if (cached) return cached;

  const tracked = await findTrackedTopicByTopicId(topicId);
  const postRows = tracked?.post
    ? [tracked.post]
    : await db.select().from(posts).where(eq(posts.topic_id, topicId)).limit(1);
  const post = postRows[0];

  await cache.save(cacheKey, post, 'EX', 1800);
  return post;
}

export interface FindTrackedTopicUserConditions {
  telegram_id?: string;
  tracked_topic_id?: number;
  username?: string;
}

export async function findTrackedTopicUsers(
  conditions: FindTrackedTopicUserConditions,
): Promise<TrackedTopicUser[]> {
  const predicates = [];
  if (conditions.telegram_id !== undefined) {
    predicates.push(eq(trackedTopicsUsers.telegram_id, conditions.telegram_id));
  }
  if (conditions.tracked_topic_id !== undefined) {
    predicates.push(eq(trackedTopicsUsers.tracked_topic_id, conditions.tracked_topic_id));
  }
  if (conditions.username !== undefined) {
    predicates.push(eq(trackedTopicsUsers.username, conditions.username));
  }

  const query = db.select().from(trackedTopicsUsers);
  return predicates.length ? query.where(and(...predicates)) : query;
}

export async function findTrackedTopicUsersCached({
  telegram_id,
  topic_id,
  username,
}: {
  telegram_id?: string;
  topic_id?: number;
  username?: string;
}): Promise<TrackedTopicUser[]> {
  const cacheKey = `trackedTopics:${telegram_id}:${topic_id}:${username}`;
  const cached = await cache.recover<TrackedTopicUser[]>(cacheKey);
  if (cached) return cached;

  const rows = await findTrackedTopicUsers({
    telegram_id,
    tracked_topic_id: topic_id,
    username,
  });

  await cache.save(cacheKey, rows, 'EX', 1800);
  return rows;
}

export async function createTrackedTopicUser({
  username,
  telegram_id,
  topic_id,
}: {
  username: string;
  telegram_id: string;
  topic_id: number;
}): Promise<TrackedTopicUser> {
  const existing = await findTrackedTopicUsers({
    telegram_id,
    tracked_topic_id: topic_id,
    username,
  });

  if (existing.length > 0) {
    throw new Error('User already exists in the specified tracked topic');
  }

  const [created] = await db
    .insert(trackedTopicsUsers)
    .values({
      telegram_id,
      tracked_topic_id: topic_id,
      username,
    })
    .returning();

  await cache.invalidateByPrefix(`trackedTopics:${telegram_id}:*`);
  return created;
}

export async function deleteTrackedTopicUser(
  trackedTopicUser: Pick<TrackedTopicUser, 'id' | 'telegram_id' | 'tracked_topic_id'>,
): Promise<DeleteResult> {
  const deleted = await db
    .delete(trackedTopicsUsers)
    .where(eq(trackedTopicsUsers.id, trackedTopicUser.id))
    .returning({ id: trackedTopicsUsers.id });

  await cache.invalidateByPrefix(
    `trackedTopics:${trackedTopicUser.telegram_id}:${trackedTopicUser.tracked_topic_id}:*`,
  );

  return { affected: deleted.length };
}
