import type TelegramBot from '##/apps/telegram/bot';
import type { TopicWithPost } from '##/domain/posts/topics';

import { InlineKeyboard } from 'grammy';
import { trackingRequestKey } from '../callbacks/handle-track-topic-replies';

import { buildAutoTrackTopicNotificationMessage } from '##/apps/telegram/messages/notificationMessages';
import { type DeliveryJob, sendRichTelegramMessage } from '##/apps/telegram/send';
import {
  createNotification,
  notificationDedupeKey,
  NotificationType,
} from '##/domain/notifications/notifications';
import { cache } from '##/platform/cache/cache';
import logger from '##/platform/logger';

const trackTopicRepliesMenu = new InlineKeyboard().text('Yes, add to tracked topics', 'add-tt');

export async function sendAutoTrackTopicNotification({
  bot,
  job,
  telegramId,
  topic,
}: {
  bot: TelegramBot;
  job?: DeliveryJob;
  telegramId: string;
  topic: TopicWithPost;
}): Promise<boolean> {
  const message = buildAutoTrackTopicNotificationMessage(topic);

  const sentMessage = await sendRichTelegramMessage(bot, telegramId, message, job, {
    reply_markup: trackTopicRepliesMenu,
  });

  await cache.save(trackingRequestKey(telegramId, sentMessage.message_id), {
    telegram_id: telegramId,
    topic_id: topic.topic_id,
  });

  await createNotification({
    id: sentMessage.notificationId,
    dedupe_key: notificationDedupeKey.post(telegramId, topic.post_id),
    type: NotificationType.AUTO_TRACK_TOPIC_REQUEST,
    telegram_id: telegramId,
    metadata: {
      topic_id: topic.topic_id,
      post_id: topic.post_id,
    },
  });

  logger.info(
    { telegram_id: telegramId, topic_id: topic.topic_id, post_id: topic.post_id, message },
    'Auto Track Topics notification was sent',
  );
  return true;
}
