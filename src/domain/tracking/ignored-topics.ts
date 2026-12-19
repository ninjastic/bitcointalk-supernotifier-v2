import type { IgnoredTopic, Post } from '##/platform/db/types';

import { and, eq, sql } from 'drizzle-orm';

import { cache } from '##/platform/cache/cache';
import { db } from '##/platform/db/client';
import { ignoredTopics } from '##/platform/db/schema';
import { addForumScraperJob } from '##/platform/queues/forum-scraper';

export type IgnoredTopicWithPost = IgnoredTopic & { post?: Post | null };

export async function findIgnoredTopicByTopicId(
  topicId: number,
): Promise<IgnoredTopicWithPost | undefined> {
  const row = await db.query.ignoredTopics.findFirst({
    where: eq(ignoredTopics.topic_id, topicId),
    with: { post: true },
  });
  return row as IgnoredTopicWithPost | undefined;
}

export async function findIgnoredTopicByPostId(
  postId: number,
): Promise<IgnoredTopicWithPost | undefined> {
  const row = await db.query.ignoredTopics.findFirst({
    where: eq(ignoredTopics.post_id, postId),
    with: { post: true },
  });
  return row as IgnoredTopicWithPost | undefined;
}

export async function findIgnoredTopicsByTelegramId(
  telegramId: string,
): Promise<IgnoredTopicWithPost[]> {
  const rows = await db.query.ignoredTopics.findMany({
    where: sql`${telegramId} = ANY(${ignoredTopics.ignoring})`,
    with: { post: true },
  });
  return rows as IgnoredTopicWithPost[];
}

export async function getIgnoredTopicsByTelegramIdCached(
  telegramId: string,
): Promise<IgnoredTopicWithPost[]> {
  const cached = await cache.recover<IgnoredTopicWithPost[]>(`ignoredTopics:${telegramId}`);
  if (cached) return cached;

  const rows = await findIgnoredTopicsByTelegramId(telegramId);
  await cache.save(`ignoredTopics:${telegramId}`, rows, 'EX', 1800);
  return rows;
}

export async function findIgnoredTopicsWithUsers(): Promise<IgnoredTopic[]> {
  return db
    .select()
    .from(ignoredTopics)
    .where(sql`array_length(${ignoredTopics.ignoring}, 1) > 0`);
}

export async function addIgnoredTopic(
  topicId: number,
  telegramId?: string,
): Promise<IgnoredTopicWithPost> {
  if (!(await findIgnoredTopicByTopicId(topicId))) {
    const { post: topicPost } = await addForumScraperJob(
      'scrapeTopic',
      { topic_id: topicId },
      true,
      {
        priority: 1,
      },
    );

    if (!topicPost) {
      throw new Error(`Could not scrape topic ${topicId}`);
    }

    await db
      .insert(ignoredTopics)
      .values({
        post_id: topicPost.post_id,
        topic_id: topicPost.topic_id,
        ignoring: [],
      })
      .onConflictDoNothing();
  }

  if (telegramId) {
    const [updated] = await db
      .update(ignoredTopics)
      .set({ ignoring: sql`array_append(${ignoredTopics.ignoring}, ${telegramId}::bigint)` })
      .where(
        and(
          eq(ignoredTopics.topic_id, topicId),
          sql`NOT (${telegramId}::bigint = ANY(${ignoredTopics.ignoring}))`,
        ),
      )
      .returning({ id: ignoredTopics.id });
    if (!updated) throw new Error('Topic already being ignored.');
    await cache.invalidate(`ignoredTopics:${telegramId}`);
  }
  return (await findIgnoredTopicByTopicId(topicId))!;
}

export async function removeIgnoredTopic(
  postId: number,
  telegramId?: string,
): Promise<IgnoredTopicWithPost> {
  const existing = await findIgnoredTopicByPostId(postId);

  if (!existing) {
    throw new Error('Ignored topic does not exist.');
  }

  if (telegramId) {
    const [updated] = await db
      .update(ignoredTopics)
      .set({ ignoring: sql`array_remove(${ignoredTopics.ignoring}, ${telegramId}::bigint)` })
      .where(eq(ignoredTopics.id, existing.id))
      .returning();

    await cache.invalidate(`ignoredTopics:${telegramId}`);
    return { ...existing, ...updated };
  }

  return existing;
}
