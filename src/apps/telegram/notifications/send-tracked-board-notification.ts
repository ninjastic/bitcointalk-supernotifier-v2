import type TelegramBot from '##/apps/telegram/bot';
import type { TrackedBoardWithRelations } from '##/domain/tracking/tracked-boards';
import type { Post } from '##/platform/db/types';

import { buildTrackedBoardNotificationMessage } from '##/apps/telegram/messages/notificationMessages';
import { type DeliveryJob, sendRichTelegramMessage } from '##/apps/telegram/send';
import {
  createNotification,
  notificationDedupeKey,
  NotificationType,
} from '##/domain/notifications/notifications';
import logger from '##/platform/logger';

import { filterPostContent } from './filter-post-content';

export async function sendTrackedBoardNotification({
  bot,
  job,
  postLength = 150,
  telegramId,
  post,
  trackedBoard,
}: {
  bot: TelegramBot;
  job?: DeliveryJob;
  postLength?: number;
  telegramId: string;
  post: Post;
  trackedBoard: TrackedBoardWithRelations;
}): Promise<boolean> {
  const { post_id: postId } = post;

  const message = buildTrackedBoardNotificationMessage(
    post,
    trackedBoard,
    filterPostContent(post.content),
    postLength,
    telegramId,
  );

  const sentMessage = await sendRichTelegramMessage(bot, telegramId, message, job);

  logger.info(
    { telegram_id: telegramId, post_id: postId, message },
    'Tracked Board notification was sent',
  );
  await createNotification({
    id: sentMessage.notificationId,
    dedupe_key: notificationDedupeKey.post(telegramId, postId),
    type: NotificationType.TRACKED_BOARD,
    telegram_id: telegramId,
    metadata: {
      telegram_message_id: sentMessage.message_id,
      post_id: postId,
      board_id: trackedBoard.board_id,
    },
  });

  return true;
}
