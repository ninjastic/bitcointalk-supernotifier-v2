import type TelegramBot from '##/apps/telegram/bot';
import type { AdvancedMatchWithRelations, Post } from '##/platform/db/types';

import { buildAdvancedMatchNotificationMessage } from '##/apps/telegram/messages/notificationMessages';
import { type DeliveryJob, sendRichTelegramMessage } from '##/apps/telegram/send';
import { createNotification, NotificationType } from '##/domain/notifications/notifications';
import { setPostNotified } from '##/domain/posts/posts';
import { cache } from '##/platform/cache/cache';
import logger from '##/platform/logger';

import { filterPostContent } from './filter-post-content';

export async function sendAdvancedMatchNotification({
  bot,
  job,
  telegramId,
  post,
  advancedMatch,
}: {
  bot: TelegramBot;
  job?: DeliveryJob;
  telegramId: string;
  post: Post;
  advancedMatch: AdvancedMatchWithRelations;
}): Promise<boolean> {
  const postLength = (await cache.recover<number>(`${telegramId}:postLength`)) ?? 150;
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
  await setPostNotified(post.post_id, telegramId);
  await createNotification({
    id: sentMessage.notificationId,
    type: NotificationType.ADVANCED_MATCH,
    telegram_id: telegramId,
    metadata: {
      post_id: post.post_id,
      advanced_match_id: advancedMatch.id,
    },
  });

  return true;
}
