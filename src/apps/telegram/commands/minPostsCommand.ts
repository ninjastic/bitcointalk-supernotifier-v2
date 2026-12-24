import { replyTemporarily } from '../feedback';
import type { HearsContext } from 'grammy';

import { findUserByTelegramId, updateUserByTelegramId } from '##/domain/users/users';

import type IMenuContext from '../types/IMenuContext';

async function minPostsCommand(ctx: HearsContext<IMenuContext>): Promise<void> {
  const value = Number(ctx.match[1]);

  if (!Number.isSafeInteger(value) || value < 0 || value > 2147483647 || !ctx.match[1].trim()) {
    await replyTemporarily(ctx, 'Enter a non-negative whole number. Try /minposts 10.');
  } else {
    const id = String(ctx.chat.id);
    if (!(await findUserByTelegramId(id))) {
      await replyTemporarily(ctx, 'Run /start before changing preferences.');
      return;
    }
    await updateUserByTelegramId(id, { min_tracked_board_posts: value });

    await ctx.reply(
      `Done! You will only get notifications about new topics from users with a minimum post count of <b>${value}</b>`,
      {
        parse_mode: 'HTML',
      },
    );
  }
}

export default minPostsCommand;
