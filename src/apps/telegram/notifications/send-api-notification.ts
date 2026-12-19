import type TelegramBot from '##/apps/telegram/bot';

import { type DeliveryJob, sendRichTelegramMessage } from '##/apps/telegram/send';
import logger from '##/platform/logger';

export async function sendApiNotification({
  bot,
  job,
  telegramId,
  message,
}: {
  bot: TelegramBot;
  job?: DeliveryJob;
  telegramId: string;
  message: string;
}): Promise<boolean> {
  await sendRichTelegramMessage(bot, telegramId, message, job);
  logger.info({ telegramId, message }, 'API notification was sent');
  return true;
}
