import { sql } from 'drizzle-orm';

import { cache } from '##/platform/cache/cache';
import { db } from '##/platform/db/client';

export async function hardResetUser(telegramId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(sql`DELETE FROM advanced_matches WHERE telegram_id = ${telegramId}`);
    await tx.execute(sql`DELETE FROM telegram_topics WHERE telegram_id = ${telegramId}`);
    await tx.execute(sql`DELETE FROM notification_apikeys WHERE telegram_id = ${telegramId}`);
    await tx.execute(sql`DELETE FROM notifications WHERE telegram_id = ${telegramId}`);
    await tx.execute(sql`DELETE FROM tracked_topics_users WHERE telegram_id = ${telegramId}`);
    await tx.execute(sql`DELETE FROM tracked_users WHERE telegram_id = ${telegramId}`);
    await tx.execute(sql`DELETE FROM tracked_phrases WHERE telegram_id = ${telegramId}`);
    await tx.execute(sql`DELETE FROM tracked_boards WHERE telegram_id = ${telegramId}`);
    await tx.execute(sql`DELETE FROM tracked_topics WHERE telegram_id = ${telegramId}`);
    await tx.execute(sql`DELETE FROM ignored_users WHERE telegram_id = ${telegramId}`);
    await tx.execute(sql`DELETE FROM ignored_topics WHERE telegram_id = ${telegramId}`);
    await tx.execute(sql`DELETE FROM ignored_boards WHERE telegram_id = ${telegramId}`);
    await tx.execute(sql`
      UPDATE users SET
        post_length = 150,
        min_tracked_board_posts = 1,
        username = NULL,
        alternative_usernames = '{}',
        user_id = NULL,
        enable_topics = FALSE,
        enable_mentions = FALSE,
        enable_merits = FALSE,
        enable_modlogs = FALSE,
        enable_auto_track_topics = FALSE,
        enable_only_direct_mentions = FALSE,
        enable_ignore_nested_quotes = FALSE,
        enable_new_notifications = FALSE,
        updated_at = NOW()
      WHERE telegram_id = ${telegramId}
    `);
  });

  await cache.invalidate(`meritCount:${telegramId}`);
}
