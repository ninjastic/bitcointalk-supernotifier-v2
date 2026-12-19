import type { CommandContext } from 'grammy';

import { Menu } from '@grammyjs/menu';
import { sql } from 'drizzle-orm';

import { cache } from '##/platform/cache/cache';
import { db } from '##/platform/db/client';
import logger from '##/platform/logger';

import type IMenuContext from '../types/IMenuContext';

export const hardResetConfirmInlineMenu = new Menu('hr')
  .text('Yes, I want to delete everything', async (ctx) => {
    const telegramId = String(ctx.chat!.id);

    if (ctx.msg!.chat.type === 'group') {
      const user = await ctx.api.getChatMember(ctx.chat!.id, ctx.from!.id);
      if (user.status !== 'creator' && user.status !== 'administrator') {
        return;
      }
    }

    logger.info({ telegramId }, 'Hard reset command executed');

    await db.transaction(async (tx) => {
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
          user_id = NULL,
          enable_mentions = FALSE,
          enable_merits = FALSE,
          enable_modlogs = TRUE,
          enable_auto_track_topics = FALSE,
          enable_only_direct_mentions = FALSE,
          enable_ignore_nested_quotes = FALSE,
          enable_new_notifications = FALSE,
          updated_at = NOW()
        WHERE telegram_id = ${telegramId}
      `);
    });

    await cache.invalidate(`meritCount:${telegramId}`);

    await cache.invalidate('trackedPhrases');
    await cache.invalidate(`trackedPhrases:${telegramId}`);

    await cache.invalidate(`trackedTopics:${telegramId}`);
    await cache.invalidate('trackedTopics');

    await cache.invalidate(`ignoredTopics:${telegramId}`);
    await cache.invalidate('ignoredTopics');

    await cache.invalidate(`ignoredUsers:${telegramId}`);
    await cache.invalidate('ignoredUsers');

    await ctx.deleteMessage();
    await ctx.reply('Done, you can start over running the command /start');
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
    'Are you sure you want to hard reset your account?\n\nThis will delete <b>EVERYTHING</b> related to your account from our database:\n\n<b>Username</b>\n<b>Forum ID</b>\n<b>Tracked Users</b>\n<b>Tracked Topics</b>\n<b>Tracked Boards</b>\n<b>Ignored Users</b>\n<b>Ignored Topics</b>\n<b>Ignored Boards</b>',
    { reply_markup: hardResetConfirmInlineMenu, parse_mode: 'HTML' },
  );
}

export default hardresetCommand;
