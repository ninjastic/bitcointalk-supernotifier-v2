import 'reflect-metadata';

import { getManager } from 'typeorm';

import type Board from '../infra/typeorm/entities/Board';

import { invalidateBoardsCache } from './boardsCache';
import GetBoardChildrensFromIdService from './GetBoardChildrensFromIdService';
import GetBoardNameFromIdService from './GetBoardNameFromIdService';
import GetBoardsListService from './GetBoardsListService';

jest.mock('typeorm', () => ({
  getManager: jest.fn(),
}));

const mockedGetManager = getManager as jest.MockedFunction<typeof getManager>;

const SAMPLE_BOARDS = [
  { board_id: 1, name: 'Bitcoin', parent_id: null },
  { board_id: 2, name: 'Development & Technical Discussion', parent_id: 1 },
  { board_id: 3, name: 'Bitcoin Technical Support', parent_id: 2 },
  { board_id: 4, name: 'Economy', parent_id: null },
] as unknown as Board[];

describe('boardsCache and board services', () => {
  let queryMock: jest.Mock;
  const originalTtlEnv = process.env.BOARDS_CACHE_TTL_MS;

  beforeEach(() => {
    invalidateBoardsCache();
    delete process.env.BOARDS_CACHE_TTL_MS;

    queryMock = jest.fn().mockResolvedValue(SAMPLE_BOARDS);
    mockedGetManager.mockReturnValue({ query: queryMock } as unknown as ReturnType<
      typeof getManager
    >);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    if (originalTtlEnv === undefined) {
      delete process.env.BOARDS_CACHE_TTL_MS;
    } else {
      process.env.BOARDS_CACHE_TTL_MS = originalTtlEnv;
    }
  });

  test('GetBoardsListService.execute(true) caches raw boards and returns a shallow copy', async () => {
    const service = new GetBoardsListService();

    const first = await service.execute(true);
    expect(first).toEqual(SAMPLE_BOARDS);
    expect(queryMock).toHaveBeenCalledTimes(1);

    first.push({ board_id: 999, name: 'Mutated', parent_id: null } as unknown as Board);

    const second = await service.execute(true);
    expect(second).toHaveLength(SAMPLE_BOARDS.length);
    expect(queryMock).toHaveBeenCalledTimes(1);
  });

  test('GetBoardsListService.execute(false) reuses cache and builds expected nested tree', async () => {
    const service = new GetBoardsListService();

    await service.execute(true);
    const organized = await service.execute();
    const organizedExplicit = await service.execute(false);

    expect(queryMock).toHaveBeenCalledTimes(1);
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

  test('GetBoardChildrensFromIdService shares cache, handles string IDs, missing IDs, and cycles', async () => {
    const listService = new GetBoardsListService();
    const childrensService = new GetBoardChildrensFromIdService();

    await listService.execute(true);

    const subtree = await childrensService.execute(1);
    expect(subtree.map((board) => board.board_id)).toEqual([1, 2, 3]);
    expect(queryMock).toHaveBeenCalledTimes(1);

    const fromStringId = await childrensService.execute('1' as unknown as number);
    expect(fromStringId.map((board) => board.board_id)).toEqual([1, 2, 3]);

    expect(await childrensService.execute(9999)).toEqual([]);
    expect(await childrensService.execute(Number.NaN)).toEqual([]);
    expect(queryMock).toHaveBeenCalledTimes(1);

    invalidateBoardsCache();
    queryMock.mockResolvedValueOnce([
      { board_id: 10, name: 'Node A', parent_id: 11 },
      { board_id: 11, name: 'Node B', parent_id: 10 },
    ]);

    const cyclic = await childrensService.execute(10);
    expect(cyclic.map((board) => board.board_id)).toEqual([10, 11]);
    expect(queryMock).toHaveBeenCalledTimes(2);
  });

  test('GetBoardNameFromIdService shares cache and returns null for missing IDs', async () => {
    const listService = new GetBoardsListService();
    const nameService = new GetBoardNameFromIdService();

    await listService.execute(true);

    expect(await nameService.execute(2)).toBe('Development & Technical Discussion');
    expect(await nameService.execute('3' as unknown as number)).toBe('Bitcoin Technical Support');
    expect(await nameService.execute(9999)).toBeNull();
    expect(await nameService.execute(Number.NaN)).toBeNull();
    expect(queryMock).toHaveBeenCalledTimes(1);
  });

  test('deduplicates concurrent cold-cache loads into a single DB query', async () => {
    let resolveQuery!: (boards: Board[]) => void;
    queryMock.mockImplementationOnce(
      () =>
        new Promise<Board[]>((resolve) => {
          resolveQuery = resolve;
        }),
    );

    const listService = new GetBoardsListService();
    const childrensService = new GetBoardChildrensFromIdService();
    const nameService = new GetBoardNameFromIdService();

    const p1 = listService.execute(true);
    const p2 = listService.execute(false);
    const p3 = childrensService.execute(1);
    const p4 = nameService.execute(3);

    expect(queryMock).toHaveBeenCalledTimes(1);

    resolveQuery(SAMPLE_BOARDS);

    const [raw, organized, subtree, name] = await Promise.all([p1, p2, p3, p4]);
    expect(raw).toHaveLength(4);
    expect(organized).toHaveLength(2);
    expect(subtree.map((b) => b.board_id)).toEqual([1, 2, 3]);
    expect(name).toBe('Bitcoin Technical Support');
    expect(queryMock).toHaveBeenCalledTimes(1);
  });

  test('refreshes after TTL expires and recovers cleanly if a query fails', async () => {
    process.env.BOARDS_CACHE_TTL_MS = '5000';
    let now = 1_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);

    const service = new GetBoardsListService();

    await service.execute(true);
    expect(queryMock).toHaveBeenCalledTimes(1);

    now += 4999;
    await service.execute(true);
    expect(queryMock).toHaveBeenCalledTimes(1);

    now += 2;
    queryMock.mockRejectedValueOnce(new Error('DB temporarily unavailable'));
    await expect(service.execute(true)).rejects.toThrow('DB temporarily unavailable');
    expect(queryMock).toHaveBeenCalledTimes(2);

    queryMock.mockResolvedValueOnce([
      ...SAMPLE_BOARDS,
      { board_id: 5, name: 'Marketplace', parent_id: null },
    ]);
    const refreshed = await service.execute(true);
    expect(refreshed).toHaveLength(5);
    expect(queryMock).toHaveBeenCalledTimes(3);
  });

  test('invalidateBoardsCache forces a fresh DB query on the next call', async () => {
    const service = new GetBoardsListService();

    await service.execute(true);
    expect(queryMock).toHaveBeenCalledTimes(1);

    invalidateBoardsCache();

    await service.execute(true);
    expect(queryMock).toHaveBeenCalledTimes(2);
  });
});
