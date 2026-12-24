import type { IgnoredUser } from '##/platform/db/types';

import { and, eq, sql } from 'drizzle-orm';

import { trackingResult } from '../tracking/tracking-result';
import { db } from '##/platform/db/client';
import { ignoredUsers } from '##/platform/db/schema';

export async function findIgnoredUsersByTelegramId(telegramId: string): Promise<IgnoredUser[]> {
  return db.select().from(ignoredUsers).where(eq(ignoredUsers.telegram_id, telegramId));
}

export async function findAllIgnoredUsersWithUsers(): Promise<IgnoredUser[]> {
  return db.select().from(ignoredUsers);
}

export async function addIgnoredUser(username: string, telegramId: string) {
  const [created] = await db
    .insert(ignoredUsers)
    .values({ username: username.trim(), telegram_id: telegramId })
    .onConflictDoNothing()
    .returning();
  return trackingResult(created);
}

export async function removeIgnoredUser(username: string, telegramId: string) {
  const [deleted] = await db
    .delete(ignoredUsers)
    .where(
      and(
        eq(ignoredUsers.telegram_id, telegramId),
        sql`lower(btrim(${ignoredUsers.username})) = lower(btrim(${username}))`,
      ),
    )
    .returning();
  if (!deleted) throw new Error('Ignored user does not exist.');
  return deleted;
}
