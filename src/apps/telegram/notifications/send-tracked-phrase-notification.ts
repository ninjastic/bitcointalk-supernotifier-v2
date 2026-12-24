import type TelegramBot from '##/apps/telegram/bot';
import type { Post } from '##/platform/db/types';

import { buildTrackedPhraseNotificationMessage } from '##/apps/telegram/messages/notificationMessages';
import { type DeliveryJob, sendRichTelegramMessage } from '##/apps/telegram/send';
import {
  createNotification,
  notificationDedupeKey,
  NotificationType,
} from '##/domain/notifications/notifications';
import logger from '##/platform/logger';

import { filterPostContent } from './filter-post-content';

export async function sendTrackedPhraseNotification({
  bot,
  job,
  postLength = 150,
  telegramId,
  post,
  phrase,
}: {
  bot: TelegramBot;
  job?: DeliveryJob;
  postLength?: number;
  telegramId: string;
  post: Post;
  phrase: string;
}): Promise<boolean> {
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
  await createNotification({
    id: sentMessage.notificationId,
    dedupe_key: notificationDedupeKey.post(telegramId, post.post_id),
    type: NotificationType.TRACKED_PHRASE,
    telegram_id: telegramId,
    metadata: { telegram_message_id: sentMessage.message_id, post_id: post.post_id, phrase },
  });

  return true;
}
