import { trackingResult, type TrackingResult } from './tracking-result';
import type { TrackedPhrase } from '##/platform/db/types';

import { and, eq } from 'drizzle-orm';

import { db } from '##/platform/db/client';
import { trackedPhrases } from '##/platform/db/schema';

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

export async function getTrackedPhrases(): Promise<TrackedPhrase[]> {
  return findTrackedPhrases({});
}

export async function findTrackedPhraseById(id: string): Promise<TrackedPhrase | undefined> {
  const [row] = await findTrackedPhrases({ id });
  return row;
}

export async function findTrackedPhrasesByTelegramId(telegramId: string): Promise<TrackedPhrase[]> {
  return findTrackedPhrases({ telegram_id: telegramId });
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

  return deleted;
}
