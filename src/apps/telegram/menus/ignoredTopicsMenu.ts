import escape from 'escape-html';
import { Menu } from '@grammyjs/menu';
import { format } from 'date-fns';

import { getPost } from '##/domain/posts/posts';
import {
  getIgnoredTopicsByTelegramIdCached,
  removeIgnoredTopic,
} from '##/domain/tracking/ignored-topics';

import { offerUndo } from '../callbacks/handle-undo';
import type IMenuContext from '../types/IMenuContext';

import { addPaginationRow, clampPage, editHtml, editHtmlMenu } from './menu-utils';

export const IGNORED_TOPICS_MENU_HTML =
  "<b>Ignored Topics</b>\n\nAdd or remove ignored topics so you don't get notifications from them.";

async function getPostInfo(postId: number | null | undefined) {
  if (postId == null) return undefined;
  return getPost({ postId, shouldCache: true, shouldScrape: false });
}

async function ignoredTopicInfoHtml(ctx: IMenuContext): Promise<string | null> {
  const post = await getPostInfo(ctx.session.selectedIgnoredTopicPostId);
  if (!post) return null;
  const formattedDate = format(new Date(post.date), 'Pp');
  return `<b>Ignored Topic:</b>\n\n🏷️ <b>Title:</b> ${escape(post.title)}\n✍️ <b>Author:</b> ${escape(post.author)}\n🕗 <b>Date:</b> ${formattedDate}\n`;
}

const confirmRemoveIgnoredTopicMenu = new Menu<IMenuContext>('itr')
  .text('Yes, do it!', async (ctx) => {
    const postId = ctx.session.selectedIgnoredTopicPostId;
    if (postId == null) {
      await editHtmlMenu(ctx, IGNORED_TOPICS_MENU_HTML, ignoredTopicsMenu);
      return;
    }
    const removed = await removeIgnoredTopic(postId, String(ctx.chat.id)).catch(() => null);
    ctx.session.selectedIgnoredTopicPostId = null;
    await Promise.all([
      editHtmlMenu(ctx, IGNORED_TOPICS_MENU_HTML, ignoredTopicsMenu),
      removed &&
        offerUndo(
          ctx,
          { kind: 'ignored_topic', topic_id: removed.topic_id },
          removed.post?.title ?? String(removed.topic_id),
        ),
    ]);
  })
  .row()
  .back('No, go back!', async (ctx) => {
    const html = await ignoredTopicInfoHtml(ctx);
    if (!html) {
      ctx.session.selectedIgnoredTopicPostId = null;
      ctx.menu.nav('itm');
      await editHtml(ctx, IGNORED_TOPICS_MENU_HTML);
      return;
    }
    await editHtml(ctx, html);
  });

const ignoredTopicsMenuInfoMenu = new Menu<IMenuContext>('iti')
  .submenu('🚫 Stop Ignoring', 'itr', async (ctx) => {
    const post = await getPostInfo(ctx.session.selectedIgnoredTopicPostId);
    if (!post) {
      ctx.session.selectedIgnoredTopicPostId = null;
      ctx.menu.nav('itm');
      await editHtml(ctx, IGNORED_TOPICS_MENU_HTML);
      return;
    }
    await editHtml(
      ctx,
      `Are you sure you want to stop ignoring the topic: <b>${escape(post.title)}</b>?`,
    );
  })
  .row()
  .back('↩ Go Back', async (ctx) => {
    ctx.session.selectedIgnoredTopicPostId = null;
    await editHtml(ctx, IGNORED_TOPICS_MENU_HTML);
  });

const ignoredTopicsMenu = new Menu<IMenuContext>('itm')
  .dynamic(async (ctx, range) => {
    const ignoredTopics = (await getIgnoredTopicsByTelegramIdCached(String(ctx.chat.id))).filter(
      (choice) => Boolean(choice.post),
    );
    const totalPages = Math.max(1, Math.ceil(ignoredTopics.length / 10));
    const page = clampPage(ctx.session.page, totalPages);
    ctx.session.page = page;

    for (const choice of ignoredTopics.slice(page * 10, (page + 1) * 10)) {
      const post = choice.post!;
      let title = post.title.substring(0, 35);
      title += post.title.length >= 35 ? '...' : '';
      range
        .submenu({ text: title, payload: String(post.post_id) }, 'iti', async (menuCtx) => {
          menuCtx.session.selectedIgnoredTopicPostId = Number(menuCtx.match);
          const html = await ignoredTopicInfoHtml(menuCtx);
          if (!html) {
            menuCtx.session.selectedIgnoredTopicPostId = null;
            menuCtx.menu.nav('itm');
            await editHtml(menuCtx, IGNORED_TOPICS_MENU_HTML);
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
    await ctx.conversation.enter('addTracking', 'ignoredTopic');
  })
  .back('↩ Go Back', async (ctx) => {
    await editHtml(ctx, "<b>Don't notify me about...</b>\n\nChoose what should be ignored.");
  });

ignoredTopicsMenu.register(ignoredTopicsMenuInfoMenu);
ignoredTopicsMenuInfoMenu.register(confirmRemoveIgnoredTopicMenu);

export default ignoredTopicsMenu;
