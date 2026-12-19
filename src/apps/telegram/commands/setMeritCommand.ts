import type { HearsContext } from 'grammy';

import { cache } from '##/platform/cache/cache';

import type IMenuContext from '../types/IMenuContext';

async function setMeritCommand(ctx: HearsContext<IMenuContext>): Promise<void> {
  const value = Number(ctx.match[1]);
  const telegram_id = ctx.msg.from.id;

  if (Number.isNaN(value)) {
    await ctx.reply('Are you sure you chose a valid number?');
  } else {
    await cache.save(`meritCount:${telegram_id}`, value);

    await ctx.reply(`Done! Your merit count is now: <b>${value}</b>`, {
      parse_mode: 'HTML',
    });
  }
}

export default setMeritCommand;
