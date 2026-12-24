import type { NotificationByType, NotificationMetadataByType } from '##/platform/db/types';

import { and, eq, inArray, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import { db } from '##/platform/db/client';
import {
  boards,
  notifications,
  posts,
  topics,
  trackedUsers,
  ignoredUsers,
  trackedTopics,
  ignoredTopics,
  trackedBoards,
  ignoredBoards,
  trackedPhrases,
} from '##/platform/db/schema';
import { NotificationType } from '##/platform/db/types';

export { NotificationType };
export type {
  AdvancedMatchData,
  AdvancedMatchNotification,
  AutoTrackTopicRequestData,
  AutoTrackTopicRequestNotification,
  MeritData,
  MeritNotification,
  Notification,
  NotificationByType,
  NotificationMetadataByType,
  PostMentionData,
  PostMentionNotification,
  RemoveTopicData,
  RemoveTopicNotification,
  SigBanData,
  SigBanNotification,
  SigBanRemovedNotification,
  TrackedBoardData,
  TrackedBoardNotification,
  TrackedPhraseData,
  TrackedPhraseNotification,
  TrackedTopicData,
  TrackedTopicNotification,
  TrackedUserData,
  TrackedUserNotification,
} from '##/platform/db/types';

export const notificationDedupeKey = {
  post: (telegramId: string, postId: number) => `post-${telegramId}-${postId}`,
  merit: (telegramId: string, meritId: string) => `merit-${telegramId}-${meritId}`,
  modlog: (modlogId: string, telegramId: string) => `modlog-${modlogId}-${telegramId}`,
};

export interface CreateNotificationInput<T extends NotificationType = NotificationType> {
  id?: string;
  type: T;
  dedupe_key?: string | null;
  telegram_id: string;
  metadata: NotificationMetadataByType[T];
}

export async function createNotification<T extends NotificationType>(
  data: CreateNotificationInput<T>,
): Promise<NotificationByType[T]> {
  const dedupeKey = data.dedupe_key ?? null;
  const insert = db.insert(notifications).values({
    id: data.id,
    type: data.type,
    dedupe_key: dedupeKey,
    telegram_id: data.telegram_id,
    metadata: data.metadata as unknown as Record<string, unknown>,
  });
  // A worker can lose its connection after the insert has committed.
  const hasConflictTarget = Boolean(data.id || dedupeKey);
  const [created] = await (hasConflictTarget ? insert.onConflictDoNothing() : insert).returning();
  if (created) return created as unknown as NotificationByType[T];

  const lookups = [];
  if (data.id) lookups.push(eq(notifications.id, data.id));
  if (dedupeKey) lookups.push(eq(notifications.dedupe_key, dedupeKey));
  const [previous] = await db
    .select()
    .from(notifications)
    .where(lookups.length === 1 ? lookups[0] : or(...lookups))
    .limit(1);
  return previous as unknown as NotificationByType[T];
}

const DEDUPE_LOOKUP_CHUNK_SIZE = 500;

export async function findExistingNotificationKeys(dedupeKeys: string[]): Promise<Set<string>> {
  const uniqueKeys = Array.from(new Set(dedupeKeys));
  if (!uniqueKeys.length) return new Set();

  const existing = new Set<string>();
  for (let i = 0; i < uniqueKeys.length; i += DEDUPE_LOOKUP_CHUNK_SIZE) {
    const chunk = uniqueKeys.slice(i, i + DEDUPE_LOOKUP_CHUNK_SIZE);
    const rows = await db
      .select({ dedupe_key: notifications.dedupe_key })
      .from(notifications)
      .where(inArray(notifications.dedupe_key, chunk));

    for (const row of rows) {
      if (row.dedupe_key) existing.add(row.dedupe_key);
    }
  }

  return existing;
}

export async function getNotificationCounts(): Promise<{
  mentions: number;
  merits: number;
  total: number;
}> {
  const rows = await db
    .select({
      type: notifications.type,
      count: sql<number>`count(*)::int`,
    })
    .from(notifications)
    .groupBy(notifications.type);

  let mentions = 0;
  let merits = 0;

  for (const row of rows) {
    if (row.type === NotificationType.MERIT) {
      merits += row.count;
    } else {
      mentions += row.count;
    }
  }

  return { mentions, merits, total: mentions + merits };
}

export async function findNotificationPost(telegramId: string, ref: number | string) {
  const openingPost = alias(posts, 'opening_post');
  // Replies identify a message within a chat. Buttons carry the notification UUID.
  const [post] = await db
    .select({
      id: notifications.id,
      type: notifications.type,
      phrase: sql<string | null>`${notifications.metadata}->>'phrase'`,
      phraseId: trackedPhrases.id,
      trackedAuthor: trackedUsers.username,
      ignoredAuthor: ignoredUsers.username,
      trackedTopic: trackedTopics.id,
      ignoredTopic: ignoredTopics.id,
      trackedBoard: trackedBoards.id,
      ignoredBoard: ignoredBoards.id,
      author: posts.author,
      topicId: posts.topic_id,
      title: posts.title,
      topicTitle: openingPost.title,
      boardId: boards.board_id,
      boardName: boards.name,
    })
    .from(notifications)
    .innerJoin(posts, sql`${posts.post_id} = (${notifications.metadata}->>'post_id')::integer`)
    .leftJoin(topics, eq(topics.topic_id, posts.topic_id))
    .leftJoin(openingPost, eq(openingPost.post_id, topics.post_id))
    .leftJoin(boards, eq(boards.board_id, posts.board_id))
    .leftJoin(
      trackedUsers,
      and(
        eq(trackedUsers.telegram_id, notifications.telegram_id),
        sql`lower(btrim(${trackedUsers.username})) = lower(btrim(${posts.author}))`,
      ),
    )
    .leftJoin(
      ignoredUsers,
      and(
        eq(ignoredUsers.telegram_id, notifications.telegram_id),
        sql`lower(btrim(${ignoredUsers.username})) = lower(btrim(${posts.author}))`,
      ),
    )
    .leftJoin(
      trackedTopics,
      and(
        eq(trackedTopics.telegram_id, notifications.telegram_id),
        eq(trackedTopics.topic_id, posts.topic_id),
      ),
    )
    .leftJoin(
      ignoredTopics,
      and(
        eq(ignoredTopics.telegram_id, notifications.telegram_id),
        eq(ignoredTopics.topic_id, posts.topic_id),
      ),
    )
    .leftJoin(
      trackedBoards,
      and(
        eq(trackedBoards.telegram_id, notifications.telegram_id),
        eq(trackedBoards.board_id, boards.board_id),
      ),
    )
    .leftJoin(
      ignoredBoards,
      and(
        eq(ignoredBoards.telegram_id, notifications.telegram_id),
        eq(ignoredBoards.board_id, boards.board_id),
      ),
    )
    .leftJoin(
      trackedPhrases,
      and(
        eq(trackedPhrases.telegram_id, notifications.telegram_id),
        eq(notifications.type, 'tracked_phrase'),
        sql`lower(btrim(${trackedPhrases.phrase})) = lower(btrim(${notifications.metadata}->>'phrase'))`,
      ),
    )
    .where(
      and(
        eq(notifications.telegram_id, telegramId),
        sql`${notifications.metadata} ? 'telegram_message_id'`,
        typeof ref === 'number'
          ? sql`${notifications.metadata}->>'telegram_message_id' = ${String(ref)}`
          : eq(notifications.id, ref),
      ),
    )
    .limit(1);
  return post;
}
