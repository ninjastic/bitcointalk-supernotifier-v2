import type Board from '../infra/typeorm/entities/Board';

import { getManager } from 'typeorm';

export interface OrganizedBoardNode {
  title: string;
  value: number;
  parent_id?: number;
  parent?: number;
  children: OrganizedBoardNode[];
}

interface BoardsCacheSnapshot {
  raw: Board[];
  byId: Map<number, Board>;
  childrenByParentId: Map<number, Board[]>;
  organized: OrganizedBoardNode[];
  expiresAt: number;
}

const DEFAULT_BOARDS_CACHE_TTL_MS = 60 * 60 * 1000;

let cache: BoardsCacheSnapshot | null = null;
let inFlightLoad: Promise<BoardsCacheSnapshot> | null = null;
let cacheVersion = 0;

function getBoardsCacheTtlMs(): number {
  const configured = Number(process.env.BOARDS_CACHE_TTL_MS);

  if (Number.isFinite(configured) && configured > 0) {
    return configured;
  }

  return DEFAULT_BOARDS_CACHE_TTL_MS;
}

function findAndInsertIntoChildren(boardsArr: OrganizedBoardNode[], boardToInsert: Board): void {
  let parentIndex = boardsArr.findIndex((organized) => organized.value === boardToInsert.parent_id);

  if (parentIndex !== -1) {
    boardsArr[parentIndex].children.push({
      title: boardToInsert.name,
      value: boardToInsert.board_id,
      parent: boardToInsert.parent_id,
      children: [],
    });
    return;
  }

  parentIndex = boardsArr.findIndex((organized) => {
    if (!organized.children.length) {
      return false;
    }

    return organized.children.find((child) => child.parent_id === boardToInsert.board_id);
  });

  if (parentIndex !== -1) {
    boardsArr[parentIndex].children.push({
      title: boardToInsert.name,
      value: boardToInsert.board_id,
      parent: boardToInsert.parent_id,
      children: [],
    });
  }

  boardsArr.forEach((board) => {
    board.children.forEach((child) => {
      findAndInsertIntoChildren([child], boardToInsert);
    });
  });
}

function buildOrganizedBoards(boards: Board[]): OrganizedBoardNode[] {
  const organizedBoards: OrganizedBoardNode[] = [];

  boards.forEach((board) => {
    if (!board.parent_id) {
      organizedBoards.push({
        title: board.name,
        value: board.board_id,
        parent_id: board.parent_id,
        children: [],
      });
    }

    findAndInsertIntoChildren(organizedBoards, board);
  });

  return organizedBoards;
}

function buildSnapshot(boards: Board[]): BoardsCacheSnapshot {
  const byId = new Map<number, Board>();
  const childrenByParentId = new Map<number, Board[]>();

  boards.forEach((board) => {
    const boardId = Number(board.board_id);
    if (Number.isFinite(boardId)) {
      byId.set(boardId, board);
    }

    if (board.parent_id !== null && board.parent_id !== undefined) {
      const parentId = Number(board.parent_id);
      if (Number.isFinite(parentId)) {
        const siblings = childrenByParentId.get(parentId);
        if (siblings) {
          siblings.push(board);
        } else {
          childrenByParentId.set(parentId, [board]);
        }
      }
    }
  });

  return {
    raw: boards,
    byId,
    childrenByParentId,
    organized: buildOrganizedBoards(boards),
    expiresAt: Date.now() + getBoardsCacheTtlMs(),
  };
}

async function loadBoardsSnapshot(version: number): Promise<BoardsCacheSnapshot> {
  const boards = (await getManager().query(
    'select board_id, name, parent_id from boards;',
  )) as Board[];
  const snapshot = buildSnapshot(boards);

  if (version === cacheVersion) {
    cache = snapshot;
  }

  return snapshot;
}

async function getBoardsSnapshot(): Promise<BoardsCacheSnapshot> {
  if (cache && Date.now() < cache.expiresAt) {
    return cache;
  }

  if (!inFlightLoad) {
    const loadVersion = cacheVersion;
    inFlightLoad = loadBoardsSnapshot(loadVersion).finally(() => {
      inFlightLoad = null;
    });
  }

  return inFlightLoad;
}

export async function getBoardsRaw(): Promise<Board[]> {
  const snapshot = await getBoardsSnapshot();
  return [...snapshot.raw];
}

export async function getBoardsOrganized(): Promise<OrganizedBoardNode[]> {
  const snapshot = await getBoardsSnapshot();
  return snapshot.organized;
}

export async function getBoardsByIdMap(): Promise<Map<number, Board>> {
  const snapshot = await getBoardsSnapshot();
  return snapshot.byId;
}

export async function getBoardNameById(boardId: number): Promise<string | null> {
  const normalizedId = Number(boardId);
  if (!Number.isFinite(normalizedId)) {
    return null;
  }

  const snapshot = await getBoardsSnapshot();
  return snapshot.byId.get(normalizedId)?.name ?? null;
}

export async function getBoardWithChildren(boardId: number): Promise<Board[]> {
  const normalizedId = Number(boardId);
  if (!Number.isFinite(normalizedId)) {
    return [];
  }

  const snapshot = await getBoardsSnapshot();
  const root = snapshot.byId.get(normalizedId);
  if (!root) {
    return [];
  }

  const result: Board[] = [];
  const queue: Board[] = [root];
  const visited = new Set<number>([Number(root.board_id)]);

  while (queue.length > 0) {
    const current = queue.shift();
    if (!current) {
      continue;
    }

    result.push(current);

    const children = snapshot.childrenByParentId.get(Number(current.board_id)) ?? [];
    children.forEach((child) => {
      const childId = Number(child.board_id);
      if (!visited.has(childId)) {
        visited.add(childId);
        queue.push(child);
      }
    });
  }

  return result;
}

export function invalidateBoardsCache(): void {
  cacheVersion += 1;
  cache = null;
  inFlightLoad = null;
}
