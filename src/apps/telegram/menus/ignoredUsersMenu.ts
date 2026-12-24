import escape from 'escape-html';
import { Menu } from '@grammyjs/menu';

import {
  getIgnoredUsersByTelegramIdCached,
  removeIgnoredUser,
} from '##/domain/users/ignored-users';

import { offerUndo } from '../callbacks/handle-undo';
import type IMenuContext from '../types/IMenuContext';

import { addPaginationRow, clampPage, editHtml, editHtmlMenu } from './menu-utils';

export const IGNORED_USERS_MENU_HTML =
  "<b>Ignored Users</b>\n\nAdd or remove ignored users so you don't get notifications from them.";

async function getSelectedIgnoredUser(ctx: IMenuContext) {
  const selected = ctx.session.selectedIgnoredUser;
  if (!selected) return undefined;
  const ignoredUsers = await getIgnoredUsersByTelegramIdCached(String(ctx.chat.id));
  return ignoredUsers.find(
    (ignoredUser) => ignoredUser.id === selected || ignoredUser.username === selected,
  );
}

async function ignoredUserInfoHtml(ctx: IMenuContext): Promise<string | null> {
  const ignoredUser = await getSelectedIgnoredUser(ctx);
  if (!ignoredUser) return null;
  return `<b>Ignored User:</b>\n\n🏷️ <b>Username:</b> ${escape(ignoredUser.username)}\n`;
}

const confirmRemoveIgnoredUserMenu = new Menu<IMenuContext>('iur')
  .text('Yes, do it!', async (ctx) => {
    const ignoredUser = await getSelectedIgnoredUser(ctx);
    if (ignoredUser) {
      await removeIgnoredUser(ignoredUser.username, String(ctx.chat.id));
    }
    ctx.session.selectedIgnoredUser = null;
    await Promise.all([
      editHtmlMenu(ctx, IGNORED_USERS_MENU_HTML, ignoredUsersMenu),
      ignoredUser &&
        offerUndo(
          ctx,
          { kind: 'ignored_user', username: ignoredUser.username },
          ignoredUser.username,
        ),
    ]);
  })
  .row()
  .back('No, go back!', async (ctx) => {
    const html = await ignoredUserInfoHtml(ctx);
    if (!html) {
      ctx.session.selectedIgnoredUser = null;
      ctx.menu.nav('ium');
      await editHtml(ctx, IGNORED_USERS_MENU_HTML);
      return;
    }
    await editHtml(ctx, html);
  });

const ignoredUsersMenuInfoMenu = new Menu<IMenuContext>('iui')
  .submenu('🚫 Stop Ignoring', 'iur', async (ctx) => {
    const ignoredUser = await getSelectedIgnoredUser(ctx);
    if (!ignoredUser) {
      ctx.session.selectedIgnoredUser = null;
      ctx.menu.nav('ium');
      await editHtml(ctx, IGNORED_USERS_MENU_HTML);
      return;
    }
    await editHtml(
      ctx,
      `Are you sure you want to stop ignoring the user: <b>${escape(ignoredUser.username)}</b>?`,
    );
  })
  .row()
  .back('↩ Go Back', async (ctx) => {
    ctx.session.selectedIgnoredUser = null;
    await editHtml(ctx, IGNORED_USERS_MENU_HTML);
  });

const ignoredUsersMenu = new Menu<IMenuContext>('ium')
  .dynamic(async (ctx, range) => {
    const choices = await getIgnoredUsersByTelegramIdCached(String(ctx.chat.id));
    const totalPages = Math.max(1, Math.ceil(choices.length / 10));
    const page = clampPage(ctx.session.page, totalPages);
    ctx.session.page = page;

    for (const choice of choices.slice(page * 10, (page + 1) * 10)) {
      range
        .submenu({ text: choice.username, payload: choice.id }, 'iui', async (menuCtx) => {
          menuCtx.session.selectedIgnoredUser = menuCtx.match;
          const html = await ignoredUserInfoHtml(menuCtx);
          if (!html) {
            menuCtx.session.selectedIgnoredUser = null;
            menuCtx.menu.nav('ium');
            await editHtml(menuCtx, IGNORED_USERS_MENU_HTML);
            return;
          }
          await editHtml(menuCtx, html);
        })
        .row();
    }

    addPaginationRow(range, page, totalPages, (menuCtx, nextPage) => {
      menuCtx.session.page = nextPage;
    });
  })
  .text('✨ Add new', async (ctx) => {
    await ctx.conversation.enter('addTracking', 'ignoredUser');
  })
  .back('↩ Go Back', async (ctx) => {
    await editHtml(ctx, "<b>Don't notify me about...</b>\n\nChoose what should be ignored.");
  });

ignoredUsersMenu.register(ignoredUsersMenuInfoMenu);
ignoredUsersMenuInfoMenu.register(confirmRemoveIgnoredUserMenu);

export default ignoredUsersMenu;
