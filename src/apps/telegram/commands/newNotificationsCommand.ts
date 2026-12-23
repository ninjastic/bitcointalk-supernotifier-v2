import { replyTemporarily } from '../feedback';
import type { CommandContext } from 'grammy';

import { findUserByTelegramId, updateUserByTelegramId } from '##/domain/users/users';

import type IMenuContext from '../types/IMenuContext';

function parseNewNotificationsMode(
  input: string | RegExpMatchArray | undefined,
): boolean | null | undefined {
  const value = String(input || '')
    .trim()
    .toLowerCase();

  if (!value) return undefined;
  if (value === 'on') return true;
  if (value === 'off') return false;

  return null;
}

async function newNotificationsCommand(ctx: CommandContext<IMenuContext>): Promise<void> {
  if (ctx.msg.chat.type === 'group') {
    const user = await ctx.api.getChatMember(ctx.chat.id, ctx.from!.id);
    if (user.status !== 'creator' && user.status !== 'administrator') {
      return;
    }
  }

  const telegramId = String(ctx.chat.id);
  const user = await findUserByTelegramId(telegramId);

  if (!user) {
    await ctx.reply('Run /start before changing notification format.');
    return;
  }

  const explicitMode = parseNewNotificationsMode(ctx.match);
  if (explicitMode === null) {
    await replyTemporarily(
      ctx,
      'Usage: /newnotifications, /newnotifications on, or /newnotifications off',
    );
    return;
  }

  const enableNewNotifications = explicitMode ?? !user.enable_new_notifications;
  await updateUserByTelegramId(telegramId, { enable_new_notifications: enableNewNotifications });
  ctx.session.newNotifications = enableNewNotifications;

  const format = enableNewNotifications ? 'new rich HTML' : 'legacy Telegram HTML';
  await ctx.reply(`Done! Notifications will now use ${format}.`);
}

export default newNotificationsCommand;
