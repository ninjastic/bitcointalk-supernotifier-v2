import fs from 'node:fs';

import { getCensorJSON, invalidateCensorJSONCache } from './censorCache';

describe('getCensorJSON cache', () => {
  let now: number;
  let statSpy: jest.SpyInstance;
  let readSpy: jest.SpyInstance;

  const mockFile = (mtimeMs: number, content: unknown) => {
    statSpy.mockReturnValue({ mtimeMs } as fs.Stats);
    readSpy.mockReturnValue(JSON.stringify(content));
  };

  beforeEach(() => {
    invalidateCensorJSONCache();
    delete process.env.CENSOR_CACHE_TTL_MS;
    now = 1_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    statSpy = jest.spyOn(fs, 'statSync');
    readSpy = jest.spyOn(fs, 'readFileSync');
  });

  afterEach(() => {
    jest.restoreAllMocks();
    delete process.env.CENSOR_CACHE_TTL_MS;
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

    expect(getCensorJSON()).toEqual({});
    expect(getCensorJSON()).toEqual({});
    expect(statSpy).toHaveBeenCalledTimes(1);
  });

  test('invalid JSON returns {}', () => {
    statSpy.mockReturnValue({ mtimeMs: 1 } as fs.Stats);
    readSpy.mockReturnValue('{not json');

    expect(getCensorJSON()).toEqual({});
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
});
