import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test';

import { db } from '##/platform/db/client';

import type { BoardSummary } from './boards';
import {
  getBoardNameById,
  getBoardsList,
  getBoardWithChildren,
  invalidateBoardsCache,
} from './boards';

const SAMPLE_BOARDS: BoardSummary[] = [
  { board_id: 1, name: 'Bitcoin', parent_id: null },
  { board_id: 2, name: 'Development & Technical Discussion', parent_id: 1 },
  { board_id: 3, name: 'Bitcoin Technical Support', parent_id: 2 },
  { board_id: 4, name: 'Economy', parent_id: null },
];

describe('boards cache and helpers', () => {
  let fromMock: ReturnType<typeof jest.fn>;
  let selectSpy: ReturnType<typeof jest.spyOn>;
  const originalTtlEnv = process.env.BOARDS_CACHE_TTL_MS;

  beforeEach(() => {
    invalidateBoardsCache();
    delete process.env.BOARDS_CACHE_TTL_MS;

    fromMock = jest.fn().mockResolvedValue(SAMPLE_BOARDS);
    selectSpy = jest
      .spyOn(db, 'select')
      .mockReturnValue({ from: fromMock } as unknown as ReturnType<typeof db.select>);
  });

  afterEach(() => {
    selectSpy.mockRestore();
    jest.restoreAllMocks();
    if (originalTtlEnv === undefined) {
      delete process.env.BOARDS_CACHE_TTL_MS;
    } else {
      process.env.BOARDS_CACHE_TTL_MS = originalTtlEnv;
    }
  });

  test('getBoardsList(true) caches raw boards and returns a shallow copy', async () => {
    const first = await getBoardsList(true);
    expect(first).toEqual(SAMPLE_BOARDS);
    expect(fromMock).toHaveBeenCalledTimes(1);

    first.push({ board_id: 999, name: 'Mutated', parent_id: null });

    const second = await getBoardsList(true);
    expect(second).toHaveLength(SAMPLE_BOARDS.length);
    expect(fromMock).toHaveBeenCalledTimes(1);
  });

  test('getBoardsList(false) reuses cache and builds expected nested tree', async () => {
    await getBoardsList(true);
    const organized = await getBoardsList();
    const organizedExplicit = await getBoardsList(false);

    expect(fromMock).toHaveBeenCalledTimes(1);
    expect(organized).toEqual(organizedExplicit);
    expect(organized).toEqual([
      {
        title: 'Bitcoin',
        value: 1,
        parent_id: null,
        children: [
          {
            title: 'Development & Technical Discussion',
            value: 2,
            parent: 1,
            children: [
              {
                title: 'Bitcoin Technical Support',
                value: 3,
                parent: 2,
                children: [],
              },
            ],
          },
        ],
      },
      {
        title: 'Economy',
        value: 4,
        parent_id: null,
        children: [],
      },
    ]);
  });

  test('getBoardWithChildren shares cache, handles string IDs, missing IDs, and cycles', async () => {
    await getBoardsList(true);

    const subtree = await getBoardWithChildren(1);
    expect(subtree.map((board) => board.board_id)).toEqual([1, 2, 3]);
    expect(fromMock).toHaveBeenCalledTimes(1);

    const fromStringId = await getBoardWithChildren('1' as unknown as number);
    expect(fromStringId.map((board) => board.board_id)).toEqual([1, 2, 3]);

    expect(await getBoardWithChildren(9999)).toEqual([]);
    expect(await getBoardWithChildren(Number.NaN)).toEqual([]);
    expect(fromMock).toHaveBeenCalledTimes(1);

    invalidateBoardsCache();
    fromMock.mockResolvedValueOnce([
      { board_id: 10, name: 'Node A', parent_id: 11 },
      { board_id: 11, name: 'Node B', parent_id: 10 },
    ]);

    const cyclic = await getBoardWithChildren(10);
    expect(cyclic.map((board) => board.board_id)).toEqual([10, 11]);
    expect(fromMock).toHaveBeenCalledTimes(2);
  });

  test('getBoardNameById shares cache and returns null for missing IDs', async () => {
    await getBoardsList(true);

    expect(await getBoardNameById(2)).toBe('Development & Technical Discussion');
    expect(await getBoardNameById('3' as unknown as number)).toBe('Bitcoin Technical Support');
    expect(await getBoardNameById(9999)).toBeNull();
    expect(await getBoardNameById(Number.NaN)).toBeNull();
    expect(fromMock).toHaveBeenCalledTimes(1);
  });

  test('deduplicates concurrent cold-cache loads into a single DB query', async () => {
    let resolveQuery!: (rows: BoardSummary[]) => void;
    fromMock.mockImplementationOnce(
      () =>
        new Promise<BoardSummary[]>((resolve) => {
          resolveQuery = resolve;
        }),
    );

    const p1 = getBoardsList(true);
    const p2 = getBoardsList(false);
    const p3 = getBoardWithChildren(1);
    const p4 = getBoardNameById(3);

    expect(fromMock).toHaveBeenCalledTimes(1);

    resolveQuery(SAMPLE_BOARDS);

    const [raw, organized, subtree, name] = await Promise.all([p1, p2, p3, p4]);
    expect(raw).toHaveLength(4);
    expect(organized).toHaveLength(2);
    expect(subtree.map((b) => b.board_id)).toEqual([1, 2, 3]);
    expect(name).toBe('Bitcoin Technical Support');
    expect(fromMock).toHaveBeenCalledTimes(1);
  });

  test('refreshes after TTL expires and recovers cleanly if a query fails', async () => {
    process.env.BOARDS_CACHE_TTL_MS = '5000';
    let now = 1_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);

    await getBoardsList(true);
    expect(fromMock).toHaveBeenCalledTimes(1);

    now += 4999;
    await getBoardsList(true);
    expect(fromMock).toHaveBeenCalledTimes(1);

    now += 2;
    fromMock.mockRejectedValueOnce(new Error('DB temporarily unavailable'));
    await expect(getBoardsList(true)).rejects.toThrow('DB temporarily unavailable');
    expect(fromMock).toHaveBeenCalledTimes(2);

    fromMock.mockResolvedValueOnce([
      ...SAMPLE_BOARDS,
      { board_id: 5, name: 'Marketplace', parent_id: null },
    ]);
    const refreshed = await getBoardsList(true);
    expect(refreshed).toHaveLength(5);
    expect(fromMock).toHaveBeenCalledTimes(3);
  });

  test('invalidateBoardsCache forces a fresh DB query on the next call', async () => {
    await getBoardsList(true);
    expect(fromMock).toHaveBeenCalledTimes(1);

    invalidateBoardsCache();

    await getBoardsList(true);
    expect(fromMock).toHaveBeenCalledTimes(2);
  });
});
