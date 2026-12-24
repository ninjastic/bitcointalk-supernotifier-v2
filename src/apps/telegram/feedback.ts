import type { Conversation } from '@grammyjs/conversations';
import type { Api } from 'grammy';
import { getTelegramQueue } from '##/platform/queues/telegram';
import type { InlineKeyboardMarkup } from 'grammy/types';
import type IMenuContext from './types/IMenuContext';

export const FEEDBACK_SECONDS = 30;

export async function replyTemporarily(
  ctx: IMenuContext,
  text: string,
  keyboard?: InlineKeyboardMarkup,
  seconds = FEEDBACK_SECONDS,
) {
  const { chat, message_id } = await ctx.reply(text, {
    disable_notification: true,
    reply_markup: keyboard,
    message_thread_id: ctx.msg?.message_thread_id,
  });
  await scheduleDeletion(chat.id, message_id, seconds);
}

export async function scheduleDeletion(
  chatId: number,
  messageId: number,
  seconds = FEEDBACK_SECONDS,
) {
  await getTelegramQueue().add(
    'deleteFeedback',
    { chatId, messageId },
    {
      delay: seconds * 1000,
      removeOnComplete: true,
    },
  );
}

export async function deleteFeedback(api: Api, chatId: number, messageId: number) {
  try {
    await api.deleteMessage(chatId, messageId);
  } catch (error) {
    // Undo removes its confirmation immediately.
    if (!/message to delete not found/i.test(error.description ?? '')) throw error;
  }
}

// Send and enqueue cleanup only once across conversation replays.
export function temporaryHint(
  conversation: Conversation<IMenuContext, IMenuContext>,
  text: string,
) {
  return conversation.external((ctx) => replyTemporarily(ctx, text));
}
