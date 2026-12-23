import { trackingResult, type TrackingResult } from './tracking-result';
import type { DeleteResult, TrackedUser, User } from '##/platform/db/types';

import { and, eq } from 'drizzle-orm';

import { db } from '##/platform/db/client';
import { trackedUsers } from '##/platform/db/schema';

export type TrackedUserWithUser = TrackedUser & { user?: User | null };

export interface TrackedUserInput {
  telegram_id: string;
  username: string;
  only_topics?: boolean;
}

export async function saveTrackedUser(
  data: TrackedUserInput,
): Promise<TrackingResult<TrackedUser>> {
  const [created] = await db
    .insert(trackedUsers)
    .values({
      telegram_id: data.telegram_id,
      username: data.username.trim().toLowerCase(),
      only_topics: data.only_topics ?? false,
    })
    .onConflictDoNothing()
    .returning();
  return trackingResult(created);
}

export async function updateTrackedUserOnlyTopics(
  telegramId: string,
  username: string,
  onlyTopics: boolean,
): Promise<TrackedUser | undefined> {
  const [updated] = await db
    .update(trackedUsers)
    .set({ only_topics: onlyTopics })
    .where(and(eq(trackedUsers.telegram_id, telegramId), eq(trackedUsers.username, username)))
    .returning();
  return updated;
}

export async function findTrackedUsers(
  where?: Partial<TrackedUserInput>,
): Promise<TrackedUserWithUser[]> {
  const predicates = [];
  if (where?.telegram_id !== undefined) {
    predicates.push(eq(trackedUsers.telegram_id, where.telegram_id));
  }
  if (where?.username !== undefined) predicates.push(eq(trackedUsers.username, where.username));
  if (where?.only_topics !== undefined) {
    predicates.push(eq(trackedUsers.only_topics, where.only_topics));
  }

  const rows = await db.query.trackedUsers.findMany({
    where: predicates.length ? and(...predicates) : undefined,
    with: { user: true },
  });
  return rows as TrackedUserWithUser[];
}

export async function findOneTrackedUser(
  where?: Partial<TrackedUserInput>,
): Promise<TrackedUserWithUser | undefined> {
  const predicates = [];
  if (where?.telegram_id !== undefined) {
    predicates.push(eq(trackedUsers.telegram_id, where.telegram_id));
  }
  if (where?.username !== undefined) predicates.push(eq(trackedUsers.username, where.username));
  if (where?.only_topics !== undefined) {
    predicates.push(eq(trackedUsers.only_topics, where.only_topics));
  }

  const row = await db.query.trackedUsers.findFirst({
    where: predicates.length ? and(...predicates) : undefined,
    with: { user: true },
  });
  return row as TrackedUserWithUser | undefined;
}

export async function findTrackedUsersByTelegramId(
  telegramId: string,
): Promise<TrackedUserWithUser[]> {
  const rows = await db.query.trackedUsers.findMany({
    where: eq(trackedUsers.telegram_id, telegramId),
    with: { user: true },
  });
  return rows as TrackedUserWithUser[];
}

export async function deleteTrackedUser(
  telegramId: string,
  username: string,
): Promise<DeleteResult & { removed?: TrackedUser }> {
  const deleted = await db
    .delete(trackedUsers)
    .where(and(eq(trackedUsers.telegram_id, telegramId), eq(trackedUsers.username, username)))
    .returning();
  return { affected: deleted.length, removed: deleted[0] };
}
