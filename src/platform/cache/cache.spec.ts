import type { Redis as RedisClient } from 'ioredis';

import { beforeEach, describe, expect, jest, test } from 'bun:test';

import { RedisCache } from './cache';

const mockClient = {
  scan: jest.fn(),
  keys: jest.fn(),
  pipeline: jest.fn(),
};

function makePipeline(execResult: unknown[] = []) {
  return {
    set: jest.fn().mockReturnThis(),
    get: jest.fn().mockReturnThis(),
    del: jest.fn().mockReturnThis(),
    exec: jest.fn().mockResolvedValue(execResult),
  };
}

describe('RedisCache', () => {
  let provider: RedisCache;

  beforeEach(() => {
    jest.clearAllMocks();
    provider = new RedisCache(mockClient as unknown as RedisClient);
  });

  test('saveMany omits absent expiry arguments and preserves TTL units', async () => {
    const pipeline = makePipeline();
    mockClient.pipeline.mockReturnValue(pipeline);

    await provider.saveMany([
      { key: 'a', value: true },
      { key: 'b', value: 2, arg: 'EX', time: 60 },
      { key: 'c', value: 3, arg: 'PX', time: 500 },
    ]);

    expect(pipeline.set.mock.calls).toEqual([
      ['a', 'true'],
      ['b', '2', 'EX', 60],
      ['c', '3', 'PX', 500],
    ]);
    expect(pipeline.exec).toHaveBeenCalledTimes(1);
  });

  test('recoverMany preserves positions for missing and failed reads', async () => {
    mockClient.pipeline.mockReturnValue(
      makePipeline([
        [null, 'false'],
        [null, null],
        [new Error('boom'), null],
        [null, '42'],
      ]),
    );

    expect(await provider.recoverMany(['a', 'b', 'c', 'd'])).toEqual([false, null, null, 42]);
  });

  test('exposes the same client', () => {
    expect(provider.getClient()).toBe(mockClient as unknown as RedisClient);
  });
  test('invalidateByPrefix skips the pipeline when nothing matches', async () => {
    mockClient.scan.mockResolvedValueOnce(['0', []]);

    await provider.invalidateByPrefix('none:*');

    expect(mockClient.keys).not.toHaveBeenCalled();
    expect(mockClient.pipeline).not.toHaveBeenCalled();
  });

  test('invalidateByPrefix deletes keys in chunks of 500', async () => {
    const keys = Array.from({ length: 1100 }, (_, i) => `k${i}`);
    mockClient.scan.mockResolvedValueOnce(['0', keys]);

    const pipelines = [makePipeline(), makePipeline(), makePipeline()];
    pipelines.forEach((p) => mockClient.pipeline.mockReturnValueOnce(p));

    await provider.invalidateByPrefix('k*');

    expect(mockClient.pipeline).toHaveBeenCalledTimes(3);
    expect(pipelines.map((p) => p.del.mock.calls.length)).toEqual([500, 500, 100]);
    pipelines.forEach((p) => expect(p.exec).toHaveBeenCalledTimes(1));
  });
});
