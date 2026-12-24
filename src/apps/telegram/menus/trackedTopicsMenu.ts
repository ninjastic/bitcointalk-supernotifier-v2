import escape from 'escape-html';
import { Menu } from '@grammyjs/menu';
import { format } from 'date-fns';

import {
  deleteTrackedTopicUser,
  findPostByTrackedTopic,
  findTrackedTopicUsers,
  findTrackedTopicsByTelegramId,
  removeTrackedTopic,
} from '##/domain/tracking/tracked-topics';

import { offerUndo } from '../callbacks/handle-undo';
import type IMenuContext from '../types/IMenuContext';

import { addPaginationRow, clampPage, editHtml, editHtmlMenu } from './menu-utils';

export const TRACKED_TOPICS_MENU_HTML =
  '<b>Tracked Topics</b>\n\nAdd or remove topics so you get notified of new replies.\n\n<code>* Topic with whitelisted users</code>';

async function getTopicInfo(topicId: number | null | undefined) {
  if (topicId == null) return undefined;
  return findPostByTrackedTopic(topicId);
}

async function trackedTopicInfoHtml(ctx: IMenuContext): Promise<string | null> {
  const topicId = ctx.session.selectedTrackedTopicId;
  const post = await getTopicInfo(topicId);
  if (!post || topicId == null) return null;
  const users = await findTrackedTopicUsers({
    telegram_id: String(ctx.chat.id),
    tracked_topic_id: topicId,
  });
  const usersMessage = users.reduce(
    (p, c, i) =>
      i === 0 ? `<pre>${escape(c.username)}</pre>` : `${p}, <pre>${escape(c.username)}</pre>`,
    '',
  );
  const formattedDate = format(new Date(post.date), 'Pp');

  return [
    '<b>Selected Topic:</b>',
    '',
    `🏷️ <b>Title:</b> ${escape(post.title)}`,
    `✍️ <b>Author:</b> ${escape(post.author)}`,
    `🕗 <b>Date:</b> ${formattedDate}`,
    '',
    `👤 <b>Whitelisted:</b> ${users.length ? usersMessage : 'Everyone'}`,
  ].join('\n');
}

export async function trackedTopicAuthorsHtml(ctx: IMenuContext): Promise<string | null> {
  const post = await getTopicInfo(ctx.session.selectedTrackedTopicId);
  if (!post) return null;
  const formattedDate = format(new Date(post.date), 'Pp');
  return [
    '<b>Selected Topic:</b>',
    '',
    `🏷️ <b>Title:</b> ${escape(post.title)}`,
    `✍️ <b>Author:</b> ${escape(post.author)}`,
    `🕗 <b>Date:</b> ${formattedDate}`,
    '',
    'If you add a user to your tracked topic, you will only get notified about his posts.',
  ].join('\n');
}

async function trackedTopicUserInfoHtml(ctx: IMenuContext): Promise<string | null> {
  const post = await getTopicInfo(ctx.session.selectedTrackedTopicId);
  const username = ctx.session.selectedTrackedTopicUser;
  if (!post || !username) return null;
  return `🏷️ <b>Topic:</b> ${escape(post.title)}\n\n👤 <b>User:</b> ${escape(username)}`;
}

const confirmRemoveTrackedTopicUser = new Menu<IMenuContext>('ttur')
  .text('Yes, do it!', async (ctx) => {
    const topicId = ctx.session.selectedTrackedTopicId;
    const username = ctx.session.selectedTrackedTopicUser;
    if (topicId == null || !username) {
      ctx.session.selectedTrackedTopicUser = null;
      await editHtmlMenu(ctx, TRACKED_TOPICS_MENU_HTML, trackedTopicsMenu);
      return;
    }

    const trackedTopicUser = await findTrackedTopicUsers({
      telegram_id: String(ctx.chat.id),
      tracked_topic_id: topicId,
      username,
    });
    const entry = trackedTopicUser[0];
    if (entry) {
      await deleteTrackedTopicUser(entry);
    }
    ctx.session.selectedTrackedTopicUser = null;
    const authorsHtml = await trackedTopicAuthorsHtml(ctx);
    await Promise.all([
      authorsHtml
        ? editHtmlMenu(ctx, authorsHtml, trackedTopicAuthorsMenu)
        : editHtmlMenu(ctx, TRACKED_TOPICS_MENU_HTML, trackedTopicsMenu),
      entry && offerUndo(ctx, { kind: 'topic_author', topic_id: topicId, username }, username),
    ]);
  })
  .row()
  .back('No, go back!', async (ctx) => {
    const html = await trackedTopicUserInfoHtml(ctx);
    if (!html) {
      ctx.session.selectedTrackedTopicUser = null;
      ctx.menu.nav('ttm');
      await editHtml(ctx, TRACKED_TOPICS_MENU_HTML);
      return;
    }
    await editHtml(ctx, html);
  });

const trackedTopicUsersInfoMenu = new Menu<IMenuContext>('ttui')
  .submenu('🗑️ Remove User', 'ttur', async (ctx) => {
    const username = ctx.session.selectedTrackedTopicUser;
    if (!username) {
      ctx.menu.nav('tta');
      const authorsHtml = await trackedTopicAuthorsHtml(ctx);
      await editHtml(ctx, authorsHtml ?? TRACKED_TOPICS_MENU_HTML);
      return;
    }
    await editHtml(ctx, `Are you sure you want to remove the user: <b>${escape(username)}</b>?`);
  })
  .row()
  .back('↩ Go Back', async (ctx) => {
    ctx.session.selectedTrackedTopicUser = null;
    const authorsHtml = await trackedTopicAuthorsHtml(ctx);
    if (!authorsHtml) {
      ctx.menu.nav('ttm');
      await editHtml(ctx, TRACKED_TOPICS_MENU_HTML);
      return;
    }
    await editHtml(ctx, authorsHtml);
  });

export const trackedTopicAuthorsMenu = new Menu<IMenuContext>('tta')
  .dynamic(async (ctx, range) => {
    const topicId = ctx.session.selectedTrackedTopicId;
    if (topicId == null) return;
    const users = await findTrackedTopicUsers({
      telegram_id: String(ctx.chat.id),
      tracked_topic_id: topicId,
    });
    const totalPages = Math.max(1, Math.ceil(users.length / 5));
    const page = clampPage(ctx.session.page, totalPages);
    ctx.session.page = page;

    for (const user of users.slice(page * 5, (page + 1) * 5)) {
      range
        .submenu({ text: user.username, payload: user.username }, 'ttui', async (menuCtx) => {
          menuCtx.session.selectedTrackedTopicUser = menuCtx.match;
          const html = await trackedTopicUserInfoHtml(menuCtx);
          if (!html) {
            menuCtx.session.selectedTrackedTopicUser = null;
            menuCtx.menu.nav('ttm');
            await editHtml(menuCtx, TRACKED_TOPICS_MENU_HTML);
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
    const topicId = ctx.session.selectedTrackedTopicId;
    if (topicId == null) {
      await editHtmlMenu(ctx, TRACKED_TOPICS_MENU_HTML, trackedTopicsMenu);
      return;
    }
    await ctx.conversation.enter('addTracking', 'topicAuthor', topicId);
  })
  .back('↩ Go Back', async (ctx) => {
    const html = await trackedTopicInfoHtml(ctx);
    if (!html) {
      ctx.session.selectedTrackedTopicId = null;
      ctx.menu.nav('ttm');
      await editHtml(ctx, TRACKED_TOPICS_MENU_HTML);
      return;
    }
    await editHtml(ctx, html);
  });

const confirmRemoveTrackedTopicMenu = new Menu<IMenuContext>('ttr')
  .text('Yes, do it!', async (ctx) => {
    const topicId = ctx.session.selectedTrackedTopicId;
    if (topicId == null) {
      await editHtmlMenu(ctx, TRACKED_TOPICS_MENU_HTML, trackedTopicsMenu);
      return;
    }
    const removed = await removeTrackedTopic(topicId, String(ctx.chat.id)).catch(() => null);
    ctx.session.selectedTrackedTopicId = null;
    await Promise.all([
      editHtmlMenu(ctx, TRACKED_TOPICS_MENU_HTML, trackedTopicsMenu),
      removed &&
        offerUndo(
          ctx,
          {
            kind: 'topic',
            topic_id: removed.topic_id,
            post_id: removed.post_id,
            authors: removed.authors,
          },
          removed.post?.title ?? String(removed.topic_id),
        ),
    ]);
  })
  .row()
  .back('No, go back!', async (ctx) => {
    const html = await trackedTopicInfoHtml(ctx);
    if (!html) {
      ctx.session.selectedTrackedTopicId = null;
      ctx.menu.nav('ttm');
      await editHtml(ctx, TRACKED_TOPICS_MENU_HTML);
      return;
    }
    await editHtml(ctx, html);
  });

const trackedTopicInfoMenu = new Menu<IMenuContext>('tti')
  .dynamic(async (ctx, range) => {
    const post = await getTopicInfo(ctx.session.selectedTrackedTopicId);
    if (!post) return;
    range
      .url(
        '🔗 Visit Topic',
        `https://bitcointalk.org/index.php?topic=${post.topic_id}.msg${post.post_id}#msg${post.post_id}`,
      )
      .row();
  })
  .submenu('👤 Whitelist Authors', 'tta', async (ctx) => {
    ctx.session.page = 0;
    const html = await trackedTopicAuthorsHtml(ctx);
    if (!html) {
      ctx.session.selectedTrackedTopicId = null;
      ctx.menu.nav('ttm');
      await editHtml(ctx, TRACKED_TOPICS_MENU_HTML);
      return;
    }
    await editHtml(ctx, html);
  })
  .row()
  .submenu('🗑️ Remove Topic', 'ttr', async (ctx) => {
    const post = await getTopicInfo(ctx.session.selectedTrackedTopicId);
    if (!post) {
      ctx.session.selectedTrackedTopicId = null;
      ctx.menu.nav('ttm');
      await editHtml(ctx, TRACKED_TOPICS_MENU_HTML);
      return;
    }
    await editHtml(
      ctx,
      `Are you sure you want to remove the tracked topic: <b>${escape(post.title)}</b>?`,
    );
  })
  .row()
  .back('↩ Go Back', async (ctx) => {
    ctx.session.selectedTrackedTopicId = null;
    await editHtml(ctx, TRACKED_TOPICS_MENU_HTML);
  });

const trackedTopicsMenu = new Menu<IMenuContext>('ttm')
  .dynamic(async (ctx, range) => {
    const trackedTopics = (await findTrackedTopicsByTelegramId(String(ctx.chat.id))).filter(
      (topic) => Boolean(topic.post),
    );
    const trackedTopicUsers = await findTrackedTopicUsers({
      telegram_id: String(ctx.chat.id),
    });
    const search = ctx.session.trackedTopicsSearch?.trim().toLowerCase() ?? '';
    const visibleTopics = search
      ? trackedTopics.filter(
          (topic) =>
            topic.post!.title.toLowerCase().includes(search) ||
            String(topic.topic_id).includes(search),
        )
      : trackedTopics;
    const userTopicsWithWhitelist = trackedTopicUsers.map(
      (trackedUser) => trackedUser.tracked_topic_id,
    );
    const totalPages = Math.max(1, Math.ceil(visibleTopics.length / 10));
    const page = clampPage(ctx.session.page, totalPages);
    ctx.session.page = page;

    if (!visibleTopics.length) {
      range.text(search ? 'No results' : 'No topics', (menuCtx) =>
        menuCtx.answerCallbackQuery(
          search ? `No topics match "${search}"` : 'No tracked topics yet',
        ),
      );
      range.row();
    }

    for (const choice of visibleTopics.slice(page * 10, (page + 1) * 10)) {
      const post = choice.post!;
      let title = userTopicsWithWhitelist.includes(choice.topic_id) ? '* ' : '';
      title += post.title.substring(0, 35);
      title += post.title.length >= 35 ? '...' : '';
      range
        .submenu({ text: title, payload: String(post.topic_id) }, 'tti', async (menuCtx) => {
          menuCtx.session.selectedTrackedTopicId = Number(menuCtx.match);
          const html = await trackedTopicInfoHtml(menuCtx);
          if (!html) {
            menuCtx.session.selectedTrackedTopicId = null;
            menuCtx.menu.nav('ttm');
            await editHtml(menuCtx, TRACKED_TOPICS_MENU_HTML);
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
  .dynamic(async (ctx, range) => {
    const trackedTopics = await findTrackedTopicsByTelegramId(String(ctx.chat.id));

    if (!trackedTopics.length) return;

    if (ctx.session.trackedTopicsSearch?.trim()) {
      range.text('❌ Clear search', (menuCtx) => {
        menuCtx.session.trackedTopicsSearch = null;
        menuCtx.session.page = 0;
        menuCtx.menu.update();
      });
      return;
    }

    range.text('🔎 Search', async (menuCtx) => {
      await menuCtx.conversation.enter('addTracking', 'topicSearch');
    });
  })
  .text('✨ Add new', async (ctx) => {
    await ctx.conversation.enter('addTracking', 'topic');
  })
  .back('↩ Go Back', async (ctx) => {
    await editHtml(ctx, '<b>Notify me about...</b>\n\nChoose what should trigger notifications.');
  });

trackedTopicsMenu.register(trackedTopicInfoMenu);
trackedTopicInfoMenu.register([trackedTopicAuthorsMenu, confirmRemoveTrackedTopicMenu]);
trackedTopicAuthorsMenu.register(trackedTopicUsersInfoMenu);
trackedTopicUsersInfoMenu.register(confirmRemoveTrackedTopicUser);

export default trackedTopicsMenu;
