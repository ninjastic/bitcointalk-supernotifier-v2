import { count } from 'drizzle-orm';

import { getScheduledPostRescrapes } from '##/domain/posts/versions';
import { CHECKER_ADVANCED_MATCHES_CACHE } from '##/domain/tracking/advanced-matches';
import { TRACKED_PHRASES_CACHE } from '##/domain/tracking/tracked-phrases';
import { cache, getRedisClient } from '##/platform/cache/cache';
import { db } from '##/platform/db/client';
import { advancedMatches, trackedPhrases } from '##/platform/db/schema';

type AdminCacheKey = 'trackedPhrases' | 'advancedMatches' | 'apiMeta';

const CACHE_REDIS_KEYS: Record<AdminCacheKey, string> = {
  trackedPhrases: TRACKED_PHRASES_CACHE,
  advancedMatches: CHECKER_ADVANCED_MATCHES_CACHE,
  apiMeta: 'apiMeta',
};

interface CacheEntryStatus {
  key: AdminCacheKey;
  redisKey: string;
  exists: boolean;
  ttlSeconds: number | null;
  cachedCount: number | null;
  dbCount: number | null;
  inSync: boolean;
}

export interface AdminCacheStatus {
  checkedAt: string;
  entries: CacheEntryStatus[];
  rescrapeSchedulesCount: number | null;
  redis: {
    usedMemoryHuman: string | null;
    connectedClients: number | null;
  };
}

function parseRedisInfoField(raw: string, field: string): string | null {
  const prefix = `${field}:`;
  for (const line of raw.split(/\r?\n/)) {
    if (line.startsWith(prefix)) {
      return line.slice(prefix.length).trim() || null;
    }
  }
  return null;
}

function normalizeTtl(ttl: number): number | null {
  return ttl >= -1 ? ttl : null;
}

async function readArrayCacheMeta(redisKey: string): Promise<{
  exists: boolean;
  ttlSeconds: number | null;
  cachedCount: number | null;
}> {
  const redis = getRedisClient();
  const [raw, ttl] = await Promise.all([
    redis.get(redisKey).catch(() => null),
    redis.ttl(redisKey).catch(() => -2),
  ]);

  if (raw === null) {
    return { exists: false, ttlSeconds: null, cachedCount: null };
  }

  let cachedCount: number | null = null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) cachedCount = parsed.length;
  } catch {
    cachedCount = null;
  }

  return {
    exists: true,
    ttlSeconds: normalizeTtl(ttl),
    cachedCount,
  };
}

export async function getAdminCacheStatus(): Promise<AdminCacheStatus> {
  const redis = getRedisClient();

  const [
    phrasesMeta,
    phrasesDbRows,
    advancedMeta,
    advancedDbRows,
    apiMetaExistsRaw,
    apiMetaTtlRaw,
    rescrapeSchedules,
    memoryInfo,
    clientsInfo,
  ] = await Promise.all([
    readArrayCacheMeta(TRACKED_PHRASES_CACHE),
    db.select({ total: count() }).from(trackedPhrases),
    readArrayCacheMeta(CHECKER_ADVANCED_MATCHES_CACHE),
    db.select({ total: count() }).from(advancedMatches),
    redis.exists('apiMeta').catch(() => 0),
    redis.ttl('apiMeta').catch(() => -2),
    getScheduledPostRescrapes().catch(() => null),
    redis.info('memory').catch(() => ''),
    redis.info('clients').catch(() => ''),
  ]);

  const phrasesDbCount = Number(phrasesDbRows[0]?.total ?? 0);
  const advancedDbCount = Number(advancedDbRows[0]?.total ?? 0);
  const apiMetaExists = apiMetaExistsRaw > 0;
  const apiMetaTtl = apiMetaExists ? normalizeTtl(apiMetaTtlRaw) : null;

  const connectedClientsStr = parseRedisInfoField(clientsInfo, 'connected_clients');

  return {
    checkedAt: new Date().toISOString(),
    entries: [
      {
        key: 'trackedPhrases',
        redisKey: TRACKED_PHRASES_CACHE,
        exists: phrasesMeta.exists,
        ttlSeconds: phrasesMeta.ttlSeconds,
        cachedCount: phrasesMeta.cachedCount,
        dbCount: phrasesDbCount,
        inSync: !phrasesMeta.exists || phrasesMeta.cachedCount === phrasesDbCount,
      },
      {
        key: 'advancedMatches',
        redisKey: CHECKER_ADVANCED_MATCHES_CACHE,
        exists: advancedMeta.exists,
        ttlSeconds: advancedMeta.ttlSeconds,
        cachedCount: advancedMeta.cachedCount,
        dbCount: advancedDbCount,
        inSync: !advancedMeta.exists || advancedMeta.cachedCount === advancedDbCount,
      },
      {
        key: 'apiMeta',
        redisKey: 'apiMeta',
        exists: apiMetaExists,
        ttlSeconds: apiMetaTtl,
        cachedCount: null,
        dbCount: null,
        inSync: true,
      },
    ],
    rescrapeSchedulesCount: rescrapeSchedules ? rescrapeSchedules.length : null,
    redis: {
      usedMemoryHuman: parseRedisInfoField(memoryInfo, 'used_memory_human'),
      connectedClients:
        connectedClientsStr !== null && Number.isFinite(Number(connectedClientsStr))
          ? Number(connectedClientsStr)
          : null,
    },
  };
}

export async function invalidateAdminCache(
  key: AdminCacheKey,
): Promise<{ ok: true; key: AdminCacheKey; redisKey: string }> {
  const redisKey = CACHE_REDIS_KEYS[key];
  await cache.invalidate(redisKey);
  return { ok: true, key, redisKey };
}
