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

function getCensorFilePath(): string {
  if (process.env.CENSOR_FILE_PATH) {
    return path.resolve(process.env.CENSOR_FILE_PATH);
  }
  return path.resolve(process.cwd(), 'censor.json');
}

let cacheEntry: CensorCacheEntry | null = null;

function getCensorCacheTtlMs(): number {
  const configured = Number(process.env.CENSOR_CACHE_TTL_MS);

  if (Number.isFinite(configured) && configured > 0) {
    return configured;
  }

  return DEFAULT_CENSOR_CACHE_TTL_MS;
}

export function getCensorJSON(): CensorJsonType {
  const now = Date.now();

  if (cacheEntry && now < cacheEntry.expiresAt) {
    return cacheEntry.data;
  }

  const ttlMs = getCensorCacheTtlMs();

  try {
    const censorFilePath = getCensorFilePath();
    const { mtimeMs } = fs.statSync(censorFilePath);

    if (cacheEntry && cacheEntry.mtimeMs === mtimeMs) {
      cacheEntry.expiresAt = now + ttlMs;
      return cacheEntry.data;
    }

    const fileContent = fs.readFileSync(censorFilePath, 'utf-8');
    const data = JSON.parse(fileContent) as CensorJsonType;

    cacheEntry = { data, mtimeMs, expiresAt: now + ttlMs };

    return data;
  } catch (error) {
    cacheEntry = { data: {} as CensorJsonType, mtimeMs: null, expiresAt: now + ttlMs };

    return cacheEntry.data;
  }
}

export function invalidateCensorJSONCache(): void {
  cacheEntry = null;
}
