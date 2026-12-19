import type TelegramBot from '##/apps/telegram/bot';

import { checkBotNotificationError } from '##/apps/telegram/send';
import { findAllUsers } from '##/domain/users/users';
import { ADMIN_TELEGRAM_ID } from '##/platform/config/constants';
import { cache } from '##/platform/cache/cache';
import logger from '##/platform/logger';
import { randomUUID } from 'node:crypto';

interface MessageSent {
  telegramId: string;
  messageId: number;
}

export interface GlobalNotificationResult {
  id: string;
  total: number;
  succeeded: number;
  failed: number;
}

const SEND_DELAY_MS = 150;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export async function sendGlobalNotification(
  bot: TelegramBot,
  message: string,
): Promise<GlobalNotificationResult> {
  const unblockedUsers = await findAllUsers(true);
  const messageIds: MessageSent[] = [];
  let failed = 0;

  await bot.instance.api.sendMessage(
    ADMIN_TELEGRAM_ID,
    `Starting to send the messages to ${unblockedUsers.length} users...`,
  );

  for (const [index, user] of unblockedUsers.entries()) {
    if (index > 0) {
      await delay(SEND_DELAY_MS);
    }

    try {
      const sent = await bot.instance.api.sendMessage(user.telegram_id, message, {
        parse_mode: 'HTML',
        reply_markup: { remove_keyboard: true },
      });
      logger.info({ telegram_id: user.telegram_id, message }, 'Global notification was sent');
      messageIds.push({ telegramId: String(sent.chat.id), messageId: sent.message_id });
    } catch (error) {
      failed += 1;
      await checkBotNotificationError(error, user.telegram_id, { message });
    }
  }

  const id = randomUUID();
  await cache.save(`globalNotificationMessages:${id}`, messageIds, 'EX', 300);

  await bot.instance.api.sendMessage(
    ADMIN_TELEGRAM_ID,
    `The messages were sent!\n\nID: ${id}\n\n<b>${messageIds.length}/${unblockedUsers.length} succeeded (${failed} failed)</b>`,
    { parse_mode: 'HTML' },
  );

  return {
    id,
    total: unblockedUsers.length,
    succeeded: messageIds.length,
    failed,
  };
}
