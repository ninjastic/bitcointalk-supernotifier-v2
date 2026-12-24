import { replyTemporarily } from '../feedback';
import type { HearsContext } from 'grammy';

import { findUserByTelegramId, updateUserByTelegramId } from '##/domain/users/users';

import type IMenuContext from '../types/IMenuContext';

async function lengthCommand(ctx: HearsContext<IMenuContext>): Promise<void> {
  const length = Number(ctx.match?.at(1));

  if (!Number.isSafeInteger(length) || length < 0 || length > 1000 || !ctx.match[1].trim()) {
    await replyTemporarily(ctx, 'Choose a whole number from 0 to 1000. Try /length 150.');
    return;
  }

  const id = String(ctx.chat.id);
  if (!(await findUserByTelegramId(id))) {
    await replyTemporarily(ctx, 'Run /start before changing preferences.');
    return;
  }
  await updateUserByTelegramId(id, { post_length: length });
  await ctx.reply(`Done! New length: ${length}`);
}

export default lengthCommand;
