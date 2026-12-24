import { cache, getRedisClient } from '##/platform/cache/cache';
type AdminCacheKey = 'apiMeta';
interface CacheEntryStatus {
  key: AdminCacheKey;
  redisKey: string;
  exists: boolean;
  ttlSeconds: number | null;
}

export interface AdminCacheStatus {
  checkedAt: string;
  entries: CacheEntryStatus[];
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

export async function getAdminCacheStatus(): Promise<AdminCacheStatus> {
  const redis = getRedisClient();

  const [apiMetaExistsRaw, apiMetaTtlRaw, memoryInfo, clientsInfo] = await Promise.all([
    redis.exists('apiMeta').catch(() => 0),
    redis.ttl('apiMeta').catch(() => -2),
    redis.info('memory').catch(() => ''),
    redis.info('clients').catch(() => ''),
  ]);

  const apiMetaExists = apiMetaExistsRaw > 0;
  const apiMetaTtl = apiMetaExists ? normalizeTtl(apiMetaTtlRaw) : null;

  const connectedClientsStr = parseRedisInfoField(clientsInfo, 'connected_clients');

  return {
    checkedAt: new Date().toISOString(),
    entries: [
      {
        key: 'apiMeta',
        redisKey: 'apiMeta',
        exists: apiMetaExists,
        ttlSeconds: apiMetaTtl,
      },
    ],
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
  const redisKey = key;
  await cache.invalidate(redisKey);
  return { ok: true, key, redisKey };
}
