import escape from 'escape-html';
import { Menu } from '@grammyjs/menu';
import { offerUndo } from '../callbacks/handle-undo';

import {
  deleteTrackedUser,
  findOneTrackedUser,
  findTrackedUsersByTelegramId,
  updateTrackedUserOnlyTopics,
} from '##/domain/tracking/tracked-users';

import type IMenuContext from '../types/IMenuContext';

import { addPaginationRow, clampPage, editHtml, editHtmlMenu } from './menu-utils';

export const TRACKED_USERS_MENU_HTML =
  '<b>Tracked Users</b>\n\nGet notified for new posts from your favorite users.';

async function getTrackedUser(telegramId: string, username: string | null | undefined) {
  if (!username) return undefined;
  return findOneTrackedUser({
    telegram_id: telegramId,
    username: username.toLowerCase(),
  });
}

async function trackedUserInfoHtml(ctx: IMenuContext): Promise<string | null> {
  const trackedUser = await getTrackedUser(String(ctx.chat.id), ctx.session.selectedTrackedUser);
  if (!trackedUser) return null;
  return `<b>👤 Selected Tracked User:</b>\n\n${escape(trackedUser.username)}`;
}

const confirmRemoveTrackedUserMenu = new Menu<IMenuContext>('tur')
  .text('Yes, do it!', async (ctx) => {
    const username = ctx.session.selectedTrackedUser;
    if (!username) {
      await editHtmlMenu(ctx, TRACKED_USERS_MENU_HTML, trackedUsersMenu);
      return;
    }
    const { removed } = await deleteTrackedUser(String(ctx.chat.id), username);
    ctx.session.selectedTrackedUser = null;
    await Promise.all([
      editHtmlMenu(ctx, TRACKED_USERS_MENU_HTML, trackedUsersMenu),
      removed &&
        offerUndo(
          ctx,
          { kind: 'user', username: removed.username, only_topics: removed.only_topics },
          removed.username,
        ),
    ]);
  })
  .row()
  .back('No, go back!', async (ctx) => {
    const html = await trackedUserInfoHtml(ctx);
    if (!html) {
      ctx.session.selectedTrackedUser = null;
      ctx.menu.nav('tum');
      await editHtml(ctx, TRACKED_USERS_MENU_HTML);
      return;
    }
    await editHtml(ctx, html);
  });

const trackedUserInfoMenu = new Menu<IMenuContext>('tui', { autoAnswer: false })
  .submenu('🗑️ Remove User', 'tur', async (ctx) => {
    const username = ctx.session.selectedTrackedUser;
    const trackedUser = await getTrackedUser(String(ctx.chat.id), username);
    if (!trackedUser) {
      ctx.session.selectedTrackedUser = null;
      ctx.menu.nav('tum');
      await ctx.answerCallbackQuery('Item no longer available.');
      await editHtml(ctx, TRACKED_USERS_MENU_HTML);
      return;
    }
    await ctx.answerCallbackQuery();
    await editHtml(
      ctx,
      `Are you sure you want to remove the tracked user: <b>${escape(trackedUser.username)}</b>?`,
    );
  })
  .row()
  .text(
    async (ctx) => {
      const trackedUser = await getTrackedUser(
        String(ctx.chat.id),
        ctx.session.selectedTrackedUser,
      );
      return trackedUser?.only_topics ? '✅ Topics Only Enabled' : '🚫 Topics Only Disabled';
    },
    async (ctx) => {
      const trackedUser = await getTrackedUser(
        String(ctx.chat.id),
        ctx.session.selectedTrackedUser,
      );
      if (!trackedUser) {
        ctx.session.selectedTrackedUser = null;
        ctx.menu.nav('tum');
        await ctx.answerCallbackQuery('Item no longer available.');
        await editHtml(ctx, TRACKED_USERS_MENU_HTML);
        return;
      }
      await updateTrackedUserOnlyTopics(
        trackedUser.telegram_id,
        trackedUser.username,
        !trackedUser.only_topics,
      );
      ctx.menu.update();
      await ctx.answerCallbackQuery(
        trackedUser.only_topics ? 'Topics Only disabled' : 'Topics Only enabled',
      );
    },
  )
  .row()
  .back('↩ Go Back', async (ctx) => {
    ctx.session.selectedTrackedUser = null;
    await ctx.answerCallbackQuery();
    await editHtml(ctx, TRACKED_USERS_MENU_HTML);
  });

const trackedUsersMenu = new Menu<IMenuContext>('tum')
  .dynamic(async (ctx, range) => {
    const trackedUsers = await findTrackedUsersByTelegramId(String(ctx.chat.id));
    const totalPages = Math.max(1, Math.ceil(trackedUsers.length / 10));
    const page = clampPage(ctx.session.page, totalPages);
    ctx.session.page = page;

    for (const trackedUser of trackedUsers.slice(page * 10, (page + 1) * 10)) {
      range
        .submenu(
          { text: trackedUser.username, payload: trackedUser.id },
          'tui',
          async (menuCtx) => {
            // Usernames may contain "/" or exceed Telegram's callback data limit.
            const selected = trackedUsers.find(
              (user) => user.id === menuCtx.match || user.username === menuCtx.match,
            );
            if (!selected) return;
            menuCtx.session.selectedTrackedUser = selected.username;
            const html = await trackedUserInfoHtml(menuCtx);
            if (!html) {
              menuCtx.session.selectedTrackedUser = null;
              menuCtx.menu.nav('tum');
              await editHtml(menuCtx, TRACKED_USERS_MENU_HTML);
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
    await ctx.conversation.enter('addTracking', 'user');
  })
  .back('↩ Go Back', async (ctx) => {
    await editHtml(ctx, '<b>Notify me about...</b>\n\nChoose what should trigger notifications.');
  });

trackedUsersMenu.register(trackedUserInfoMenu);
trackedUserInfoMenu.register(confirmRemoveTrackedUserMenu);

export default trackedUsersMenu;
