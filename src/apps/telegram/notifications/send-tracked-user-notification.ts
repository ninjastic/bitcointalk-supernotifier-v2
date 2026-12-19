import type TelegramBot from '##/apps/telegram/bot';
import type { Post } from '##/platform/db/types';

import { buildTrackedUserNotificationMessage } from '##/apps/telegram/messages/notificationMessages';
import { type DeliveryJob, sendRichTelegramMessage } from '##/apps/telegram/send';
import { createNotification, NotificationType } from '##/domain/notifications/notifications';
import { setPostNotified } from '##/domain/posts/posts';
import { cache } from '##/platform/cache/cache';
import logger from '##/platform/logger';

import { filterPostContent } from './filter-post-content';

export async function sendTrackedUserNotification({
  bot,
  job,
  telegramId,
  post,
  isTopic,
}: {
  bot: TelegramBot;
  job?: DeliveryJob;
  telegramId: string;
  post: Post;
  isTopic: boolean;
}): Promise<boolean> {
  const postLength = (await cache.recover<number>(`${telegramId}:postLength`)) ?? 150;

  const message = buildTrackedUserNotificationMessage(
    post,
    filterPostContent(post.content),
    postLength,
    telegramId,
    isTopic,
  );

  const sentMessage = await sendRichTelegramMessage(bot, telegramId, message, job);

  logger.info(
    { telegram_id: telegramId, post_id: post.post_id, message },
    'Tracked User notification was sent',
  );
  await setPostNotified(post.post_id, telegramId);
  await createNotification({
    id: sentMessage.notificationId,
    type: NotificationType.TRACKED_USER,
    telegram_id: telegramId,
    metadata: { post_id: post.post_id, author: post.author },
  });

  return true;
}
