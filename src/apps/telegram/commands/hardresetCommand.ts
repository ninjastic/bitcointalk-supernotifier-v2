import type { CommandContext } from 'grammy';

import { Menu } from '@grammyjs/menu';

import { hardResetUser } from '##/domain/users/hard-reset';
import { cache } from '##/platform/cache/cache';
import logger from '##/platform/logger';

import type IMenuContext from '../types/IMenuContext';

import { initialSession } from '../bot';

export const hardResetConfirmInlineMenu = new Menu<IMenuContext>('hr')
  .text('Yes, I want to delete everything', async (ctx) => {
    const telegramId = String(ctx.chat!.id);

    if (ctx.msg!.chat.type === 'group') {
      const user = await ctx.api.getChatMember(ctx.chat!.id, ctx.from!.id);
      if (user.status !== 'creator' && user.status !== 'administrator') {
        return;
      }
    }

    logger.info({ telegramId }, 'Hard reset command executed');

    await hardResetUser(telegramId);

    ctx.session = initialSession();
    await Promise.all([
      ctx.conversation.exitAll(),
      cache.invalidateByPrefix(`telegramUndo:${telegramId}:*`),
      cache.invalidateByPrefix(`autoTrackTopic:${telegramId}:*`),
    ]);

    await ctx.deleteMessage().catch(() => {});
    await ctx.reply('Your account data has been cleared. Send /start to set up the bot again.');
  })
  .row()
  .text("No, I don't want", (ctx) => ctx.deleteMessage());

async function hardresetCommand(ctx: CommandContext<IMenuContext>): Promise<void> {
  if (ctx.msg.chat.type === 'group') {
    const user = await ctx.api.getChatMember(ctx.chat.id, ctx.from!.id);
    if (user.status !== 'creator' && user.status !== 'administrator') {
      return;
    }
  }

  await ctx.reply(
    'Are you sure you want to hard reset your account?\n\nThis will revoke your API keys, clear your forum identity and alternative usernames, delete all tracking and ignore lists, advanced rules and notification history, and reset your settings and session.',
    { reply_markup: hardResetConfirmInlineMenu, parse_mode: 'HTML' },
  );
}

export default hardresetCommand;
