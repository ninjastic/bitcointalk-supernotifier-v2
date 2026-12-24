import { trackingResult, type TrackingResult } from './tracking-result';
import type { DeleteResult, Post, TrackedTopic, TrackedTopicUser } from '##/platform/db/types';

import { and, eq } from 'drizzle-orm';

import { db } from '##/platform/db/client';
import { posts, trackedTopics, trackedTopicsUsers } from '##/platform/db/schema';
import { addForumScraperJob } from '##/platform/queues/forum-scraper';

export type TrackedTopicWithPost = TrackedTopic & { post?: Post | null };

export async function findTrackedTopicByTopicId(
  topicId: number,
): Promise<TrackedTopicWithPost | undefined> {
  const row = await db.query.trackedTopics.findFirst({
    where: eq(trackedTopics.topic_id, topicId),
    with: { post: true },
  });
  return row as TrackedTopicWithPost | undefined;
}

export async function findTrackedTopicsByTelegramId(
  telegramId: string,
): Promise<TrackedTopicWithPost[]> {
  const rows = await db.query.trackedTopics.findMany({
    where: eq(trackedTopics.telegram_id, telegramId),
    with: { post: true },
  });
  return rows as TrackedTopicWithPost[];
}

export async function findTrackedTopicsWithUsers(): Promise<TrackedTopic[]> {
  return db.select().from(trackedTopics);
}

export async function addTrackedTopic(
  topicId: number,
  telegramId: string,
): Promise<TrackingResult<TrackedTopicWithPost>> {
  const existing = await findTrackedTopicByTopicId(topicId);
  const post =
    existing?.post ??
    (await addForumScraperJob('scrapeTopic', { topic_id: topicId }, true, { priority: 1 })).post;
  if (!post || post.topic_id !== topicId) throw new Error(`Could not scrape topic ${topicId}`);
  const [created] = await db
    .insert(trackedTopics)
    .values({ telegram_id: telegramId, topic_id: topicId, post_id: post.post_id })
    .onConflictDoNothing()
    .returning();
  return trackingResult(created ? { ...created, post } : undefined);
}

export async function removeTrackedTopic(topicId: number, telegramId: string) {
  // Capture the filters for Undo before the composite FK cascades the deletion.
  return db.transaction(async (tx) => {
    const where = and(
      eq(trackedTopics.telegram_id, telegramId),
      eq(trackedTopics.topic_id, topicId),
    );
    const existing = await tx.query.trackedTopics.findFirst({
      where,
      with: { post: true, trackedUsers: { columns: { username: true } } },
    });
    if (!existing) throw new Error('Tracked topic does not exist.');
    const [deleted] = await tx
      .delete(trackedTopics)
      .where(and(where, eq(trackedTopics.id, existing.id)))
      .returning();
    if (!deleted) throw new Error('Tracked topic does not exist.');
    return {
      ...deleted,
      post: existing.post,
      authors: existing.trackedUsers.map((row) => row.username),
    };
  });
}

export async function restoreTrackedTopic(
  telegramId: string,
  topicId: number,
  postId: number,
  authors: string[],
) {
  return db.transaction(async (tx) => {
    const [created] = await tx
      .insert(trackedTopics)
      .values({ telegram_id: telegramId, topic_id: topicId, post_id: postId })
      .onConflictDoNothing()
      .returning();
    if (created && authors.length) {
      await tx.insert(trackedTopicsUsers).values(
        authors.map((username) => ({
          telegram_id: telegramId,
          tracked_topic_id: topicId,
          username,
        })),
      );
    }
    return trackingResult(created);
  });
}

export async function findPostByTrackedTopic(topicId: number): Promise<Post | undefined> {
  const tracked = await findTrackedTopicByTopicId(topicId);
  const postRows = tracked?.post
    ? [tracked.post]
    : await db.select().from(posts).where(eq(posts.topic_id, topicId)).limit(1);
  const post = postRows[0];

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

export async function createTrackedTopicUser({
  username,
  telegram_id,
  topic_id,
}: {
  username: string;
  telegram_id: string;
  topic_id: number;
}): Promise<TrackingResult<TrackedTopicUser>> {
  const [created] = await db
    .insert(trackedTopicsUsers)
    .values({
      telegram_id,
      tracked_topic_id: topic_id,
      username: username.trim(),
    })
    .onConflictDoNothing()
    .returning();

  return trackingResult(created);
}

export async function deleteTrackedTopicUser(
  trackedTopicUser: Pick<TrackedTopicUser, 'id' | 'telegram_id' | 'tracked_topic_id'>,
): Promise<DeleteResult> {
  const deleted = await db
    .delete(trackedTopicsUsers)
    .where(eq(trackedTopicsUsers.id, trackedTopicUser.id))
    .returning({ id: trackedTopicsUsers.id });

  return { affected: deleted.length };
}
