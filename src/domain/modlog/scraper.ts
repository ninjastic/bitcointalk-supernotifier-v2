import type { NewModLog } from '##/platform/db/types';

import { load } from 'cheerio';
import { eq } from 'drizzle-orm';

import { db } from '##/platform/db/client';
import { modlog, modlogScrapeState } from '##/platform/db/schema';
import api from '##/platform/forum/http';
import logger from '##/platform/logger';

import { getNewModlogPrefixLength, parseModLogElement } from './parser';

export function fingerprintModlog(
  entry: Pick<NewModLog, 'type' | 'user_id' | 'topic_id' | 'post_id' | 'title'>,
): string {
  return JSON.stringify([
    entry.type,
    entry.user_id,
    entry.topic_id ?? null,
    entry.post_id ?? null,
    entry.title ?? null,
  ]);
}

export async function scrapeModLog(): Promise<number> {
  const started = new Date();
  const response = await api.get('modlog.php');
  const observedAt = response.config.observedAt ?? started;
  const $ = load(response.data);
  const logs = $('#helpmain > ul > li').toArray();

  if (!logs.length) {
    logger.warn('Missing modlog entries, preserving the last valid snapshot');
    return 0;
  }

  const parsedLogs: Array<{ fingerprint: string; entry: NewModLog }> = [];
  let parseFailed = false;

  for (const log of logs) {
    try {
      const entry = parseModLogElement(log);
      parsedLogs.push({
        fingerprint: fingerprintModlog(entry),
        entry,
      });
    } catch (error) {
      parseFailed = true;
      logger.error({ error }, 'Failed to parse modlog entry');
    }
  }

  if (parseFailed) {
    return 0;
  }

  const currentFingerprints = parsedLogs.map(({ fingerprint }) => fingerprint);

  return db.transaction(async (tx) => {
    const stateRows = await tx
      .select()
      .from(modlogScrapeState)
      .where(eq(modlogScrapeState.id, 1))
      .limit(1);
    const state = stateRows[0];

    let newLogs = parsedLogs;

    if (state) {
      const newPrefixLength = getNewModlogPrefixLength(state.fingerprints, currentFingerprints);
      newLogs = parsedLogs.slice(0, newPrefixLength);
    } else {
      const existingModlogs = await tx.select().from(modlog);
      const existingCounts = new Map<string, number>();

      for (const existing of existingModlogs) {
        const fingerprint = fingerprintModlog(existing);
        existingCounts.set(fingerprint, (existingCounts.get(fingerprint) ?? 0) + 1);
      }

      const seenCounts = new Map<string, number>();
      newLogs = parsedLogs.filter(({ fingerprint }) => {
        const seenCount = (seenCounts.get(fingerprint) ?? 0) + 1;
        seenCounts.set(fingerprint, seenCount);
        return seenCount > (existingCounts.get(fingerprint) ?? 0);
      });
    }

    if (newLogs.length) {
      // An overlap with the previous poll bounds the age of undated entries.
      const alert_since = state && newLogs.length < parsedLogs.length ? state.updated_at : null;
      await tx.insert(modlog).values(newLogs.map(({ entry }) => ({ ...entry, alert_since })));
    }

    await tx
      .insert(modlogScrapeState)
      .values({
        id: 1,
        fingerprints: currentFingerprints,
        updated_at: observedAt,
      })
      .onConflictDoUpdate({
        target: modlogScrapeState.id,
        set: {
          fingerprints: currentFingerprints,
          updated_at: observedAt,
        },
      });

    return newLogs.length;
  });
}
