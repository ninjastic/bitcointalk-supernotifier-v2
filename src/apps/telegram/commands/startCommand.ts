import escape from 'escape-html';
import { type Bot, type CommandContext, InlineKeyboard } from 'grammy';

import {
  createUser,
  findOneUser,
  findUserByTelegramId,
  updateUserByTelegramId,
} from '##/domain/users/users';

import type IMenuContext from '../types/IMenuContext';

import { mainMenu } from '../menus/mainMenu';
import { editHtmlMenu, mainMenuHtml, replyHtmlMenu } from '../menus/menu-utils';

export function handleStartCallbacks(bot: Bot<IMenuContext>): void {
  bot.callbackQuery('start:menu', async (ctx) => {
    if (ctx.chat.type !== 'private') {
      await ctx.answerCallbackQuery('Not available here');
      return;
    }
    await ctx.answerCallbackQuery();
    try {
      await editHtmlMenu(ctx, mainMenuHtml(ctx), mainMenu);
    } catch {
      await replyHtmlMenu(ctx, mainMenuHtml(ctx), mainMenu);
    }
  });

  bot.callbackQuery('start:setup', async (ctx) => {
    if (ctx.chat.type !== 'private') {
      await ctx.answerCallbackQuery('Not available here');
      return;
    }
    await ctx.answerCallbackQuery();
    await ctx.deleteMessage().catch(() => {});
    await ctx.conversation.enter('setup', { overwrite: true });
  });
}

async function startCommand(ctx: CommandContext<IMenuContext>): Promise<void> {
  if (ctx.msg.chat.type === 'private') {
    ctx.session.isGroup = false;
    const existing = await findUserByTelegramId(String(ctx.chat.id));

    if (existing && !existing.is_group && existing.username && existing.user_id) {
      if (existing.blocked) {
        await updateUserByTelegramId(existing.telegram_id, { blocked: false });
      }
      ctx.session.username = existing.username;
      ctx.session.userId = existing.user_id;
      ctx.session.mentions = existing.enable_mentions;
      ctx.session.merits = existing.enable_merits;
      ctx.session.modlogs = existing.enable_modlogs;
      ctx.session.track_topics = existing.enable_auto_track_topics;
      ctx.session.onlyDirectMentions = existing.enable_only_direct_mentions;
      ctx.session.ignoreNestedQuotes = existing.enable_ignore_nested_quotes;
      ctx.session.newNotifications = existing.enable_new_notifications;
      ctx.session.alternative_usernames = existing.alternative_usernames;
      ctx.session.isGroup = false;

      const keyboard = new InlineKeyboard()
        .text('📋 Open Menu', 'start:menu')
        .text('⚙️ Re-run Setup', 'start:setup');

      await ctx.reply(
        `Welcome back, <b>${escape(existing.username)}</b> (UID <code>${existing.user_id}</code>)!\n\nYour current settings were kept.`,
        {
          parse_mode: 'HTML',
          reply_markup: keyboard,
        },
      );
      return;
    }

    await ctx.reply('Hello! Welcome to the BitcoinTalk SuperNotifier V2!');
    await ctx.conversation.enter('setup', { overwrite: true });
  }

  if (ctx.msg.chat.type === 'group' || ctx.msg.chat.type === 'supergroup') {
    const user = await ctx.api.getChatMember(ctx.chat.id, ctx.from!.id);
    if (user.status !== 'creator' && user.status !== 'administrator') {
      return;
    }

    ctx.session.isGroup = true;
    let group = await findOneUser({ telegram_id: String(ctx.chat.id), is_group: true });

    if (group) {
      await updateUserByTelegramId(group.telegram_id, { blocked: false });
    } else {
      group = await createUser({
        enable_mentions: false,
        enable_ignore_nested_quotes: false,
        enable_new_notifications: false,
        enable_merits: false,
        blocked: false,
        telegram_id: String(ctx.chat.id),
        username: null,
        user_id: null,
        alternative_usernames: [],
        language: 'en',
        is_group: true,
      });
      await ctx.reply('Group initiated!');
    }

    await replyHtmlMenu(ctx, mainMenuHtml(ctx), mainMenu);
  }
}

export default startCommand;
