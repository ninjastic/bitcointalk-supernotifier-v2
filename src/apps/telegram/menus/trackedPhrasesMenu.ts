import escape from 'escape-html';
import { Menu } from '@grammyjs/menu';
import { offerUndo } from '../callbacks/handle-undo';

import {
  findTrackedPhraseById,
  findTrackedPhrasesByTelegramId,
  removeTrackedPhrase,
} from '##/domain/tracking/tracked-phrases';

import type IMenuContext from '../types/IMenuContext';

import { addPaginationRow, clampPage, editHtml, editHtmlMenu } from './menu-utils';

export const TRACKED_PHRASES_MENU_HTML =
  '<b>Tracked Phrases</b>\n\nAdd or remove phrases so you get notified when they are mentioned.';

async function getPhrase(phraseId: string | null | undefined) {
  if (!phraseId) return undefined;
  return findTrackedPhraseById(phraseId);
}

async function trackedPhraseInfoHtml(ctx: IMenuContext): Promise<string | null> {
  const trackedPhrase = await getPhrase(ctx.session.selectedTrackedPhraseId);
  if (!trackedPhrase) return null;
  return `<b>Selected Phrase:</b>\n\n${escape(trackedPhrase.phrase)}`;
}

const confirmRemoveTrackedPhraseMenu = new Menu<IMenuContext>('tpr')
  .text('Yes, do it!', async (ctx) => {
    const phraseId = ctx.session.selectedTrackedPhraseId;
    if (!phraseId) {
      await editHtmlMenu(ctx, TRACKED_PHRASES_MENU_HTML, trackedPhrasesMenu);
      return;
    }
    const removed = await removeTrackedPhrase(phraseId, String(ctx.chat.id)).catch(() => null);
    ctx.session.selectedTrackedPhraseId = null;
    await Promise.all([
      editHtmlMenu(ctx, TRACKED_PHRASES_MENU_HTML, trackedPhrasesMenu),
      removed && offerUndo(ctx, { kind: 'phrase', phrase: removed.phrase }, removed.phrase),
    ]);
  })
  .row()
  .back('No, go back!', async (ctx) => {
    const html = await trackedPhraseInfoHtml(ctx);
    if (!html) {
      ctx.session.selectedTrackedPhraseId = null;
      ctx.menu.nav('tpm');
      await editHtml(ctx, TRACKED_PHRASES_MENU_HTML);
      return;
    }
    await editHtml(ctx, html);
  });

const trackedPhraseInfoMenu = new Menu<IMenuContext>('tpi')
  .submenu('🗑️ Remove Phrase', 'tpr', async (ctx) => {
    const trackedPhrase = await getPhrase(ctx.session.selectedTrackedPhraseId);
    if (!trackedPhrase) {
      ctx.session.selectedTrackedPhraseId = null;
      ctx.menu.nav('tpm');
      await editHtml(ctx, TRACKED_PHRASES_MENU_HTML);
      return;
    }
    await editHtml(
      ctx,
      `Are you sure you want to remove the tracked phrase: <b>${escape(trackedPhrase.phrase)}</b>?`,
    );
  })
  .row()
  .back('↩ Go Back', async (ctx) => {
    ctx.session.selectedTrackedPhraseId = null;
    await editHtml(ctx, TRACKED_PHRASES_MENU_HTML);
  });

const trackedPhrasesMenu = new Menu<IMenuContext>('tpm')
  .dynamic(async (ctx, range) => {
    const choices = await findTrackedPhrasesByTelegramId(String(ctx.chat.id));
    const totalPages = Math.max(1, Math.ceil(choices.length / 10));
    const page = clampPage(ctx.session.page, totalPages);
    ctx.session.page = page;

    for (const choice of choices.slice(page * 10, (page + 1) * 10)) {
      range
        .submenu({ text: choice.phrase, payload: choice.id }, 'tpi', async (menuCtx) => {
          menuCtx.session.selectedTrackedPhraseId = menuCtx.match;
          const html = await trackedPhraseInfoHtml(menuCtx);
          if (!html) {
            menuCtx.session.selectedTrackedPhraseId = null;
            menuCtx.menu.nav('tpm');
            await editHtml(menuCtx, TRACKED_PHRASES_MENU_HTML);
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
    await ctx.conversation.enter('addTracking', 'phrase');
  })
  .back('↩ Go Back', async (ctx) => {
    await editHtml(ctx, '<b>Notify me about...</b>\n\nChoose what should trigger notifications.');
  });

trackedPhrasesMenu.register(trackedPhraseInfoMenu);
trackedPhraseInfoMenu.register(confirmRemoveTrackedPhraseMenu);

export default trackedPhrasesMenu;
