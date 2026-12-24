import { afterEach, describe, expect, jest, test } from 'bun:test';

import { CHECKER_ADVANCED_MATCHES_CACHE } from '##/domain/tracking/advanced-matches';
import {
  findTrackedPhraseById,
  removeTrackedPhrase,
  TRACKED_PHRASES_CACHE,
} from '##/domain/tracking/tracked-phrases';
import { findPostByTrackedTopic } from '##/domain/tracking/tracked-topics';
import { cache } from '##/platform/cache/cache';
import { db } from '##/platform/db/client';

import { hardResetUser } from './hard-reset';
import { updateUserByTelegramId, updateUserNotification } from './users';

afterEach(() => {
  jest.restoreAllMocks();
});

describe('hardResetUser', () => {
  test('invalidates only real cache keys plus deleted match IDs', async () => {
    const execute = jest
      .fn()
      .mockResolvedValueOnce({ rows: [{ id: 'm1' }, { id: 'm2' }] })
      .mockResolvedValue({ rows: [] });
    jest
      .spyOn(db, 'transaction')
      .mockImplementation(async (fn) => fn({ execute } as unknown as Parameters<typeof fn>[0]));
    const invalidate = jest.spyOn(cache, 'invalidate').mockResolvedValue();
    const invalidateByPrefix = jest.spyOn(cache, 'invalidateByPrefix').mockResolvedValue();

    await hardResetUser('701');

    expect(execute).toHaveBeenCalledTimes(13);
    const keys = invalidate.mock.calls.map(([key]) => key);
    expect(keys).not.toContain('trackedTopics');
    expect(keys).not.toContain('ignoredTopics');
    expect(keys).not.toContain('ignoredUsers');
    expect(keys).not.toContain('advancedMatches');
    expect(keys).toEqual(
      expect.arrayContaining([
        CHECKER_ADVANCED_MATCHES_CACHE,
        TRACKED_PHRASES_CACHE,
        'meritCount:701',
        '701:minTrackedBoardAuthorPostCount',
        '701:postLength',
        'advancedMatches:701',
        `${TRACKED_PHRASES_CACHE}:701`,
        'trackedTopics:701',
        'ignoredTopics:701',
        'ignoredUsers:701',
        'advancedMatches:id:m1',
        'advancedMatches:id:m2',
      ]),
    );
    expect(invalidateByPrefix).toHaveBeenCalledWith('trackedTopics:701:*');
  });
});

describe('single-roundtrip mutations and cache guards', () => {
  test('updateUserByTelegramId and updateUserNotification skip SELECT and throw when missing', async () => {
    const selectSpy = jest.spyOn(db, 'select');
    const returning = jest.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    const where = jest.fn().mockReturnValue({ returning });
    const set = jest.fn().mockReturnValue({ where });
    jest.spyOn(db, 'update').mockReturnValue({ set } as unknown as ReturnType<typeof db.update>);

    await expect(updateUserByTelegramId('701', { blocked: false })).rejects.toThrow(
      'User 701 not found while updating',
    );
    await expect(updateUserNotification('701', 'mentions', true)).rejects.toThrow(
      'User 701 not found while updating',
    );
    expect(selectSpy).not.toHaveBeenCalled();
  });

  test('removeTrackedPhrase skips SELECT, throws when missing, and invalidates deleted row keys', async () => {
    const selectSpy = jest.spyOn(db, 'select');
    const invalidate = jest.spyOn(cache, 'invalidate').mockResolvedValue();
    const returning = jest
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: 'p1', telegram_id: '701', phrase: 'btc' }]);
    const where = jest.fn().mockReturnValue({ returning });
    jest.spyOn(db, 'delete').mockReturnValue({ where } as unknown as ReturnType<typeof db.delete>);

    await expect(removeTrackedPhrase('missing', '701')).rejects.toThrow(
      'Tracked phrase does not exist.',
    );
    expect(invalidate).not.toHaveBeenCalled();

    const deleted = await removeTrackedPhrase('p1', '701');
    expect(deleted.id).toBe('p1');
    expect(selectSpy).not.toHaveBeenCalled();
    expect(invalidate).toHaveBeenCalledWith(`${TRACKED_PHRASES_CACHE}:701`);
    expect(invalidate).toHaveBeenCalledWith(`${TRACKED_PHRASES_CACHE}:p1`);
    expect(invalidate).toHaveBeenCalledWith(TRACKED_PHRASES_CACHE);
  });

  test('findTrackedPhraseById and findPostByTrackedTopic do not cache undefined', async () => {
    jest.spyOn(cache, 'recover').mockResolvedValue(null);
    const saveSpy = jest.spyOn(cache, 'save').mockResolvedValue('OK');
    jest.spyOn(db.query.trackedTopics, 'findFirst').mockResolvedValue(undefined);
    const limit = jest.fn().mockResolvedValue([]);
    const where = jest.fn().mockReturnValue(Object.assign(Promise.resolve([]), { limit }));
    const from = jest.fn().mockReturnValue({ where });
    jest.spyOn(db, 'select').mockReturnValue({ from } as unknown as ReturnType<typeof db.select>);

    expect(await findTrackedPhraseById('missing')).toBeUndefined();
    expect(await findPostByTrackedTopic(999)).toBeUndefined();
    expect(saveSpy).not.toHaveBeenCalled();
  });
});
