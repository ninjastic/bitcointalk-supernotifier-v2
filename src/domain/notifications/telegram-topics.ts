import { and, eq } from 'drizzle-orm';

import { db } from '##/platform/db/client';
import { telegramTopicCategories, telegramTopics } from '##/platform/db/schema';
import logger from '##/platform/logger';

export type TopicCategory = (typeof telegramTopicCategories)[number];

let warnedInvalidAudience: string | undefined;

export function topicsAvailableFor(telegramId: string): boolean {
  const value = process.env.TELEGRAM_NOTIFICATION_TOPICS?.trim();
  if (!value || value.toLowerCase() === 'off') {
    warnedInvalidAudience = undefined;
    return false;
  }
  if (value.toLowerCase() === 'all') {
    warnedInvalidAudience = undefined;
    return true;
  }
  const ids = value.split(',').map((id) => id.trim());
  if (ids.every((id) => /^[1-9]\d{0,15}$/.test(id))) {
    warnedInvalidAudience = undefined;
    return ids.includes(telegramId);
  }
  if (warnedInvalidAudience !== value) {
    warnedInvalidAudience = value;
    logger.warn(
      { value },
      'Invalid TELEGRAM_NOTIFICATION_TOPICS value; notification topics disabled',
    );
  }
  return false;
}

export async function getTelegramTopicThread(
  telegramId: string,
  category: TopicCategory,
): Promise<number | undefined> {
  const [topic] = await db
    .select({ thread: telegramTopics.message_thread_id })
    .from(telegramTopics)
    .where(and(eq(telegramTopics.telegram_id, telegramId), eq(telegramTopics.category, category)));
  return topic?.thread;
}

export async function saveTelegramTopicThread(
  telegramId: string,
  category: TopicCategory,
  messageThreadId: number,
): Promise<void> {
  await db
    .insert(telegramTopics)
    .values({ telegram_id: telegramId, category, message_thread_id: messageThreadId })
    .onConflictDoUpdate({
      target: [telegramTopics.telegram_id, telegramTopics.category],
      set: { message_thread_id: messageThreadId },
    });
}

export async function deleteTelegramTopic(
  telegramId: string,
  category: TopicCategory,
  messageThreadId: number,
): Promise<void> {
  await db
    .delete(telegramTopics)
    .where(
      and(
        eq(telegramTopics.telegram_id, telegramId),
        eq(telegramTopics.category, category),
        eq(telegramTopics.message_thread_id, messageThreadId),
      ),
    );
}
