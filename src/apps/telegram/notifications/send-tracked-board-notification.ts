import type TelegramBot from '##/apps/telegram/bot';
import type { TrackedBoardWithRelations } from '##/domain/tracking/tracked-boards';
import type { Post } from '##/platform/db/types';

import { buildTrackedBoardNotificationMessage } from '##/apps/telegram/messages/notificationMessages';
import { type DeliveryJob, sendRichTelegramMessage } from '##/apps/telegram/send';
import { createNotification, NotificationType } from '##/domain/notifications/notifications';
import { setPostNotified } from '##/domain/posts/posts';
import { cache } from '##/platform/cache/cache';
import logger from '##/platform/logger';

import { filterPostContent } from './filter-post-content';

export async function sendTrackedBoardNotification({
  bot,
  job,
  telegramId,
  post,
  trackedBoard,
}: {
  bot: TelegramBot;
  job?: DeliveryJob;
  telegramId: string;
  post: Post;
  trackedBoard: TrackedBoardWithRelations;
}): Promise<boolean> {
  const postLength = (await cache.recover<number>(`${telegramId}:postLength`)) ?? 150;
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
  await setPostNotified(post.post_id, telegramId);
  await createNotification({
    id: sentMessage.notificationId,
    type: NotificationType.TRACKED_BOARD,
    telegram_id: telegramId,
    metadata: { post_id: postId, board_id: trackedBoard.board_id },
  });

  return true;
}
