import escape from 'escape-html';
import { Menu } from '@grammyjs/menu';

import {
  updateUserByTelegramId,
  findUserByTelegramId,
  MAX_ALTERNATIVE_USERNAMES,
  removeUserAlternativeUsername,
} from '##/domain/users/users';

import type IMenuContext from '../types/IMenuContext';

import { editHtml, editHtmlMenu } from './menu-utils';
import { isNotModifiedError } from '../utils';

const SETTINGS_HTML = '<b>Notification settings</b>\n\nManage global notification preferences.';
const DEFAULT_POST_LENGTH = 150;
const DEFAULT_MIN_POSTS = 1;

async function getPostLength(chatId: string): Promise<number> {
  return (await findUserByTelegramId(chatId))?.post_length ?? DEFAULT_POST_LENGTH;
}

async function getMinPosts(chatId: string): Promise<number> {
  return (await findUserByTelegramId(chatId))?.min_tracked_board_posts ?? DEFAULT_MIN_POSTS;
}

export async function previewLengthMenuHtml(ctx: IMenuContext): Promise<string> {
  const current = await getPostLength(String(ctx.chat.id));
  return [
    '<b>Preview length</b>',
    '',
    'Maximum characters shown in post previews (0 hides preview text).',
    `Current: <b>${current}</b>`,
  ].join('\n');
}

export async function minPostsMenuHtml(ctx: IMenuContext): Promise<string> {
  const current = await getMinPosts(String(ctx.chat.id));
  return [
    '<b>Min author posts</b>',
    '',
    'Minimum post count an author needs to trigger tracked board notifications. Useful for blocking notifications from new spam accounts.',
    `Current: <b>${current}</b>`,
  ].join('\n');
}

export async function altUsernamesMenuHtml(ctx: IMenuContext): Promise<string> {
  const user = await findUserByTelegramId(String(ctx.chat.id));
  if (!user) {
    return '<b>Alternative usernames</b>\n\nRun /start before managing alternative usernames.';
  }
  const aliases = user.alternative_usernames ?? [];
  const list = aliases.length
    ? aliases.map((alias) => `• <code>${escape(alias)}</code>`).join('\n')
    : '<i>None</i>';
  return [
    '<b>Alternative usernames</b>',
    '',
    `Add aliases that will trigger mention notifications when someone mentions them (${aliases.length}/${MAX_ALTERNATIVE_USERNAMES}):`,
    list,
  ].join('\n');
}

async function setPresetLength(ctx: IMenuContext, value: number) {
  const chatId = String(ctx.chat.id);
  const user = await findUserByTelegramId(chatId);
  if (!user) {
    await ctx.answerCallbackQuery('Run /start before changing preferences.');
    return;
  }
  const current = user.post_length;
  await updateUserByTelegramId(chatId, { post_length: value });
  await editHtmlMenu(ctx, await previewLengthMenuHtml(ctx), previewLengthMenu).catch((error) => {
    if (!isNotModifiedError(error)) throw error;
  });
  await ctx.answerCallbackQuery(
    current === value ? `Already set to ${value}` : `Preview length set to ${value}`,
  );
}

async function setPresetMinPosts(ctx: IMenuContext, value: number) {
  const chatId = String(ctx.chat.id);
  const user = await findUserByTelegramId(chatId);
  if (!user) {
    await ctx.answerCallbackQuery('Run /start before changing preferences.');
    return;
  }
  const current = user.min_tracked_board_posts;
  await updateUserByTelegramId(chatId, { min_tracked_board_posts: value });
  await editHtmlMenu(ctx, await minPostsMenuHtml(ctx), minPostsMenu).catch((error) => {
    if (!isNotModifiedError(error)) throw error;
  });
  await ctx.answerCallbackQuery(
    current === value ? `Already set to ${value}` : `Min author posts set to ${value}`,
  );
}

export const previewLengthMenu = new Menu<IMenuContext>('plm', { autoAnswer: false })
  .dynamic(async (ctx, range) => {
    const current = await getPostLength(String(ctx.chat.id));
    for (const preset of [0, 150, 300]) {
      range.text(
        { text: current === preset ? `✅ ${preset}` : String(preset), payload: String(preset) },
        (menuCtx) => setPresetLength(menuCtx, preset),
      );
    }
    range.row();
    for (const preset of [600, 1000]) {
      range.text(
        { text: current === preset ? `✅ ${preset}` : String(preset), payload: String(preset) },
        (menuCtx) => setPresetLength(menuCtx, preset),
      );
    }
    range.row();
  })
  .text('✏️ Custom', async (ctx) => {
    await ctx.answerCallbackQuery();
    await ctx.conversation.enter('editPreference', 'postLength');
  })
  .back('↩ Go Back', async (ctx) => {
    await ctx.answerCallbackQuery();
    await editHtml(ctx, SETTINGS_HTML);
  });

export const minPostsMenu = new Menu<IMenuContext>('mpm', { autoAnswer: false })
  .dynamic(async (ctx, range) => {
    const current = await getMinPosts(String(ctx.chat.id));
    for (const preset of [0, 1, 10]) {
      range.text(
        { text: current === preset ? `✅ ${preset}` : String(preset), payload: String(preset) },
        (menuCtx) => setPresetMinPosts(menuCtx, preset),
      );
    }
    range.row();
    for (const preset of [50, 100]) {
      range.text(
        { text: current === preset ? `✅ ${preset}` : String(preset), payload: String(preset) },
        (menuCtx) => setPresetMinPosts(menuCtx, preset),
      );
    }
    range.row();
  })
  .text('✏️ Custom', async (ctx) => {
    await ctx.answerCallbackQuery();
    await ctx.conversation.enter('editPreference', 'minPosts');
  })
  .back('↩ Go Back', async (ctx) => {
    await ctx.answerCallbackQuery();
    await editHtml(ctx, SETTINGS_HTML);
  });

export const altUsernamesMenu = new Menu<IMenuContext>('aum', { autoAnswer: false })
  .dynamic(async (ctx, range) => {
    const chatId = String(ctx.chat.id);
    const user = await findUserByTelegramId(chatId);
    if (!user) return;
    const aliases = user.alternative_usernames ?? [];

    aliases.forEach((alias, index) => {
      range
        .text({ text: `🗑️ ${alias}`, payload: String(index) }, async (menuCtx) => {
          const latestUser = await findUserByTelegramId(chatId);
          const target = latestUser?.alternative_usernames?.[Number(menuCtx.match)];
          if (!target) {
            await menuCtx.answerCallbackQuery('Alias no longer available.');
            await editHtmlMenu(
              menuCtx,
              await altUsernamesMenuHtml(menuCtx),
              altUsernamesMenu,
            ).catch((error) => {
              if (!isNotModifiedError(error)) throw error;
            });
            return;
          }
          const result = await removeUserAlternativeUsername(chatId, target);
          menuCtx.session.alternative_usernames = result.usernames;
          await editHtmlMenu(menuCtx, await altUsernamesMenuHtml(menuCtx), altUsernamesMenu).catch(
            (error) => {
              if (!isNotModifiedError(error)) throw error;
            },
          );
          await menuCtx.answerCallbackQuery(
            result.removed ? `Removed ${target}` : 'Already removed',
          );
        })
        .row();
    });

    if (aliases.length < MAX_ALTERNATIVE_USERNAMES) {
      range
        .text('✨ Add alias', async (menuCtx) => {
          await menuCtx.answerCallbackQuery();
          await menuCtx.conversation.enter('editPreference', 'altUsername');
        })
        .row();
    }
  })
  .back('↩ Go Back', async (ctx) => {
    await ctx.answerCallbackQuery();
    await editHtml(ctx, SETTINGS_HTML);
  });
