import type TelegramBot from '##/apps/telegram/bot';
import type { ModLog, Post } from '##/platform/db/types';

import { buildRemovedTopicNotificationMessage } from '##/apps/telegram/messages/notificationMessages';
import { type DeliveryJob, sendRichTelegramMessage } from '##/apps/telegram/send';
import { setModLogNotified } from '##/domain/modlog/modlog';
import { createNotification, NotificationType } from '##/domain/notifications/notifications';
import logger from '##/platform/logger';

export async function sendRemovedTopicNotification({
  bot,
  job,
  telegramId,
  modLog,
  posts,
}: {
  bot: TelegramBot;
  job?: DeliveryJob;
  telegramId: string;
  posts: Pick<Post, 'title'>[];
  modLog: ModLog;
}): Promise<boolean> {
  const message = buildRemovedTopicNotificationMessage(posts, modLog, telegramId);

  const sentMessage = await sendRichTelegramMessage(bot, telegramId, message, job);

  logger.info(
    { telegram_id: telegramId, topic_id: modLog.topic_id, message },
    'Removed Topic notification was sent',
  );
  await setModLogNotified(modLog.id, telegramId);
  await createNotification({
    id: sentMessage.notificationId,
    type: NotificationType.REMOVE_TOPIC,
    telegram_id: telegramId,
    metadata: {
      user_id: modLog.user_id,
      topic_id: modLog.topic_id ?? 0,
      posts_removed_count: posts.length,
    },
  });

  return true;
}
