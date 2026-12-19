import type { IgnoredUser } from '##/platform/db/types';

import { and, eq, sql } from 'drizzle-orm';

import { cache } from '##/platform/cache/cache';
import { db } from '##/platform/db/client';
import { ignoredUsers } from '##/platform/db/schema';

export async function findIgnoredUserByUsername(
  username: string,
): Promise<IgnoredUser | undefined> {
  const rows = await db
    .select()
    .from(ignoredUsers)
    .where(eq(ignoredUsers.username, username))
    .limit(1);
  return rows[0];
}

export async function findIgnoredUsersByTelegramId(telegramId: string): Promise<IgnoredUser[]> {
  return db
    .select()
    .from(ignoredUsers)
    .where(sql`${telegramId} = ANY(${ignoredUsers.ignoring})`);
}

export async function getIgnoredUsersByTelegramIdCached(
  telegramId: string,
): Promise<IgnoredUser[]> {
  const cached = await cache.recover<IgnoredUser[]>(`ignoredUsers:${telegramId}`);
  if (cached) return cached;

  const rows = await findIgnoredUsersByTelegramId(telegramId);
  await cache.save(`ignoredUsers:${telegramId}`, rows, 'EX', 1800);
  return rows;
}

export async function findAllIgnoredUsersWithUsers(): Promise<IgnoredUser[]> {
  return db
    .select()
    .from(ignoredUsers)
    .where(sql`array_length(${ignoredUsers.ignoring}, 1) > 0`);
}

export async function addIgnoredUser(username: string, telegramId?: string): Promise<IgnoredUser> {
  if (!(await findIgnoredUserByUsername(username))) {
    await db.insert(ignoredUsers).values({ username, ignoring: [] }).onConflictDoNothing();
  }

  if (telegramId) {
    const [updated] = await db
      .update(ignoredUsers)
      .set({ ignoring: sql`array_append(${ignoredUsers.ignoring}, ${telegramId}::bigint)` })
      .where(
        and(
          eq(ignoredUsers.username, username),
          sql`NOT (${telegramId}::bigint = ANY(${ignoredUsers.ignoring}))`,
        ),
      )
      .returning({ id: ignoredUsers.id });
    if (!updated) throw new Error('User already being ignored.');
    await cache.invalidate(`ignoredUsers:${telegramId}`);
  }
  return (await findIgnoredUserByUsername(username))!;
}

export async function removeIgnoredUser(
  username: string,
  telegramId?: string,
): Promise<IgnoredUser> {
  const existing = await findIgnoredUserByUsername(username);

  if (!existing) {
    throw new Error('Ignored user does not exist.');
  }

  if (telegramId) {
    const [updated] = await db
      .update(ignoredUsers)
      .set({ ignoring: sql`array_remove(${ignoredUsers.ignoring}, ${telegramId}::bigint)` })
      .where(eq(ignoredUsers.id, existing.id))
      .returning();

    await cache.invalidate(`ignoredUsers:${telegramId}`);
    return updated;
  }

  return existing;
}
