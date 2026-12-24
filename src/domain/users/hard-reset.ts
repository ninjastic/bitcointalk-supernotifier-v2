import { sql } from 'drizzle-orm';

import { TRACKED_PHRASES_CACHE } from '##/domain/tracking/tracked-phrases';
import { cache } from '##/platform/cache/cache';
import { db } from '##/platform/db/client';

export async function hardResetUser(telegramId: string): Promise<void> {
  const deletedMatches = await db.transaction(async (tx) => {
    const matches = await tx.execute<{ id: string }>(
      sql`DELETE FROM advanced_matches WHERE telegram_id = ${telegramId} RETURNING id`,
    );
    await tx.execute(sql`DELETE FROM telegram_topics WHERE telegram_id = ${telegramId}`);
    await tx.execute(sql`DELETE FROM notification_apikeys WHERE telegram_id = ${telegramId}`);
    await tx.execute(sql`DELETE FROM notifications WHERE telegram_id = ${telegramId}`);
    for (const table of ['posts', 'posts_history', 'merits', 'modlog']) {
      await tx.execute(sql`
        UPDATE ${sql.identifier(table)}
        SET notified_to = array_remove(notified_to, ${telegramId}::bigint)
        WHERE notified_to @> ARRAY[${telegramId}::bigint]
      `);
    }
    await tx.execute(sql`DELETE FROM tracked_topics_users WHERE telegram_id = ${telegramId}`);
    await tx.execute(sql`DELETE FROM tracked_users WHERE telegram_id = ${telegramId}`);
    await tx.execute(sql`DELETE FROM tracked_phrases WHERE telegram_id = ${telegramId}`);
    await tx.execute(sql`DELETE FROM tracked_boards WHERE telegram_id = ${telegramId}`);
    await tx.execute(sql`
      UPDATE tracked_topics
      SET tracking = array_remove(tracking, ${telegramId}), updated_at = NOW()
      WHERE ${telegramId} = ANY(tracking)
    `);
    await tx.execute(sql`
      UPDATE ignored_users
      SET ignoring = array_remove(ignoring, ${telegramId}), updated_at = NOW()
      WHERE ${telegramId} = ANY(ignoring)
    `);
    await tx.execute(sql`
      UPDATE ignored_topics
      SET ignoring = array_remove(ignoring, ${telegramId}), updated_at = NOW()
      WHERE ${telegramId} = ANY(ignoring)
    `);
    await tx.execute(sql`DELETE FROM ignored_boards WHERE telegram_id = ${telegramId}`);
    await tx.execute(sql`
      UPDATE users SET
        username = NULL,
        alternative_usernames = '{}',
        language = 'en',
        user_id = NULL,
        enable_topics = FALSE,
        enable_mentions = FALSE,
        enable_merits = FALSE,
        enable_modlogs = FALSE,
        enable_legacy_notifications = FALSE,
        enable_auto_track_topics = FALSE,
        enable_only_direct_mentions = FALSE,
        enable_ignore_nested_quotes = FALSE,
        enable_new_notifications = FALSE,
        updated_at = NOW()
      WHERE telegram_id = ${telegramId}
    `);
    return matches.rows;
  });

  await Promise.all([
    cache.invalidate('advancedMatches'),
    cache.invalidate(TRACKED_PHRASES_CACHE),
    cache.invalidate(`meritCount:${telegramId}`),
    cache.invalidate(`${telegramId}:minTrackedBoardAuthorPostCount`),
    cache.invalidate(`${telegramId}:postLength`),
    cache.invalidate(`advancedMatches:${telegramId}`),
    cache.invalidate(`${TRACKED_PHRASES_CACHE}:${telegramId}`),
    cache.invalidate(`trackedTopics:${telegramId}`),
    cache.invalidate(`ignoredTopics:${telegramId}`),
    cache.invalidate(`ignoredUsers:${telegramId}`),
    cache.invalidateByPrefix(`trackedTopics:${telegramId}:*`),
    ...deletedMatches.map(({ id }) => cache.invalidate(`advancedMatches:id:${id}`)),
  ]);
}
