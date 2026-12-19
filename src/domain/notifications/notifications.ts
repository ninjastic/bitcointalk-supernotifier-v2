import type { SQL } from 'drizzle-orm';
import type {
  Notification,
  NotificationByType,
  NotificationMetadataByType,
} from '##/platform/db/types';

import { and, eq, or, sql } from 'drizzle-orm';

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

export const ALLOWED_NOTIFICATION_METADATA_KEYS = new Set([
  'post_id',
  'history',
  'merit_id',
  'board_id',
  'author',
  'phrase',
  'advanced_match_id',
  'topic_id',
  'user_id',
  'posts_removed_count',
]);

export function buildMetadataPredicates(metadata: Record<string, unknown>): SQL[] {
  const predicates: SQL[] = [];

  for (const [key, value] of Object.entries(metadata)) {
    if (!ALLOWED_NOTIFICATION_METADATA_KEYS.has(key)) {
      throw new Error(`Invalid notification metadata key: ${key}`);
    }
    predicates.push(sql`${notifications.metadata}->>'${sql.raw(key)}' = ${String(value)}`);
  }

  return predicates;
}

export interface CreateNotificationInput<T extends NotificationType = NotificationType> {
  id?: string;
  type: T;
  telegram_id: string;
  metadata: NotificationMetadataByType[T];
}

export interface FindNotificationConditions<T extends NotificationType = NotificationType> {
  type: T;
  telegram_id: string;
  metadata: Partial<Record<string, string | number | boolean>>;
}

export async function createNotification<T extends NotificationType>(
  data: CreateNotificationInput<T>,
): Promise<NotificationByType[T]> {
  const insert = db.insert(notifications).values({
    id: data.id,
    type: data.type,
    telegram_id: data.telegram_id,
    metadata: data.metadata as unknown as Record<string, unknown>,
  });
  // A worker can lose its connection after the insert has committed.
  const [created] = await (
    data.id ? insert.onConflictDoNothing({ target: notifications.id }) : insert
  ).returning();
  if (created) return created as unknown as NotificationByType[T];
  const [previous] = await db.select().from(notifications).where(eq(notifications.id, data.id!));
  return previous as unknown as NotificationByType[T];
}

export async function findOneNotification<T extends NotificationType>(
  conditions: FindNotificationConditions<T>,
): Promise<NotificationByType[T] | undefined> {
  const predicates: SQL[] = [
    eq(notifications.type, conditions.type),
    eq(notifications.telegram_id, conditions.telegram_id),
    ...buildMetadataPredicates(conditions.metadata),
  ];

  const rows = await db
    .select()
    .from(notifications)
    .where(and(...predicates))
    .limit(1);

  return rows[0] as unknown as NotificationByType[T] | undefined;
}

export async function findManyNotificationsByType<T extends NotificationType>(
  type: T,
  conditionsList: Array<Omit<FindNotificationConditions<T>, 'type'>>,
): Promise<Array<NotificationByType[T]>> {
  if (!conditionsList.length) return [];

  const orClauses = conditionsList.map((conditions) => {
    const inner: SQL[] = [
      eq(notifications.telegram_id, conditions.telegram_id),
      ...buildMetadataPredicates(conditions.metadata),
    ];
    return and(...inner)!;
  });

  const rows = await db
    .select()
    .from(notifications)
    .where(and(eq(notifications.type, type), or(...orClauses)));

  return rows as unknown as Array<NotificationByType[T]>;
}

export async function findManyNotificationsByTelegramAndPostId(
  conditionsList: Array<{ telegram_id: string; post_id: number }>,
): Promise<Notification[]> {
  if (!conditionsList.length) return [];

  const orClauses = conditionsList.map(
    (conditions) =>
      and(
        eq(notifications.telegram_id, conditions.telegram_id),
        sql`${notifications.metadata}->>'post_id' = ${String(conditions.post_id)}`,
      )!,
  );

  const rows = await db
    .select()
    .from(notifications)
    .where(or(...orClauses));

  return rows as unknown as Notification[];
}
