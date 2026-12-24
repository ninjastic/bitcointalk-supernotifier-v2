import type { NotificationByType, NotificationMetadataByType } from '##/platform/db/types';

import { eq, inArray, or, sql } from 'drizzle-orm';

import { db } from '##/platform/db/client';
import { notifications } from '##/platform/db/schema';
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
