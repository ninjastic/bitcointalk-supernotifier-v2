import type { TrackedPhrase, User } from '##/platform/db/types';

import { and, eq } from 'drizzle-orm';

import { cache } from '##/platform/cache/cache';
import { db } from '##/platform/db/client';
import { trackedPhrases } from '##/platform/db/schema';

export type TrackedPhraseWithUser = TrackedPhrase & { user?: User | null };

export interface FindTrackedPhraseConditions {
  id?: string;
  telegram_id?: string;
  phrase?: string;
}

export async function findTrackedPhrases(
  conditions: FindTrackedPhraseConditions = {},
): Promise<TrackedPhrase[]> {
  const predicates = [];
  if (conditions.id !== undefined) predicates.push(eq(trackedPhrases.id, conditions.id));
  if (conditions.telegram_id !== undefined) {
    predicates.push(eq(trackedPhrases.telegram_id, conditions.telegram_id));
  }
  if (conditions.phrase !== undefined) {
    predicates.push(eq(trackedPhrases.phrase, conditions.phrase));
  }

  const query = db.select().from(trackedPhrases);
  return predicates.length ? query.where(and(...predicates)) : query;
}

export async function findAllTrackedPhrasesWithUsers(): Promise<TrackedPhraseWithUser[]> {
  const rows = await db.query.trackedPhrases.findMany({
    with: { user: true },
  });
  return rows as TrackedPhraseWithUser[];
}

export async function getTrackedPhrases(): Promise<TrackedPhraseWithUser[]> {
  const cached = await cache.recover<TrackedPhraseWithUser[]>('trackedPhrases');
  if (cached) return cached;

  const rows = await findAllTrackedPhrasesWithUsers();
  await cache.save('trackedPhrases', rows);
  return rows;
}

export async function findTrackedPhraseById(id: string): Promise<TrackedPhrase | undefined> {
  const cacheKey = `trackedPhrases:${id}`;
  const cached = await cache.recover<TrackedPhrase>(cacheKey);
  if (cached) return cached;

  const rows = await findTrackedPhrases({ id });
  const row = rows[0];
  await cache.save(cacheKey, row, 'EX', 1800);
  return row;
}

export async function findTrackedPhrasesByTelegramId(telegramId: string): Promise<TrackedPhrase[]> {
  const cacheKey = `trackedPhrases:${telegramId}`;
  const cached = await cache.recover<TrackedPhrase[]>(cacheKey);
  if (cached) return cached;

  const rows = await findTrackedPhrases({ telegram_id: telegramId });
  await cache.save(cacheKey, rows, 'EX', 1800);
  return rows;
}

export async function createTrackedPhrase({
  telegram_id,
  phrase,
}: {
  telegram_id: string;
  phrase: string;
}): Promise<TrackedPhrase> {
  const existing = await findTrackedPhrases({ telegram_id, phrase });
  if (existing.length > 0) {
    throw new Error('Tracked phrase already exists');
  }

  const [created] = await db.insert(trackedPhrases).values({ telegram_id, phrase }).returning();

  await cache.invalidate('trackedPhrases');
  await cache.invalidate(`trackedPhrases:${telegram_id}`);
  return created;
}

export async function removeTrackedPhrase(id: string, telegramId?: string): Promise<TrackedPhrase> {
  const existing = (await findTrackedPhrases({ id, telegram_id: telegramId }))[0];
  if (!existing) {
    throw new Error('Tracked phrase does not exist.');
  }

  await db.delete(trackedPhrases).where(eq(trackedPhrases.id, existing.id));
  await cache.invalidate(`trackedPhrases:${telegramId}`);
  await cache.invalidate('trackedPhrases');
  return existing;
}
