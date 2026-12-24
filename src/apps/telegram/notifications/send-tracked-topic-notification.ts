import type TelegramBot from '##/apps/telegram/bot';
import type { Post } from '##/platform/db/types';

import { buildTrackedTopicNotificationMessage } from '##/apps/telegram/messages/notificationMessages';
import { type DeliveryJob, sendRichTelegramMessage } from '##/apps/telegram/send';
import {
  createNotification,
  notificationDedupeKey,
  NotificationType,
} from '##/domain/notifications/notifications';
import logger from '##/platform/logger';

import { filterPostContent } from './filter-post-content';

export async function sendTrackedTopicNotification({
  bot,
  job,
  postLength = 150,
  telegramId,
  post,
}: {
  bot: TelegramBot;
  job?: DeliveryJob;
  postLength?: number;
  telegramId: string;
  post: Post;
}): Promise<boolean> {
  const { post_id: postId } = post;

  const message = buildTrackedTopicNotificationMessage(
    post,
    filterPostContent(post.content),
    postLength,
    telegramId,
  );

  const sentMessage = await sendRichTelegramMessage(bot, telegramId, message, job);

  logger.info(
    { telegram_id: telegramId, post_id: postId, message },
    'Tracked Topic notification was sent',
  );
  await createNotification({
    id: sentMessage.notificationId,
    dedupe_key: notificationDedupeKey.post(telegramId, postId),
    type: NotificationType.TRACKED_TOPIC,
    telegram_id: telegramId,
    metadata: { telegram_message_id: sentMessage.message_id, post_id: postId },
  });

  return true;
}
