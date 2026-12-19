import type { CommandContext } from 'grammy';
import type { Merit } from '##/platform/db/types';

import { randomUUID } from 'node:crypto';

import type IMenuContext from '../types/IMenuContext';

import { getTelegramBot } from '../bot';
import { sendMeritNotification } from '../notifications/send-merit-notification';

async function devCommand(ctx: CommandContext<IMenuContext>): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    await ctx.reply('Only in development');
    return;
  }

  const now = new Date();
  const merit: Merit = {
    id: randomUUID(),
    amount: Math.ceil(Math.random() * 10),
    topic_id: 5440143,
    post_id: 61775766,
    date: now,
    sender: 'satoshi',
    sender_uid: 3,
    receiver: 'TryNinja',
    receiver_uid: 557798,
    notified: false,
    checked: false,
    notified_to: [],
    created_at: now,
    updated_at: now,
  };

  await sendMeritNotification({
    bot: getTelegramBot(),
    telegramId: String(ctx.chat.id),
    merit,
    scrapedPostTitle: null,
  });
}

export default devCommand;
