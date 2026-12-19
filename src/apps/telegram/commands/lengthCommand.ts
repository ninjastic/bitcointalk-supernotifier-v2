import type { HearsContext } from 'grammy';

import { cache } from '##/platform/cache/cache';

import type IMenuContext from '../types/IMenuContext';

async function lengthCommand(ctx: HearsContext<IMenuContext>): Promise<void> {
  const length = Number(ctx.match?.at(1));

  if (Number.isNaN(length)) {
    await ctx.reply("Invalid length value. Make sure it's a valid number.");
    return;
  }

  if (length > 1000) {
    await ctx.reply('Invalid length value. The maximum allowed is 1000.');
    return;
  }

  await cache.save(`${ctx.chat.id}:postLength`, length);
  await ctx.reply(`Done! New length: ${length}`);
}

export default lengthCommand;
