import escape from 'escape-html';
import { Menu } from '@grammyjs/menu';
import { offerUndo } from '../callbacks/handle-undo';

import {
  deleteTrackedBoard,
  findOneTrackedBoard,
  findTrackedBoardsByTelegramId,
} from '##/domain/tracking/tracked-boards';

import type IMenuContext from '../types/IMenuContext';

import { addPaginationRow, clampPage, editHtml, editHtmlMenu } from './menu-utils';

export const TRACKED_BOARDS_MENU_HTML =
  '<b>Tracked Boards</b>\n\nGet notified for new topics on your favorite boards.';

async function getTrackedBoard(telegramId: string, boardId: number | null | undefined) {
  if (boardId == null) return undefined;
  return findOneTrackedBoard({ telegram_id: telegramId, board_id: boardId });
}

async function trackedBoardInfoHtml(ctx: IMenuContext): Promise<string | null> {
  const trackedBoard = await getTrackedBoard(
    String(ctx.chat.id),
    ctx.session.selectedTrackedBoardId,
  );
  if (!trackedBoard) return null;
  const boardName = trackedBoard.board?.name ?? `Board ${trackedBoard.board_id}`;
  return `<b>🗂️ Selected Tracked Board:</b>\n\n${trackedBoard.board_id} - ${escape(boardName)}`;
}

const confirmRemoveTrackedBoardMenu = new Menu<IMenuContext>('tbr')
  .text('Yes, do it!', async (ctx) => {
    const board_id = ctx.session.selectedTrackedBoardId;
    if (board_id == null) {
      await editHtmlMenu(ctx, TRACKED_BOARDS_MENU_HTML, trackedBoardsMenu);
      return;
    }
    const existing = await getTrackedBoard(String(ctx.chat.id), board_id);
    const { affected } = await deleteTrackedBoard(String(ctx.chat.id), board_id);
    ctx.session.selectedTrackedBoardId = null;
    await Promise.all([
      editHtmlMenu(ctx, TRACKED_BOARDS_MENU_HTML, trackedBoardsMenu),
      affected > 0 &&
        offerUndo(ctx, { kind: 'board', board_id }, existing?.board?.name ?? String(board_id)),
    ]);
  })
  .row()
  .back('No, go back!', async (ctx) => {
    const html = await trackedBoardInfoHtml(ctx);
    if (!html) {
      ctx.session.selectedTrackedBoardId = null;
      ctx.menu.nav('tbm');
      await editHtml(ctx, TRACKED_BOARDS_MENU_HTML);
      return;
    }
    await editHtml(ctx, html);
  });

const trackedBoardInfoMenu = new Menu<IMenuContext>('tbi')
  .submenu('🗑️ Remove Board', 'tbr', async (ctx) => {
    const trackedBoard = await getTrackedBoard(
      String(ctx.chat.id),
      ctx.session.selectedTrackedBoardId,
    );
    if (!trackedBoard) {
      ctx.session.selectedTrackedBoardId = null;
      ctx.menu.nav('tbm');
      await editHtml(ctx, TRACKED_BOARDS_MENU_HTML);
      return;
    }
    const boardName = trackedBoard.board?.name ?? `Board ${trackedBoard.board_id}`;
    await editHtml(
      ctx,
      `Are you sure you want to remove the tracked board: <b>${escape(boardName)}</b>?`,
    );
  })
  .row()
  .back('↩ Go Back', async (ctx) => {
    ctx.session.selectedTrackedBoardId = null;
    await editHtml(ctx, TRACKED_BOARDS_MENU_HTML);
  });

const trackedBoardsMenu = new Menu<IMenuContext>('tbm')
  .dynamic(async (ctx, range) => {
    const trackedBoards = await findTrackedBoardsByTelegramId(String(ctx.chat.id));
    const totalPages = Math.max(1, Math.ceil(trackedBoards.length / 10));
    const page = clampPage(ctx.session.page, totalPages);
    ctx.session.page = page;
    const pageBoards = trackedBoards.slice(page * 10, (page + 1) * 10);

    for (const trackedBoard of pageBoards) {
      const boardName = trackedBoard.board?.name ?? `Board ${trackedBoard.board_id}`;
      range
        .submenu(
          {
            text: `${trackedBoard.board_id} - ${boardName}`,
            payload: String(trackedBoard.board_id),
          },
          'tbi',
          async (menuCtx) => {
            menuCtx.session.selectedTrackedBoardId = Number(menuCtx.match);
            const html = await trackedBoardInfoHtml(menuCtx);
            if (!html) {
              menuCtx.session.selectedTrackedBoardId = null;
              menuCtx.menu.nav('tbm');
              await editHtml(menuCtx, TRACKED_BOARDS_MENU_HTML);
              return;
            }
            await editHtml(menuCtx, html);
          },
        )
        .row();
    }

    addPaginationRow(range, page, totalPages, (menuCtx, nextPage) => {
      menuCtx.session.page = nextPage;
    });
  })
  .text('✨ Add new', async (ctx) => {
    await ctx.conversation.enter('addTracking', 'board');
  })
  .back('↩ Go Back', async (ctx) => {
    await editHtml(ctx, '<b>Notify me about...</b>\n\nChoose what should trigger notifications.');
  });

trackedBoardsMenu.register(trackedBoardInfoMenu);
trackedBoardInfoMenu.register(confirmRemoveTrackedBoardMenu);

export default trackedBoardsMenu;
