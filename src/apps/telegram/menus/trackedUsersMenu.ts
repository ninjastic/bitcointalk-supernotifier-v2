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

import { editHtml, editHtmlMenu } from './menu-utils';

export const TRACKED_USERS_MENU_HTML =
  '<b>Tracked Users</b>\n\nGet notified for new posts from your favorite users.';

async function getTrackedUser(telegramId: string, username: string) {
  return findOneTrackedUser({
    telegram_id: telegramId,
    username: username.toLowerCase(),
  });
}

async function trackedUserInfoHtml(ctx: IMenuContext) {
  const trackedUser = await getTrackedUser(String(ctx.chat.id), ctx.session.selectedTrackedUser);
  return `<b>👤 Selected Tracked User:</b>\n\n${escape(trackedUser.username)}`;
}

const confirmRemoveTrackedUserMenu = new Menu<IMenuContext>('tur')
  .text('Yes, do it!', async (ctx) => {
    const { removed } = await deleteTrackedUser(
      String(ctx.chat.id),
      ctx.session.selectedTrackedUser,
    );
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
    await editHtml(ctx, await trackedUserInfoHtml(ctx));
  });

const trackedUserInfoMenu = new Menu<IMenuContext>('tui', { autoAnswer: false })
  .submenu('🗑️ Remove User', 'tur', async (ctx) => {
    await ctx.answerCallbackQuery();
    await editHtml(
      ctx,
      `Are you sure you want to remove the tracked user: <b>${escape(ctx.session.selectedTrackedUser)}</b>?`,
    );
  })
  .row()
  .text(
    async (ctx) => {
      const trackedUser = await getTrackedUser(
        String(ctx.chat.id),
        ctx.session.selectedTrackedUser,
      );
      return trackedUser.only_topics ? '✅ Topics Only Enabled' : '🚫 Topics Only Disabled';
    },
    async (ctx) => {
      const trackedUser = await getTrackedUser(
        String(ctx.chat.id),
        ctx.session.selectedTrackedUser,
      );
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
    const page = ctx.session.page ?? 0;
    const totalPages = Math.max(1, Math.ceil(trackedUsers.length / 10));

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
            await editHtml(menuCtx, await trackedUserInfoHtml(menuCtx));
          },
        )
        .row();
    }

    if (totalPages > 1) {
      if (page > 0)
        range.text('◀️ Prev', (menuCtx) => {
          menuCtx.session.page = page - 1;
          menuCtx.menu.update();
        });
      range.text(`${page + 1}/${totalPages}`, (menuCtx) =>
        menuCtx.answerCallbackQuery(`Page ${page + 1} of ${totalPages}`),
      );
      if (page < totalPages - 1)
        range.text('Next ▶️', (menuCtx) => {
          menuCtx.session.page = page + 1;
          menuCtx.menu.update();
        });
      range.row();
    }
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
