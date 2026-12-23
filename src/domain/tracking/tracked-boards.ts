import { trackingResult, type TrackingResult } from './tracking-result';
import type { Board, DeleteResult, TrackedBoard, User } from '##/platform/db/types';

import { and, asc, eq } from 'drizzle-orm';

import { db } from '##/platform/db/client';
import { trackedBoards } from '##/platform/db/schema';

export type TrackedBoardWithRelations = TrackedBoard & {
  board?: Board | null;
  user?: User | null;
};

export interface TrackedBoardInput {
  board_id: number;
  telegram_id: string;
}

export async function saveTrackedBoard(
  data: TrackedBoardInput,
): Promise<TrackingResult<TrackedBoard>> {
  const result = await batchSaveTrackedBoards([data]);
  return result.status === 'created' ? trackingResult(result.item[0]) : result;
}

export async function batchSaveTrackedBoards(
  data: TrackedBoardInput[],
): Promise<TrackingResult<TrackedBoard[]>> {
  if (!data.length) return { status: 'already_tracked' };
  const rows = await db.insert(trackedBoards).values(data).onConflictDoNothing().returning();
  return trackingResult(rows.length ? rows : undefined);
}

export async function findAllTrackedBoards(): Promise<TrackedBoardWithRelations[]> {
  const rows = await db.query.trackedBoards.findMany({
    with: { board: true, user: true },
  });
  return rows as TrackedBoardWithRelations[];
}

export async function findOneTrackedBoard(
  where?: Partial<TrackedBoardInput>,
): Promise<TrackedBoardWithRelations | undefined> {
  const predicates = [];
  if (where?.board_id !== undefined) predicates.push(eq(trackedBoards.board_id, where.board_id));
  if (where?.telegram_id !== undefined) {
    predicates.push(eq(trackedBoards.telegram_id, where.telegram_id));
  }

  const row = await db.query.trackedBoards.findFirst({
    where: predicates.length ? and(...predicates) : undefined,
    with: { board: true, user: true },
  });
  return row as TrackedBoardWithRelations | undefined;
}

export async function findTrackedBoardsByTelegramId(
  telegramId: string,
): Promise<TrackedBoardWithRelations[]> {
  const rows = await db.query.trackedBoards.findMany({
    where: eq(trackedBoards.telegram_id, telegramId),
    orderBy: [asc(trackedBoards.board_id)],
    with: { board: true, user: true },
  });
  return rows as TrackedBoardWithRelations[];
}

export async function deleteTrackedBoard(
  telegramId: string,
  boardId: number,
): Promise<DeleteResult> {
  const deleted = await db
    .delete(trackedBoards)
    .where(and(eq(trackedBoards.telegram_id, telegramId), eq(trackedBoards.board_id, boardId)))
    .returning({ id: trackedBoards.id });
  return { affected: deleted.length };
}
