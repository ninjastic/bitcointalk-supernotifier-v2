import type TelegramBot from '##/apps/telegram/bot';
import type { RecipeMetadata } from '##/platform/queues/types';

import { buildMentionNotificationMessage } from '##/apps/telegram/messages/notificationMessages';
import { type DeliveryJob, sendRichTelegramMessage } from '##/apps/telegram/send';
import {
  createNotification,
  notificationDedupeKey,
  NotificationType,
} from '##/domain/notifications/notifications';
import logger from '##/platform/logger';

import { filterMentionContent } from './filter-mention-content';

type MentionNotificationData = RecipeMetadata['sendMentionNotification'] & {
  bot: TelegramBot;
  job?: DeliveryJob;
  postLength?: number;
};

export async function sendMentionNotification({
  bot,
  job,
  postLength = 150,
  post,
  user,
  mentionType,
}: MentionNotificationData): Promise<boolean> {
  const message = buildMentionNotificationMessage(
    post,
    filterMentionContent(post.content, user.username ?? '', mentionType),
    postLength,
    user.telegram_id,
  );

  const sentMessage = await sendRichTelegramMessage(bot, user.telegram_id, message, job);

  logger.info(
    { telegram_id: user.telegram_id, post_id: post.post_id, message },
    'Mention notification was sent',
  );

  await createNotification({
    id: sentMessage.notificationId,
    dedupe_key: notificationDedupeKey.post(user.telegram_id, post.post_id),
    type: NotificationType.POST_MENTION,
    telegram_id: user.telegram_id,
    metadata: {
      telegram_message_id: sentMessage.message_id,
      post_id: post.post_id,
      history: false,
    },
  });

  return true;
}
