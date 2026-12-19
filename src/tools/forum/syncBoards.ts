import 'dotenv/config';
import { load } from 'cheerio';
import { inArray } from 'drizzle-orm';
import ora from 'ora';

import { invalidateBoardsCache } from '##/domain/posts/boards';
import { cache } from '##/platform/cache/cache';
import { connectDatabase, db } from '##/platform/db/client';
import { boards as boardsTable } from '##/platform/db/schema';
import api from '##/platform/forum/http';

const spinner = ora();

async function requestBoardsUrl() {
  spinner.text = 'Getting forum boards';
  const response = await api.get('/sitemap.php?t=b');
  const $ = load(response.data);

  const boards = $('loc');

  const boardIdRegEx = /board=(\d+)/;

  return boards.toArray().map((e) => {
    const url = $(e).text();

    const id = Number(url.match(boardIdRegEx)[1]);

    return { id, url };
  });
}

async function getExistentBoardsInDatabase(
  boards: Array<{
    id: number;
    url: string;
  }>,
) {
  spinner.text = 'Getting boards in database';
  const ids = boards.map((board) => board.id);
  if (!ids.length) return [];

  return db
    .select({ board_id: boardsTable.board_id })
    .from(boardsTable)
    .where(inArray(boardsTable.board_id, ids));
}

async function scrapeBoards(
  boards: Array<{
    id: number;
    url: string;
  }>,
) {
  for await (const board of boards) {
    spinner.text = `Scraping missing boards (${boards.length}) - ID ${board.id}`;
    const response = await api.get(board.url);

    const $ = load(response.data);

    const titleBoard = $('#bodyarea > div:nth-child(1) > div');
    const boardsList = $(titleBoard).find('b');

    const boardsArray = [];

    $(boardsList).each((boardIndex, boardElement) => {
      const boardName = $(boardElement).text();
      const boardLink = $(boardElement).find('a').attr('href');

      if (boardIndex !== 0) {
        const boardIdRegEx = /board=(\d+)/;

        const match = boardLink.match(boardIdRegEx);

        if (match) {
          boardsArray.push({ board_id: Number(match[1]), name: boardName });
        }
      }
    });

    const finalBoardsArray: Array<{ board_id: number; name: string; parent_id?: number | null }> =
      [];

    if (boardsArray.length >= 2) {
      const boardsReversed = boardsArray.toReversed();
      const boardsWithRelation = boardsReversed.map((originalBoard, index) => ({
        ...originalBoard,
        parent_id: boardsReversed[index + 1] ? Number(boardsReversed[index + 1].board_id) : null,
      }));
      finalBoardsArray.push(...boardsWithRelation);
    } else {
      finalBoardsArray.push(...boardsArray);
    }

    if (finalBoardsArray.length) {
      await db
        .insert(boardsTable)
        .values(finalBoardsArray)
        .onConflictDoNothing({ target: boardsTable.board_id });
    }
  }
}

export async function syncBoards(): Promise<void> {
  await connectDatabase();

  spinner.start();
  const boards = await requestBoardsUrl();

  const existent = await getExistentBoardsInDatabase(boards);

  const missingBoards = boards.filter(
    (board) => !existent.find((existentBoard) => existentBoard.board_id === board.id),
  );

  if (missingBoards.length) {
    await scrapeBoards(missingBoards);
    invalidateBoardsCache();
    await cache.invalidateByPrefix('boards:*');
    spinner.succeed('Synced!');
  } else {
    spinner.succeed('Boards are already synced');
  }
}
