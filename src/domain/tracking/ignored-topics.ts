import type { IgnoredTopic, Post } from '##/platform/db/types';

import { and, eq } from 'drizzle-orm';

import { trackingResult, type TrackingResult } from './tracking-result';
import { db } from '##/platform/db/client';
import { ignoredTopics } from '##/platform/db/schema';
import { addForumScraperJob } from '##/platform/queues/forum-scraper';

export type IgnoredTopicWithPost = IgnoredTopic & { post?: Post | null };

export async function findIgnoredTopicByTopicId(
  topicId: number,
  telegramId?: string,
): Promise<IgnoredTopicWithPost | undefined> {
  const row = await db.query.ignoredTopics.findFirst({
    where: and(
      eq(ignoredTopics.topic_id, topicId),
      telegramId === undefined ? undefined : eq(ignoredTopics.telegram_id, telegramId),
    ),
    with: { post: true },
  });
  return row as IgnoredTopicWithPost | undefined;
}

export async function findIgnoredTopicsByTelegramId(
  telegramId: string,
): Promise<IgnoredTopicWithPost[]> {
  const rows = await db.query.ignoredTopics.findMany({
    where: eq(ignoredTopics.telegram_id, telegramId),
    with: { post: true },
  });
  return rows as IgnoredTopicWithPost[];
}

export async function findIgnoredTopicsWithUsers(): Promise<IgnoredTopic[]> {
  return db.select().from(ignoredTopics);
}

export async function addIgnoredTopic(
  topicId: number,
  telegramId: string,
): Promise<TrackingResult<IgnoredTopicWithPost>> {
  const existing = await findIgnoredTopicByTopicId(topicId);
  const post =
    existing?.post ??
    (await addForumScraperJob('scrapeTopic', { topic_id: topicId }, true, { priority: 1 })).post;
  if (!post || post.topic_id !== topicId) throw new Error(`Could not scrape topic ${topicId}`);
  const [created] = await db
    .insert(ignoredTopics)
    .values({ telegram_id: telegramId, topic_id: topicId, post_id: post.post_id })
    .onConflictDoNothing()
    .returning();
  return trackingResult(created ? { ...created, post } : undefined);
}

export async function removeIgnoredTopic(
  topicId: number,
  telegramId: string,
): Promise<IgnoredTopicWithPost> {
  const [deleted] = await db
    .delete(ignoredTopics)
    .where(and(eq(ignoredTopics.telegram_id, telegramId), eq(ignoredTopics.topic_id, topicId)))
    .returning();
  if (!deleted) throw new Error('Ignored topic does not exist.');
  return deleted;
}
