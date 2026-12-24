import type { NewTopic, Post, Topic } from '##/platform/db/types';

import { eq } from 'drizzle-orm';

import { db } from '##/platform/db/client';
import { posts, topics } from '##/platform/db/schema';

export type TopicWithPost = Topic & { post: Post };

export async function saveTopic(data: NewTopic): Promise<Topic> {
  const [saved] = await db.insert(topics).values(data).returning();
  return saved;
}

export async function findTopicByTopicId(topicId: number): Promise<Topic | undefined> {
  const rows = await db.select().from(topics).where(eq(topics.topic_id, topicId)).limit(1);
  return rows[0];
}

export async function findPendingTopics(): Promise<TopicWithPost[]> {
  const rows = await db
    .select({
      topic: topics,
      post: posts,
    })
    .from(topics)
    .innerJoin(posts, eq(topics.post_id, posts.post_id))
    .where(eq(topics.notification_pending, true))
    .orderBy(topics.topic_id)
    .limit(500);

  return rows.map((row) => ({ ...row.topic, post: row.post }));
}
