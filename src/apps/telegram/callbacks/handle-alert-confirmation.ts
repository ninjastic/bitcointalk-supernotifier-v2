import type IMenuContext from '##/apps/telegram/types/IMenuContext';
import type { Api, Bot, RawApi } from 'grammy';

import { getTelegramBot } from '##/apps/telegram/bot';
import { sendGlobalNotification } from '##/apps/telegram/notifications/send-global-notification';
import { cache } from '##/platform/cache/cache';

import { isAdmin } from '../utils';

export function pendingAlertKey(id: string): string {
  return `globalNotificationPending:${id}`;
}

export function handleAlertConfirmation(bot: Bot<IMenuContext, Api<RawApi>>): void {
  bot.callbackQuery(/^alert-confirm:(send|cancel):(.+)$/, async (ctx) => {
    if (!isAdmin(ctx)) {
      await ctx.answerCallbackQuery('Not allowed');
      return;
    }

    const [, action, id] = ctx.match;
    const key = pendingAlertKey(id);

    if (action === 'cancel') {
      await cache.invalidate(key);
      await ctx.answerCallbackQuery('Cancelled');
      await ctx.editMessageText('Global notification cancelled.');
      return;
    }

    const message = await cache.recover<string>(key);

    if (!message) {
      await ctx.answerCallbackQuery('This confirmation expired.');
      await ctx.editMessageText('This global notification confirmation expired.');
      return;
    }

    await cache.invalidate(key);
    await ctx.answerCallbackQuery('Sending...');
    await ctx.editMessageText('Sending global notification...');

    await sendGlobalNotification(getTelegramBot(), message).catch(async () => {
      await ctx.reply('Something went wrong.');
    });
  });
}
