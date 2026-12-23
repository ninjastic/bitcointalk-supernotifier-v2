import type { CommandContext } from 'grammy';

import { Menu } from '@grammyjs/menu';
import { sql } from 'drizzle-orm';

import { TRACKED_PHRASES_CACHE } from '##/domain/tracking/tracked-phrases';
import { cache } from '##/platform/cache/cache';
import { db } from '##/platform/db/client';
import logger from '##/platform/logger';

import type IMenuContext from '../types/IMenuContext';

import { initialSession } from '../bot';

export const hardResetConfirmInlineMenu = new Menu<IMenuContext>('hr')
  .text('Yes, I want to delete everything', async (ctx) => {
    const telegramId = String(ctx.chat!.id);

    if (ctx.msg!.chat.type === 'group') {
      const user = await ctx.api.getChatMember(ctx.chat!.id, ctx.from!.id);
      if (user.status !== 'creator' && user.status !== 'administrator') {
        return;
      }
    }

    logger.info({ telegramId }, 'Hard reset command executed');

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

    ctx.session = initialSession();
    const subscriptions = [
      'advancedMatches',
      TRACKED_PHRASES_CACHE,
      'trackedTopics',
      'ignoredTopics',
      'ignoredUsers',
    ];
    await Promise.all([
      ctx.conversation.exitAll(),
      cache.invalidate(`meritCount:${telegramId}`),
      cache.invalidate(`${telegramId}:minTrackedBoardAuthorPostCount`),
      cache.invalidate(`${telegramId}:postLength`),
      cache.invalidateByPrefix(`telegramUndo:${telegramId}:*`),
      cache.invalidateByPrefix(`autoTrackTopic:${telegramId}:*`),
      cache.invalidateByPrefix(`trackedTopics:${telegramId}:*`),
      ...subscriptions.flatMap((key) => [
        cache.invalidate(key),
        cache.invalidate(`${key}:${telegramId}`),
      ]),
      ...deletedMatches.map(({ id }) => cache.invalidate(`advancedMatches:id:${id}`)),
    ]);

    await ctx.deleteMessage().catch(() => {});
    await ctx.reply('Your account data has been cleared. Send /start to set up the bot again.');
  })
  .row()
  .text("No, I don't want", (ctx) => ctx.deleteMessage());

async function hardresetCommand(ctx: CommandContext<IMenuContext>): Promise<void> {
  if (ctx.msg.chat.type === 'group') {
    const user = await ctx.api.getChatMember(ctx.chat.id, ctx.from!.id);
    if (user.status !== 'creator' && user.status !== 'administrator') {
      return;
    }
  }

  await ctx.reply(
    'Are you sure you want to hard reset your account?\n\nThis will revoke your API keys, clear your forum identity and alternative usernames, delete all tracking and ignore lists, advanced rules and notification history, and reset your settings and session.',
    { reply_markup: hardResetConfirmInlineMenu, parse_mode: 'HTML' },
  );
}

export default hardresetCommand;
