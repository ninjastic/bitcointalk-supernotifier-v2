import type TelegramBot from '##/apps/telegram/bot';

import { checkBotNotificationError } from '##/apps/telegram/send';
import { findAllUsers } from '##/domain/users/users';
import { ADMIN_TELEGRAM_ID } from '##/platform/config/constants';
import logger from '##/platform/logger';
import { randomUUID } from 'node:crypto';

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
  let succeeded = 0;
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
      await bot.instance.api.sendMessage(user.telegram_id, message, {
        parse_mode: 'HTML',
        reply_markup: { remove_keyboard: true },
      });
      logger.info({ telegram_id: user.telegram_id, message }, 'Global notification was sent');
      succeeded += 1;
    } catch (error) {
      failed += 1;
      await checkBotNotificationError(error, user.telegram_id, { message });
    }
  }

  const id = randomUUID();

  await bot.instance.api.sendMessage(
    ADMIN_TELEGRAM_ID,
    `The messages were sent!\n\nID: ${id}\n\n<b>${succeeded}/${unblockedUsers.length} succeeded (${failed} failed)</b>`,
    { parse_mode: 'HTML' },
  );

  return {
    id,
    total: unblockedUsers.length,
    succeeded,
    failed,
  };
}
