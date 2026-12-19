import type { NotificationApiKey, User } from '##/platform/db/types';

import { and, eq } from 'drizzle-orm';
import hat from 'hat';

import { db } from '##/platform/db/client';
import { notificationApiKeys } from '##/platform/db/schema';

export type NotificationApiKeyWithUser = NotificationApiKey & { user: User };

export async function createNotificationApiKey(telegramId: string): Promise<NotificationApiKey> {
  const [created] = await db
    .insert(notificationApiKeys)
    .values({
      api_key: hat(),
      telegram_id: telegramId,
    })
    .returning();
  return created;
}

export async function findNotificationApiKey(conditions: {
  api_key?: string;
  telegram_id?: string;
}): Promise<NotificationApiKeyWithUser | undefined> {
  const predicates = [];
  if (conditions.api_key !== undefined) {
    predicates.push(eq(notificationApiKeys.api_key, conditions.api_key));
  }
  if (conditions.telegram_id !== undefined) {
    predicates.push(eq(notificationApiKeys.telegram_id, conditions.telegram_id));
  }

  const row = await db.query.notificationApiKeys.findFirst({
    where: predicates.length ? and(...predicates) : undefined,
    with: { user: true },
  });

  return row as NotificationApiKeyWithUser | undefined;
}
