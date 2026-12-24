import escape from 'escape-html';
import { Menu } from '@grammyjs/menu';
import { offerUndo } from '../callbacks/handle-undo';

import {
  findIgnoredBoardsByTelegramId,
  findOneIgnoredBoard,
  removeIgnoredBoard,
} from '##/domain/tracking/ignored-boards';

import type IMenuContext from '../types/IMenuContext';

import { addPaginationRow, clampPage, editHtml, editHtmlMenu } from './menu-utils';

export const IGNORED_BOARDS_MENU_HTML =
  "<b>Ignored Boards</b>\n\nAdd or remove ignored boards so you don't get notifications from them.";

async function getIgnoredBoard(telegramId: string, boardId: number | null | undefined) {
  if (boardId == null) return undefined;
  return findOneIgnoredBoard(telegramId, boardId);
}

async function ignoredBoardInfoHtml(ctx: IMenuContext): Promise<string | null> {
  const ignoredBoard = await getIgnoredBoard(
    String(ctx.chat.id),
    ctx.session.selectedIgnoredBoardId,
  );
  if (!ignoredBoard) return null;
  const boardName = ignoredBoard.board?.name ?? `Board ${ignoredBoard.board_id}`;
  return `<b>🗂️ Selected Ignored Board:</b>\n\n${ignoredBoard.board_id} - ${escape(boardName)}`;
}

const confirmRemoveIgnoredBoardMenu = new Menu<IMenuContext>('ibr')
  .text('Yes, do it!', async (ctx) => {
    const boardId = ctx.session.selectedIgnoredBoardId;
    if (boardId == null) {
      await editHtmlMenu(ctx, IGNORED_BOARDS_MENU_HTML, ignoredBoardsMenu);
      return;
    }
    const existing = await getIgnoredBoard(String(ctx.chat.id), boardId);
    const { affected } = await removeIgnoredBoard(String(ctx.chat.id), boardId);
    ctx.session.selectedIgnoredBoardId = null;
    await Promise.all([
      editHtmlMenu(ctx, IGNORED_BOARDS_MENU_HTML, ignoredBoardsMenu),
      affected > 0 &&
        offerUndo(
          ctx,
          { kind: 'ignored_board', board_id: boardId },
          existing?.board?.name ?? String(boardId),
        ),
    ]);
  })
  .row()
  .back('No, go back!', async (ctx) => {
    const html = await ignoredBoardInfoHtml(ctx);
    if (!html) {
      ctx.session.selectedIgnoredBoardId = null;
      ctx.menu.nav('ibm');
      await editHtml(ctx, IGNORED_BOARDS_MENU_HTML);
      return;
    }
    await editHtml(ctx, html);
  });

const ignoredBoardInfoMenu = new Menu<IMenuContext>('ibi')
  .submenu('🗑️ Remove Board', 'ibr', async (ctx) => {
    const ignoredBoard = await getIgnoredBoard(
      String(ctx.chat.id),
      ctx.session.selectedIgnoredBoardId,
    );
    if (!ignoredBoard) {
      ctx.session.selectedIgnoredBoardId = null;
      ctx.menu.nav('ibm');
      await editHtml(ctx, IGNORED_BOARDS_MENU_HTML);
      return;
    }
    const boardName = ignoredBoard.board?.name ?? `Board ${ignoredBoard.board_id}`;
    await editHtml(
      ctx,
      `Are you sure you want to remove the ignored board: <b>${escape(boardName)}</b>?`,
    );
  })
  .row()
  .back('↩ Go Back', async (ctx) => {
    ctx.session.selectedIgnoredBoardId = null;
    await editHtml(ctx, IGNORED_BOARDS_MENU_HTML);
  });

const ignoredBoardsMenu = new Menu<IMenuContext>('ibm')
  .dynamic(async (ctx, range) => {
    const ignoredBoards = await findIgnoredBoardsByTelegramId(String(ctx.chat.id));
    const totalPages = Math.max(1, Math.ceil(ignoredBoards.length / 10));
    const page = clampPage(ctx.session.page, totalPages);
    ctx.session.page = page;

    for (const ignoredBoard of ignoredBoards.slice(page * 10, (page + 1) * 10)) {
      const boardName = ignoredBoard.board?.name ?? `Board ${ignoredBoard.board_id}`;
      range
        .submenu(
          {
            text: `${ignoredBoard.board_id} - ${boardName}`,
            payload: String(ignoredBoard.board_id),
          },
          'ibi',
          async (menuCtx) => {
            menuCtx.session.selectedIgnoredBoardId = Number(menuCtx.match);
            const html = await ignoredBoardInfoHtml(menuCtx);
            if (!html) {
              menuCtx.session.selectedIgnoredBoardId = null;
              menuCtx.menu.nav('ibm');
              await editHtml(menuCtx, IGNORED_BOARDS_MENU_HTML);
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
    await ctx.conversation.enter('addTracking', 'ignoredBoard');
  })
  .back('↩ Go Back', async (ctx) => {
    await editHtml(ctx, "<b>Don't notify me about...</b>\n\nChoose what should be ignored.");
  });

ignoredBoardsMenu.register(ignoredBoardInfoMenu);
ignoredBoardInfoMenu.register(confirmRemoveIgnoredBoardMenu);

export default ignoredBoardsMenu;
