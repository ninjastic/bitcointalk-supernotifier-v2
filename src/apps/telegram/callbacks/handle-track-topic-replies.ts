import type IMenuContext from '##/apps/telegram/types/IMenuContext';
import type { Bot } from 'grammy';

import { addTrackedTopic } from '##/domain/tracking/tracked-topics';
import { cache } from '##/platform/cache/cache';
import logger from '##/platform/logger';

import { isNotModifiedError } from '../utils';

interface TrackingRequest {
  telegram_id: string;
  topic_id: number;
}

export function trackingRequestKey(chatId: string, messageId: number) {
  return `autoTrackTopic:${chatId}:${messageId}`;
}

export function handleTrackTopicRepliesMenu(bot: Bot<IMenuContext>) {
  bot.callbackQuery('tracked-tt', (ctx) =>
    ctx.answerCallbackQuery('Manage tracked topics in /menu.'),
  );

  bot.callbackQuery('add-tt', async (ctx) => {
    const message = ctx.callbackQuery.message;
    const chatId = String(ctx.chat.id);
    let request: TrackingRequest | null;
    try {
      request =
        message &&
        ((await cache.recover<TrackingRequest>(trackingRequestKey(chatId, message.message_id))) ??
          // Requests sent before chat-scoped keys were introduced.
          (await cache.recover<TrackingRequest>(`autoTrackTopic:${message.message_id}`)));
    } catch (error) {
      logger.warn({ error, chatId }, 'Could not load tracking request');
      await ctx.answerCallbackQuery({
        text: 'Could not load this request. Tap again to retry.',
        show_alert: true,
      });
      return;
    }

    if (!request || String(request.telegram_id) !== chatId || !request.topic_id) {
      await ctx.answerCallbackQuery({
        text: 'This tracking request expired. Use /menu to add the topic by URL.',
        show_alert: true,
      });
      return;
    }

    await ctx.answerCallbackQuery('Tracking topic…');
    try {
      await addTrackedTopic(request.topic_id, chatId);
    } catch (error) {
      logger.error({ error, chatId }, 'Failed to track topic');
      await ctx.reply('Could not track this topic. Tap the tracking button to try again.');
      return;
    }

    const tracked = { text: '✓ Tracking', callback_data: 'tracked-tt' };
    try {
      await ctx.editMessageReplyMarkup({ reply_markup: { inline_keyboard: [[tracked]] } });
    } catch (error) {
      if (isNotModifiedError(error)) return;
      logger.warn({ error, chatId }, 'Could not update tracking button');
      await ctx.reply(`Now tracking topic #${request.topic_id}. Manage tracked topics in /menu.`);
    }
  });
}
