import type { Ok, Redis as RedisClient } from 'ioredis';

import Redis from 'ioredis';

export interface RedisConfig {
  host: string;
  port: number;
  password: string | undefined;
}

export function getRedisConfig(): RedisConfig {
  return {
    host: process.env.REDIS_HOST || 'localhost',
    port: Number(process.env.REDIS_PORT) || 6379,
    password: process.env.REDIS_PASSWORD,
  };
}

export const redisConfig: RedisConfig = getRedisConfig();

export interface SaveManyData {
  key: string;
  value: unknown;
  arg?: string;
  time?: number;
}

const SCAN_COUNT = 200;
const PIPELINE_CHUNK_SIZE = 500;

export class RedisCache {
  private client: RedisClient;

  constructor(client?: RedisClient) {
    this.client = client ?? new Redis({ ...getRedisConfig(), connectionName: 'RedisProvider' });
  }

  public async save(
    key: string,
    value: unknown,
    arg?: string,
    time?: number,
    condition?: string,
  ): Promise<Ok | null> {
    if (arg && condition) {
      return this.client.set(key, JSON.stringify(value), arg, time, condition);
    }

    if (arg) {
      return this.client.set(key, JSON.stringify(value), arg, time);
    }

    return this.client.set(key, JSON.stringify(value));
  }

  public async saveMany(values: SaveManyData[]): Promise<void> {
    const pipeline = this.client.pipeline();

    values.forEach((value) => {
      pipeline.set(value.key, JSON.stringify(value.value), value.arg, value.time);
    });

    await pipeline.exec();
  }

  public async recover<T>(key: string): Promise<T | null> {
    const data = await this.client.get(key);

    if (!data) {
      return null;
    }

    return JSON.parse(data) as T;
  }

  public async recoverMany<T>(keys: string[]): Promise<(T | null)[]> {
    const pipeline = this.client.pipeline();

    keys.forEach((key) => {
      pipeline.get(key);
    });

    const values: (T | null)[] = [];

    await pipeline.exec((_err, result) => {
      result.forEach((res) => {
        if (res[0] || res[1] === null || res[1] === undefined) {
          values.push(null);
        } else {
          values.push(JSON.parse(res[1]) as T);
        }
      });
    });

    return values;
  }

  private async scanKeys(pattern: string): Promise<string[]> {
    const keys = new Set<string>();
    let cursor = '0';

    do {
      const [nextCursor, batch] = await this.client.scan(
        cursor,
        'MATCH',
        pattern,
        'COUNT',
        SCAN_COUNT,
      );
      cursor = nextCursor;

      for (const key of batch) {
        keys.add(key);
      }
    } while (cursor !== '0');

    return Array.from(keys);
  }

  public async recoverByPrefix<T>(prefix: string): Promise<T[]> {
    const keys = await this.scanKeys(prefix);

    if (keys.length === 0) {
      return [];
    }

    const values: T[] = [];

    for (let i = 0; i < keys.length; i += PIPELINE_CHUNK_SIZE) {
      const pipeline = this.client.pipeline();

      keys.slice(i, i + PIPELINE_CHUNK_SIZE).forEach((key) => {
        pipeline.get(key);
      });

      const result = await pipeline.exec();

      result.forEach((res) => {
        if (res[0] || res[1] === null || res[1] === undefined) {
          return;
        }
        const parsed = JSON.parse(res[1]) as T;
        if (parsed !== null) {
          values.push(parsed);
        }
      });
    }

    return values;
  }

  public async invalidate(key: string): Promise<void> {
    await this.client.del(key);
  }

  public async invalidateByPrefix(prefix: string): Promise<void> {
    const keys = await this.scanKeys(prefix);

    if (keys.length === 0) {
      return;
    }

    for (let i = 0; i < keys.length; i += PIPELINE_CHUNK_SIZE) {
      const pipeline = this.client.pipeline();

      keys.slice(i, i + PIPELINE_CHUNK_SIZE).forEach((key) => {
        pipeline.del(key);
      });

      await pipeline.exec();
    }
  }

  public async close(): Promise<void> {
    await this.client.quit();
  }
}

let defaultCache: RedisCache | undefined;
let rawRedisClient: RedisClient | undefined;

function getDefaultCache(): RedisCache {
  if (!defaultCache) {
    defaultCache = new RedisCache();
  }
  return defaultCache;
}

export function getRedisClient(): RedisClient {
  if (!rawRedisClient) {
    rawRedisClient = new Redis(getRedisConfig());
  }
  return rawRedisClient;
}

export const cache = {
  save: (key: string, value: unknown, arg?: string, time?: number, condition?: string) =>
    getDefaultCache().save(key, value, arg, time, condition),
  saveMany: (values: SaveManyData[]) => getDefaultCache().saveMany(values),
  recover: <T>(key: string) => getDefaultCache().recover<T>(key),
  recoverMany: <T>(keys: string[]) => getDefaultCache().recoverMany<T>(keys),
  recoverByPrefix: <T>(prefix: string) => getDefaultCache().recoverByPrefix<T>(prefix),
  invalidate: (key: string) => getDefaultCache().invalidate(key),
  invalidateByPrefix: (prefix: string) => getDefaultCache().invalidateByPrefix(prefix),
};

export async function closeCache(): Promise<void> {
  const tasks: Promise<unknown>[] = [];
  if (defaultCache) {
    const instance = defaultCache;
    defaultCache = undefined;
    tasks.push(instance.close());
  }
  if (rawRedisClient) {
    const client = rawRedisClient;
    rawRedisClient = undefined;
    tasks.push(client.quit());
  }
  await Promise.all(tasks);
}
