import { trackingResult, type TrackingResult } from './tracking-result';
import type { TrackedPhrase, User } from '##/platform/db/types';

import { and, eq } from 'drizzle-orm';

import { cache } from '##/platform/cache/cache';
import { db } from '##/platform/db/client';
import { trackedPhrases } from '##/platform/db/schema';

// Ignore pre-migration caches that can still contain duplicate subscriptions.
export const TRACKED_PHRASES_CACHE = 'trackedPhrases:v2';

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
  const cached = await cache.recover<TrackedPhraseWithUser[]>(TRACKED_PHRASES_CACHE);
  if (cached) return cached;

  const rows = await findAllTrackedPhrasesWithUsers();
  await cache.save(TRACKED_PHRASES_CACHE, rows);
  return rows;
}

export async function findTrackedPhraseById(id: string): Promise<TrackedPhrase | undefined> {
  const cacheKey = `${TRACKED_PHRASES_CACHE}:${id}`;
  const cached = await cache.recover<TrackedPhrase>(cacheKey);
  if (cached) return cached;

  const rows = await findTrackedPhrases({ id });
  const row = rows[0];
  if (row) {
    await cache.save(cacheKey, row, 'EX', 1800);
  }
  return row;
}

export async function findTrackedPhrasesByTelegramId(telegramId: string): Promise<TrackedPhrase[]> {
  const cacheKey = `${TRACKED_PHRASES_CACHE}:${telegramId}`;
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
}): Promise<TrackingResult<TrackedPhrase>> {
  const [created] = await db
    .insert(trackedPhrases)
    .values({ telegram_id, phrase: phrase.trim() })
    .onConflictDoNothing()
    .returning();

  if (created) {
    await cache.invalidate(TRACKED_PHRASES_CACHE);
    await cache.invalidate(`${TRACKED_PHRASES_CACHE}:${telegram_id}`);
  }
  return trackingResult(created);
}

export async function removeTrackedPhrase(id: string, telegramId?: string): Promise<TrackedPhrase> {
  const condition =
    telegramId !== undefined
      ? and(eq(trackedPhrases.id, id), eq(trackedPhrases.telegram_id, telegramId))
      : eq(trackedPhrases.id, id);
  const [deleted] = await db.delete(trackedPhrases).where(condition).returning();
  if (!deleted) {
    throw new Error('Tracked phrase does not exist.');
  }

  await cache.invalidate(`${TRACKED_PHRASES_CACHE}:${deleted.telegram_id}`);
  await cache.invalidate(`${TRACKED_PHRASES_CACHE}:${deleted.id}`);
  await cache.invalidate(TRACKED_PHRASES_CACHE);
  return deleted;
}
