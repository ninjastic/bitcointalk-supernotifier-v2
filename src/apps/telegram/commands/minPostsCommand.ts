import type { HearsContext } from 'grammy';

import { cache } from '##/platform/cache/cache';

import type IMenuContext from '../types/IMenuContext';

async function minPostsCommand(ctx: HearsContext<IMenuContext>): Promise<void> {
  const value = Number(ctx.match[1]);

  if (Number.isNaN(value)) {
    await ctx.reply('Are you sure you chose a valid number?');
  } else {
    await cache.save(`${ctx.chat.id}:minTrackedBoardAuthorPostCount`, value);

    await ctx.reply(
      `Done! You will only get notifications about new topics from users with a minimum post count of <b>${value}</b>`,
      {
        parse_mode: 'HTML',
      },
    );
  }
}

export default minPostsCommand;
