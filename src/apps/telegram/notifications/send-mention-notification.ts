import type TelegramBot from '##/apps/telegram/bot';
import type { RecipeMetadata } from '##/platform/queues/types';

import { buildMentionNotificationMessage } from '##/apps/telegram/messages/notificationMessages';
import { type DeliveryJob, sendRichTelegramMessage } from '##/apps/telegram/send';
import { createNotification, NotificationType } from '##/domain/notifications/notifications';
import { setPostHistoryNotified } from '##/domain/posts/history';
import { setPostNotified } from '##/domain/posts/posts';
import { cache } from '##/platform/cache/cache';
import logger from '##/platform/logger';

import { filterMentionContent } from './filter-mention-content';

type MentionNotificationData = RecipeMetadata['sendMentionNotification'] & {
  bot: TelegramBot;
  job?: DeliveryJob;
};

export async function sendMentionNotification({
  bot,
  job,
  post,
  user,
  history,
  mentionType,
}: MentionNotificationData): Promise<boolean> {
  const postLength = (await cache.recover<number>(`${user.telegram_id}:postLength`)) ?? 150;

  const message = buildMentionNotificationMessage(
    post,
    filterMentionContent(post.content, user.username ?? '', mentionType),
    postLength,
    user.telegram_id,
  );

  const sentMessage = await sendRichTelegramMessage(bot, user.telegram_id, message, job);

  logger.info(
    { telegram_id: user.telegram_id, post_id: post.post_id, history, message },
    'Mention notification was sent',
  );

  if (history) {
    await setPostHistoryNotified(post.post_id, user.telegram_id);
  } else {
    await setPostNotified(post.post_id, user.telegram_id);
  }

  await createNotification({
    id: sentMessage.notificationId,
    type: NotificationType.POST_MENTION,
    telegram_id: user.telegram_id,
    metadata: { post_id: post.post_id, history },
  });

  return true;
}
