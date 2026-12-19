import type TelegramBot from '##/apps/telegram/bot';
import type { Post } from '##/platform/db/types';

import { buildTrackedPhraseNotificationMessage } from '##/apps/telegram/messages/notificationMessages';
import { type DeliveryJob, sendRichTelegramMessage } from '##/apps/telegram/send';
import { createNotification, NotificationType } from '##/domain/notifications/notifications';
import { setPostNotified } from '##/domain/posts/posts';
import { cache } from '##/platform/cache/cache';
import logger from '##/platform/logger';

import { filterPostContent } from './filter-post-content';

export async function sendTrackedPhraseNotification({
  bot,
  job,
  telegramId,
  post,
  phrase,
}: {
  bot: TelegramBot;
  job?: DeliveryJob;
  telegramId: string;
  post: Post;
  phrase: string;
}): Promise<boolean> {
  const postLength = (await cache.recover<number>(`${telegramId}:postLength`)) ?? 150;

  const message = buildTrackedPhraseNotificationMessage(
    post,
    phrase,
    filterPostContent(post.content),
    postLength,
    telegramId,
  );

  const sentMessage = await sendRichTelegramMessage(bot, telegramId, message, job);

  logger.info(
    { telegram_id: telegramId, post_id: post.post_id, message },
    'Tracked Phrase notification was sent',
  );
  await setPostNotified(post.post_id, telegramId);
  await createNotification({
    id: sentMessage.notificationId,
    type: NotificationType.TRACKED_PHRASE,
    telegram_id: telegramId,
    metadata: {
      post_id: post.post_id,
      phrase,
    },
  });

  return true;
}
