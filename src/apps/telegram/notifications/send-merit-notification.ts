import type TelegramBot from '##/apps/telegram/bot';
import type { Merit, Post } from '##/platform/db/types';

import { buildMeritNotificationMessage } from '##/apps/telegram/messages/notificationMessages';
import { type DeliveryJob, sendRichTelegramMessage } from '##/apps/telegram/send';
import { setMeritNotified } from '##/domain/merits/merits';
import { createNotification, NotificationType } from '##/domain/notifications/notifications';
import { getRedisClient } from '##/platform/cache/cache';
import logger from '##/platform/logger';
import { getForumScraperQueue, addForumScraperJob } from '##/platform/queues/forum-scraper';

interface MeritNotificationData {
  bot: TelegramBot;
  job?: DeliveryJob;
  telegramId: string;
  merit: Merit & { post?: Post | null };
  scrapedPostTitle: string | null;
}

async function getTotalMeritCount(telegramId: string, merit: Merit): Promise<number> {
  const key = `meritCount:${telegramId}`;
  const counted = `meritCounted:${telegramId}:${merit.id}`;
  const redis = getRedisClient();
  // Delivery retries must not increase the cached total again.
  const total = (await redis.eval(
    `
    local current = redis.call('GET', KEYS[1])
    if not current then return -1 end
    if redis.call('SET', KEYS[2], '1', 'EX', 604800, 'NX') then
      return redis.call('INCRBY', KEYS[1], ARGV[1])
    end
    return tonumber(current)
  `,
    2,
    key,
    counted,
    merit.amount,
  )) as number;
  if (total !== -1) return total;
  if (!(await getForumScraperQueue().getWorkers()).length) return -1;
  const scraped = await addForumScraperJob(
    'scrapeUserMeritCount',
    { uid: merit.receiver_uid },
    true,
    { delay: 5000 },
  );
  if (!Number.isSafeInteger(scraped) || scraped < 0) return -1;
  await redis.multi().set(key, String(scraped), 'NX').set(counted, '1', 'EX', 604800).exec();
  return scraped;
}

export async function sendMeritNotification({
  bot,
  job,
  telegramId,
  merit,
  scrapedPostTitle,
}: MeritNotificationData): Promise<boolean> {
  const { id: meritId, post_id: postId } = merit;

  const totalMeritCount = await getTotalMeritCount(telegramId, merit).catch((error) => {
    logger.warn({ error, meritId }, 'Merit total unavailable');
    return -1;
  });
  const message = buildMeritNotificationMessage(
    telegramId,
    merit,
    totalMeritCount,
    scrapedPostTitle,
  );

  const sentMessage = await sendRichTelegramMessage(bot, telegramId, message, job);

  logger.info({ telegram_id: telegramId, post_id: postId, message }, 'Merit notification was sent');
  await setMeritNotified(merit.id, telegramId);
  await createNotification({
    id: sentMessage.notificationId,
    type: NotificationType.MERIT,
    telegram_id: telegramId,
    metadata: { post_id: postId, merit_id: meritId },
  });

  return true;
}
