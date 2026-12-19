import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';

import type { CensorJsonType } from './censor-cache';
import { getCensorJSON, invalidateCensorJSONCache } from './censor-cache';

describe('getCensorJSON cache', () => {
  let now: number;
  let statSpy: ReturnType<typeof jest.spyOn>;
  let readSpy: ReturnType<typeof jest.spyOn>;

  const mockFile = (mtimeMs: number, content: unknown) => {
    statSpy.mockReturnValue({ mtimeMs } as fs.Stats);
    readSpy.mockReturnValue(JSON.stringify(content));
  };

  beforeEach(() => {
    invalidateCensorJSONCache();
    delete process.env.CENSOR_CACHE_TTL_MS;
    delete process.env.CENSOR_FILE_PATH;
    now = 1_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    statSpy = jest.spyOn(fs, 'statSync');
    readSpy = jest.spyOn(fs, 'readFileSync');
  });

  afterEach(() => {
    jest.restoreAllMocks();
    delete process.env.CENSOR_CACHE_TTL_MS;
    delete process.env.CENSOR_FILE_PATH;
  });

  test('does not touch the filesystem again within the TTL', () => {
    mockFile(1, { postIds: [1], topicIds: [], postAddresses: [] });

    expect(getCensorJSON().postIds).toEqual([1]);
    now += 59_999;
    expect(getCensorJSON().postIds).toEqual([1]);

    expect(statSpy).toHaveBeenCalledTimes(1);
    expect(readSpy).toHaveBeenCalledTimes(1);
  });

  test('after TTL with unchanged mtime only stats the file', () => {
    mockFile(1, { postIds: [1], topicIds: [], postAddresses: [] });

    getCensorJSON();
    now += 60_001;
    expect(getCensorJSON().postIds).toEqual([1]);

    expect(statSpy).toHaveBeenCalledTimes(2);
    expect(readSpy).toHaveBeenCalledTimes(1);
  });

  test('re-reads the file when mtime changes after TTL', () => {
    mockFile(1, { postIds: [1], topicIds: [], postAddresses: [] });
    getCensorJSON();

    now += 60_001;
    mockFile(2, { postIds: [2], topicIds: [], postAddresses: [] });

    expect(getCensorJSON().postIds).toEqual([2]);
    expect(readSpy).toHaveBeenCalledTimes(2);
  });

  test('missing file returns {} and the fallback is cached for the TTL', () => {
    statSpy.mockImplementation(() => {
      throw new Error('ENOENT');
    });

    expect(getCensorJSON()).toEqual({} as CensorJsonType);
    expect(getCensorJSON()).toEqual({} as CensorJsonType);
    expect(statSpy).toHaveBeenCalledTimes(1);
  });

  test('invalid JSON returns {}', () => {
    statSpy.mockReturnValue({ mtimeMs: 1 } as fs.Stats);
    readSpy.mockReturnValue('{not json');

    expect(getCensorJSON()).toEqual({} as CensorJsonType);
  });

  test('invalidateCensorJSONCache forces a reload', () => {
    mockFile(1, { postIds: [1], topicIds: [], postAddresses: [] });
    getCensorJSON();

    invalidateCensorJSONCache();
    mockFile(1, { postIds: [3], topicIds: [], postAddresses: [] });

    expect(getCensorJSON().postIds).toEqual([3]);
    expect(readSpy).toHaveBeenCalledTimes(2);
  });

  test('honors CENSOR_CACHE_TTL_MS', () => {
    process.env.CENSOR_CACHE_TTL_MS = '1000';
    mockFile(1, { postIds: [1], topicIds: [], postAddresses: [] });

    getCensorJSON();
    now += 1001;
    getCensorJSON();

    expect(statSpy).toHaveBeenCalledTimes(2);
  });

  test('defaults to process.cwd()/censor.json', () => {
    mockFile(1, { postIds: [1], topicIds: [], postAddresses: [] });

    getCensorJSON();

    const expectedPath = path.resolve(process.cwd(), 'censor.json');
    expect(statSpy).toHaveBeenCalledWith(expectedPath);
    expect(readSpy).toHaveBeenCalledWith(expectedPath, 'utf-8');
  });

  test('honors CENSOR_FILE_PATH override', () => {
    process.env.CENSOR_FILE_PATH = 'custom/censor-override.json';
    mockFile(1, { postIds: [2], topicIds: [], postAddresses: [] });

    getCensorJSON();

    const expectedPath = path.resolve('custom/censor-override.json');
    expect(statSpy).toHaveBeenCalledWith(expectedPath);
    expect(readSpy).toHaveBeenCalledWith(expectedPath, 'utf-8');
  });
});
