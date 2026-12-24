import type TelegramBot from '##/apps/telegram/bot';
import type { Post } from '##/platform/db/types';

import { buildTrackedTopicNotificationMessage } from '##/apps/telegram/messages/notificationMessages';
import { type DeliveryJob, sendRichTelegramMessage } from '##/apps/telegram/send';
import {
  createNotification,
  notificationDedupeKey,
  NotificationType,
} from '##/domain/notifications/notifications';
import { cache } from '##/platform/cache/cache';
import logger from '##/platform/logger';

import { filterPostContent } from './filter-post-content';

export async function sendTrackedTopicNotification({
  bot,
  job,
  telegramId,
  post,
}: {
  bot: TelegramBot;
  job?: DeliveryJob;
  telegramId: string;
  post: Post;
}): Promise<boolean> {
  const { post_id: postId } = post;
  const postLength = (await cache.recover<number>(`${telegramId}:postLength`)) ?? 150;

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
    metadata: { post_id: postId },
  });

  return true;
}
