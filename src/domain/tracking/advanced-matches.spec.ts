import { afterEach, describe, expect, jest, test } from 'bun:test';

import { cache } from '##/platform/cache/cache';
import { db } from '##/platform/db/client';

import {
  CHECKER_ADVANCED_MATCHES_CACHE,
  createAdvancedMatch,
  findAdvancedMatchById,
  removeAdvancedMatch,
  updateAdvancedMatch,
} from './advanced-matches';

function makeFullMatch(id = 'am-1', telegramId = '42') {
  return {
    id,
    telegram_id: telegramId,
    name: 'Test Match',
    title_regex: 'btc',
    content_regex: null,
    only_topics: false,
    created_at: new Date(),
    updated_at: new Date(),
    user: null,
    authors: [{ id: 'a1', advanced_match_id: id, author: 'satoshi' }],
    boards: [{ id: 'b1', advanced_match_id: id, board_id: 1, board: null }],
    topics: [{ id: 't1', advanced_match_id: id, topic_id: 10, topic: null }],
  };
}

describe('advanced-matches domain', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('createAdvancedMatch inserts parent and child rows inside a transaction and invalidates caches', async () => {
    const insertedTables: unknown[] = [];
    const insertedValues: unknown[] = [];

    const tx = {
      insert: jest.fn().mockImplementation((table) => ({
        values: (vals: unknown) => {
          insertedTables.push(table);
          insertedValues.push(vals);
          return {
            returning: jest.fn().mockResolvedValue([{ id: 'am-1' }]),
          };
        },
      })),
    };

    jest
      .spyOn(db, 'transaction')
      .mockImplementation(async (fn) => fn(tx as unknown as Parameters<typeof fn>[0]));
    const invalidateSpy = jest.spyOn(cache, 'invalidate').mockResolvedValue();
    jest.spyOn(db.query.advancedMatches, 'findFirst').mockResolvedValue(makeFullMatch() as never);

    const created = await createAdvancedMatch({
      telegram_id: '42',
      name: 'Test Match',
      title_regex: 'btc',
      authors: ['satoshi'],
      board_ids: [1],
      topic_ids: [10],
    });

    expect(created.id).toBe('am-1');
    expect(insertedTables).toHaveLength(4);
    expect(insertedValues[1]).toEqual([{ advanced_match_id: 'am-1', author: 'satoshi' }]);
    expect(insertedValues[2]).toEqual([{ advanced_match_id: 'am-1', board_id: 1 }]);
    expect(insertedValues[3]).toEqual([{ advanced_match_id: 'am-1', topic_id: 10 }]);
    expect(invalidateSpy).toHaveBeenCalledWith(CHECKER_ADVANCED_MATCHES_CACHE);
    expect(invalidateSpy).toHaveBeenCalledWith('advancedMatches:42');
  });

  test('createAdvancedMatch rejects missing name, missing filters, or invalid regex', async () => {
    await expect(
      createAdvancedMatch({ telegram_id: '42', name: '  ', title_regex: 'x' }),
    ).rejects.toThrow('Advanced match must have a name');
    await expect(createAdvancedMatch({ telegram_id: '42', name: 'Empty' })).rejects.toThrow(
      'Advanced match must have at least one filter',
    );
    await expect(
      createAdvancedMatch({ telegram_id: '42', name: 'Bad', title_regex: '[unclosed' }),
    ).rejects.toThrow();
  });

  test('updateAdvancedMatch replaces only defined child sets inside a transaction', async () => {
    const deletedCount = { count: 0 };
    const insertedCount = { count: 0 };

    const tx = {
      update: jest.fn().mockReturnValue({
        set: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({
            returning: jest.fn().mockResolvedValue([{ id: 'am-1' }]),
          }),
        }),
      }),
      delete: jest.fn().mockImplementation(() => ({
        where: jest.fn().mockImplementation(async () => {
          deletedCount.count += 1;
        }),
      })),
      insert: jest.fn().mockImplementation(() => ({
        values: jest.fn().mockImplementation(async () => {
          insertedCount.count += 1;
        }),
      })),
    };

    jest
      .spyOn(db, 'transaction')
      .mockImplementation(async (fn) => fn(tx as unknown as Parameters<typeof fn>[0]));
    const invalidateSpy = jest.spyOn(cache, 'invalidate').mockResolvedValue();
    jest.spyOn(db.query.advancedMatches, 'findFirst').mockResolvedValue(makeFullMatch() as never);

    // authors replaced with non-empty array; board_ids cleared with []; topic_ids omitted
    await updateAdvancedMatch('am-1', '42', {
      authors: ['hal'],
      board_ids: [],
    });

    expect(tx.update).toHaveBeenCalledTimes(1);
    expect(deletedCount.count).toBe(2);
    expect(insertedCount.count).toBe(1);
    expect(invalidateSpy).toHaveBeenCalledWith(CHECKER_ADVANCED_MATCHES_CACHE);
    expect(invalidateSpy).toHaveBeenCalledWith('advancedMatches:id:am-1');
    expect(invalidateSpy).toHaveBeenCalledWith('advancedMatches:42');
  });

  test('findAdvancedMatchById does not cache undefined', async () => {
    jest.spyOn(cache, 'recover').mockResolvedValue(null);
    const saveSpy = jest.spyOn(cache, 'save').mockResolvedValue('OK');
    jest.spyOn(db.query.advancedMatches, 'findFirst').mockResolvedValue(undefined);

    expect(await findAdvancedMatchById('missing')).toBeUndefined();
    expect(saveSpy).not.toHaveBeenCalled();
  });

  test('updateAdvancedMatch throws without touching children or cache when missing', async () => {
    const deleteMock = jest.fn();
    const insertMock = jest.fn();
    const tx = {
      update: jest.fn().mockReturnValue({
        set: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({
            returning: jest.fn().mockResolvedValue([]),
          }),
        }),
      }),
      delete: deleteMock,
      insert: insertMock,
    };

    jest
      .spyOn(db, 'transaction')
      .mockImplementation(async (fn) => fn(tx as unknown as Parameters<typeof fn>[0]));
    const invalidateSpy = jest.spyOn(cache, 'invalidate').mockResolvedValue();

    await expect(updateAdvancedMatch('missing', '42', { authors: ['hal'] })).rejects.toThrow(
      'Advanced match does not exist.',
    );
    expect(deleteMock).not.toHaveBeenCalled();
    expect(insertMock).not.toHaveBeenCalled();
    expect(invalidateSpy).not.toHaveBeenCalled();
  });

  test('removeAdvancedMatch deletes and invalidates all 3 cache keys', async () => {
    jest.spyOn(db.query.advancedMatches, 'findFirst').mockResolvedValue(makeFullMatch() as never);
    const whereMock = jest.fn().mockResolvedValue(undefined);
    jest
      .spyOn(db, 'delete')
      .mockReturnValue({ where: whereMock } as unknown as ReturnType<typeof db.delete>);
    const invalidateSpy = jest.spyOn(cache, 'invalidate').mockResolvedValue();

    const removed = await removeAdvancedMatch('am-1', '42');
    expect(removed.id).toBe('am-1');
    expect(whereMock).toHaveBeenCalledTimes(1);
    expect(invalidateSpy).toHaveBeenCalledWith(CHECKER_ADVANCED_MATCHES_CACHE);
    expect(invalidateSpy).toHaveBeenCalledWith('advancedMatches:id:am-1');
    expect(invalidateSpy).toHaveBeenCalledWith('advancedMatches:42');
  });
});
