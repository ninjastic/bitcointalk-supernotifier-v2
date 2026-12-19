import type TelegramBot from '##/apps/telegram/bot';
import type { ModLog } from '##/platform/db/types';

import {
  buildSigBanNotificationMessage,
  buildSigBanRemovedNotificationMessage,
} from '##/apps/telegram/messages/notificationMessages';
import { type DeliveryJob, sendRichTelegramMessage } from '##/apps/telegram/send';
import { setModLogNotified } from '##/domain/modlog/modlog';
import { createNotification, NotificationType } from '##/domain/notifications/notifications';
import logger from '##/platform/logger';

export async function sendSigBanNotification({
  bot,
  job,
  telegramId,
  modLog,
}: {
  bot: TelegramBot;
  job?: DeliveryJob;
  telegramId: string;
  modLog: ModLog;
}): Promise<boolean> {
  const message =
    modLog.type === 'sig_ban_removed'
      ? buildSigBanRemovedNotificationMessage(telegramId)
      : buildSigBanNotificationMessage(modLog, telegramId);

  const sentMessage = await sendRichTelegramMessage(bot, telegramId, message, job);

  logger.info(
    { telegram_id: telegramId, user_id: modLog.user_id, message },
    'SigBan notification was sent',
  );
  await setModLogNotified(modLog.id, telegramId);

  if (modLog.type === 'sig_ban_removed') {
    await createNotification({
      id: sentMessage.notificationId,
      type: NotificationType.SIG_BAN_REMOVED,
      telegram_id: telegramId,
      metadata: { user_id: modLog.user_id },
    });
  } else {
    await createNotification({
      id: sentMessage.notificationId,
      type: NotificationType.SIG_BAN,
      telegram_id: telegramId,
      metadata: { user_id: modLog.user_id },
    });
  }

  return true;
}
