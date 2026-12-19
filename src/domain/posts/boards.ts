import type { Board } from '##/platform/db/types';

import { asc, isNull } from 'drizzle-orm';

import { db } from '##/platform/db/client';
import { boards } from '##/platform/db/schema';

export interface OrganizedBoardNode {
  title: string;
  value: number;
  parent_id?: number | null;
  parent?: number;
  children: OrganizedBoardNode[];
}

export interface BoardSummary {
  board_id: number;
  name: string;
  parent_id: number | null;
}

interface BoardsCacheSnapshot {
  raw: BoardSummary[];
  byId: Map<number, BoardSummary>;
  childrenByParentId: Map<number, BoardSummary[]>;
  organized: OrganizedBoardNode[];
  expiresAt: number;
}

const DEFAULT_BOARDS_CACHE_TTL_MS = 60 * 60 * 1000;

let boardsCacheSnapshot: BoardsCacheSnapshot | null = null;
let inFlightLoad: Promise<BoardsCacheSnapshot> | null = null;
let cacheVersion = 0;

function getBoardsCacheTtlMs(): number {
  const configured = Number(process.env.BOARDS_CACHE_TTL_MS);
  if (Number.isFinite(configured) && configured > 0) {
    return configured;
  }
  return DEFAULT_BOARDS_CACHE_TTL_MS;
}

function findAndInsertIntoChildren(
  boardsArr: OrganizedBoardNode[],
  boardToInsert: BoardSummary,
): void {
  let parentIndex = boardsArr.findIndex((organized) => organized.value === boardToInsert.parent_id);

  if (parentIndex !== -1) {
    boardsArr[parentIndex].children.push({
      title: boardToInsert.name,
      value: boardToInsert.board_id,
      parent: boardToInsert.parent_id ?? undefined,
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
      parent: boardToInsert.parent_id ?? undefined,
      children: [],
    });
  }

  boardsArr.forEach((board) => {
    board.children.forEach((child) => {
      findAndInsertIntoChildren([child], boardToInsert);
    });
  });
}

function buildOrganizedBoards(boardList: BoardSummary[]): OrganizedBoardNode[] {
  const organizedBoards: OrganizedBoardNode[] = [];

  boardList.forEach((board) => {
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

function buildSnapshot(boardList: BoardSummary[]): BoardsCacheSnapshot {
  const byId = new Map<number, BoardSummary>();
  const childrenByParentId = new Map<number, BoardSummary[]>();

  boardList.forEach((board) => {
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
    raw: boardList,
    byId,
    childrenByParentId,
    organized: buildOrganizedBoards(boardList),
    expiresAt: Date.now() + getBoardsCacheTtlMs(),
  };
}

async function loadBoardsSnapshot(version: number): Promise<BoardsCacheSnapshot> {
  const rows = await db
    .select({
      board_id: boards.board_id,
      name: boards.name,
      parent_id: boards.parent_id,
    })
    .from(boards);

  const snapshot = buildSnapshot(rows);

  if (version === cacheVersion) {
    boardsCacheSnapshot = snapshot;
  }

  return snapshot;
}

async function getBoardsSnapshot(): Promise<BoardsCacheSnapshot> {
  if (boardsCacheSnapshot && Date.now() < boardsCacheSnapshot.expiresAt) {
    return boardsCacheSnapshot;
  }

  if (!inFlightLoad) {
    const loadVersion = cacheVersion;
    inFlightLoad = loadBoardsSnapshot(loadVersion).finally(() => {
      inFlightLoad = null;
    });
  }

  return inFlightLoad;
}

export async function findBoards(onlyParents = false): Promise<Board[]> {
  if (onlyParents) {
    return db.select().from(boards).where(isNull(boards.parent_id)).orderBy(asc(boards.board_id));
  }
  return db.select().from(boards).orderBy(asc(boards.board_id));
}

export async function getBoardsRaw(): Promise<BoardSummary[]> {
  const snapshot = await getBoardsSnapshot();
  return [...snapshot.raw];
}

export async function getBoardsOrganized(): Promise<OrganizedBoardNode[]> {
  const snapshot = await getBoardsSnapshot();
  return snapshot.organized;
}

export async function getBoardsList(raw: true): Promise<BoardSummary[]>;
export async function getBoardsList(raw?: false): Promise<OrganizedBoardNode[]>;
export async function getBoardsList(raw: boolean): Promise<BoardSummary[] | OrganizedBoardNode[]>;
export async function getBoardsList(raw = false): Promise<BoardSummary[] | OrganizedBoardNode[]> {
  return raw ? getBoardsRaw() : getBoardsOrganized();
}

export async function getBoardsByIdMap(): Promise<Map<number, BoardSummary>> {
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

export async function getBoardWithChildren(boardId: number): Promise<BoardSummary[]> {
  const normalizedId = Number(boardId);
  if (!Number.isFinite(normalizedId)) {
    return [];
  }

  const snapshot = await getBoardsSnapshot();
  const root = snapshot.byId.get(normalizedId);
  if (!root) {
    return [];
  }

  const result: BoardSummary[] = [];
  const queue: BoardSummary[] = [root];
  const visited = new Set<number>([Number(root.board_id)]);

  while (queue.length > 0) {
    const current = queue.shift();
    if (!current) continue;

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

export async function getBoardChildIds(boardId: number): Promise<number[]> {
  const list = await getBoardWithChildren(boardId);
  return list.map((board) => board.board_id);
}

export function invalidateBoardsCache(): void {
  cacheVersion += 1;
  boardsCacheSnapshot = null;
  inFlightLoad = null;
}
