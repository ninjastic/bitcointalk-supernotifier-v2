import { replyTemporarily } from '../feedback';
import type { HearsContext } from 'grammy';

import { cache } from '##/platform/cache/cache';

import type IMenuContext from '../types/IMenuContext';

async function lengthCommand(ctx: HearsContext<IMenuContext>): Promise<void> {
  const length = Number(ctx.match?.at(1));

  if (!Number.isSafeInteger(length) || length < 0 || length > 1000 || !ctx.match[1].trim()) {
    await replyTemporarily(ctx, 'Choose a whole number from 0 to 1000. Try /length 150.');
    return;
  }

  await cache.save(`${ctx.chat.id}:postLength`, length);
  await ctx.reply(`Done! New length: ${length}`);
}

export default lengthCommand;
