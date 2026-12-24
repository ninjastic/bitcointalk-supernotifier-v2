import type TelegramBot from '##/apps/telegram/bot';
import type { AdvancedMatchWithRelations, Post } from '##/platform/db/types';

import { buildAdvancedMatchNotificationMessage } from '##/apps/telegram/messages/notificationMessages';
import { type DeliveryJob, sendRichTelegramMessage } from '##/apps/telegram/send';
import {
  createNotification,
  notificationDedupeKey,
  NotificationType,
} from '##/domain/notifications/notifications';
import logger from '##/platform/logger';

import { filterPostContent } from './filter-post-content';

export async function sendAdvancedMatchNotification({
  bot,
  job,
  postLength = 150,
  telegramId,
  post,
  advancedMatch,
}: {
  bot: TelegramBot;
  job?: DeliveryJob;
  postLength?: number;
  telegramId: string;
  post: Post;
  advancedMatch: AdvancedMatchWithRelations;
}): Promise<boolean> {
  const message = buildAdvancedMatchNotificationMessage(
    post,
    advancedMatch,
    filterPostContent(post.content),
    postLength,
    telegramId,
  );

  const sentMessage = await sendRichTelegramMessage(bot, telegramId, message, job);

  logger.info(
    {
      telegram_id: telegramId,
      post_id: post.post_id,
      advanced_match_id: advancedMatch.id,
      message,
    },
    'Advanced Match notification was sent',
  );
  await createNotification({
    id: sentMessage.notificationId,
    dedupe_key: notificationDedupeKey.post(telegramId, post.post_id),
    type: NotificationType.ADVANCED_MATCH,
    telegram_id: telegramId,
    metadata: {
      telegram_message_id: sentMessage.message_id,
      post_id: post.post_id,
      advanced_match_id: advancedMatch.id,
    },
  });

  return true;
}
