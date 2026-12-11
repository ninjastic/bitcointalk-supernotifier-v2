import fs from 'node:fs';
import path from 'node:path';

export interface CensorJsonType {
  postAddresses: string[];
  postIds: number[];
  topicIds: number[];
}

interface CensorCacheEntry {
  data: CensorJsonType;
  mtimeMs: number | null;
  expiresAt: number;
}

const DEFAULT_CENSOR_CACHE_TTL_MS = 60_000;
const CENSOR_FILE_PATH = path.resolve(__dirname, '..', '..', '..', 'censor.json');

let cache: CensorCacheEntry | null = null;

function getCensorCacheTtlMs(): number {
  const configured = Number(process.env.CENSOR_CACHE_TTL_MS);

  if (Number.isFinite(configured) && configured > 0) {
    return configured;
  }

  return DEFAULT_CENSOR_CACHE_TTL_MS;
}

export function getCensorJSON(): CensorJsonType {
  const now = Date.now();

  if (cache && now < cache.expiresAt) {
    return cache.data;
  }

  const ttlMs = getCensorCacheTtlMs();

  try {
    const { mtimeMs } = fs.statSync(CENSOR_FILE_PATH);

    if (cache && cache.mtimeMs === mtimeMs) {
      cache.expiresAt = now + ttlMs;
      return cache.data;
    }

    const fileContent = fs.readFileSync(CENSOR_FILE_PATH, 'utf-8');
    const data = JSON.parse(fileContent) as CensorJsonType;

    cache = { data, mtimeMs, expiresAt: now + ttlMs };

    return data;
  } catch (error) {
    cache = { data: {} as CensorJsonType, mtimeMs: null, expiresAt: now + ttlMs };

    return cache.data;
  }
}

export function invalidateCensorJSONCache(): void {
  cache = null;
}
