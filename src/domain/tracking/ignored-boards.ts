import { trackingResult, type TrackingResult } from './tracking-result';
import type { Board, DeleteResult, IgnoredBoard, User } from '##/platform/db/types';

import { and, asc, eq } from 'drizzle-orm';

import { db } from '##/platform/db/client';
import { ignoredBoards } from '##/platform/db/schema';

export type IgnoredBoardWithRelations = IgnoredBoard & {
  board?: Board | null;
  user?: User | null;
};

export interface IgnoredBoardInput {
  telegram_id: string;
  board_id: number;
}

export async function findIgnoredBoards(): Promise<IgnoredBoardWithRelations[]> {
  const rows = await db.query.ignoredBoards.findMany({
    with: { board: true, user: true },
  });
  return rows as IgnoredBoardWithRelations[];
}

export async function findIgnoredBoardsByTelegramId(
  telegramId: string,
): Promise<IgnoredBoardWithRelations[]> {
  const rows = await db.query.ignoredBoards.findMany({
    where: eq(ignoredBoards.telegram_id, telegramId),
    orderBy: [asc(ignoredBoards.board_id)],
    with: { board: true, user: true },
  });
  return rows as IgnoredBoardWithRelations[];
}

export async function findOneIgnoredBoard(
  telegramId: string,
  boardId: number,
): Promise<IgnoredBoardWithRelations | undefined> {
  const row = await db.query.ignoredBoards.findFirst({
    where: and(eq(ignoredBoards.telegram_id, telegramId), eq(ignoredBoards.board_id, boardId)),
    with: { board: true, user: true },
  });
  return row as IgnoredBoardWithRelations | undefined;
}

export async function addIgnoredBoards(data: IgnoredBoardInput[]): Promise<IgnoredBoard[]> {
  if (!data.length) return [];
  return db.insert(ignoredBoards).values(data).returning();
}

export async function batchAddIgnoredBoards(
  data: IgnoredBoardInput[],
): Promise<TrackingResult<IgnoredBoard[]>> {
  if (!data.length) return { status: 'already_tracked' };
  const rows = await db.insert(ignoredBoards).values(data).onConflictDoNothing().returning();
  return trackingResult(rows.length ? rows : undefined);
}

export async function removeIgnoredBoard(
  telegramId: string,
  boardId: number,
): Promise<DeleteResult> {
  const deleted = await db
    .delete(ignoredBoards)
    .where(and(eq(ignoredBoards.telegram_id, telegramId), eq(ignoredBoards.board_id, boardId)))
    .returning({ id: ignoredBoards.id });
  return { affected: deleted.length };
}
