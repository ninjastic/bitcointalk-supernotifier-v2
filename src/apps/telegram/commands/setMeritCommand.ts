import { replyTemporarily } from '../feedback';
import type { HearsContext } from 'grammy';

import { cache } from '##/platform/cache/cache';

import type IMenuContext from '../types/IMenuContext';

async function setMeritCommand(ctx: HearsContext<IMenuContext>): Promise<void> {
  const value = Number(ctx.match[1]);
  const telegram_id = ctx.msg.from.id;

  if (!Number.isSafeInteger(value) || value < 0 || !ctx.match[1].trim()) {
    await replyTemporarily(ctx, 'Enter a non-negative whole number. Try /setmerit 100.');
  } else {
    await cache.save(`meritCount:${telegram_id}`, value);

    await ctx.reply(`Done! Your merit count is now: <b>${value}</b>`, {
      parse_mode: 'HTML',
    });
  }
}

export default setMeritCommand;
