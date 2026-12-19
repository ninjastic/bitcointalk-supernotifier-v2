import type { HearsContext } from 'grammy';

import { setUserAlternativeUsername } from '##/domain/users/users';

import type IMenuContext from '../types/IMenuContext';

async function altCommand(ctx: HearsContext<IMenuContext>): Promise<void> {
  const value = ctx.match[1];
  const telegram_id = ctx.msg.chat.id;

  if (!value) {
    await ctx.reply('Are you sure you chose a valid username?');
  } else {
    await setUserAlternativeUsername(String(telegram_id), value);

    await ctx.reply(`Done! Your alternative username is now: <b>${value}</b>`, {
      parse_mode: 'HTML',
    });
  }
}

export default altCommand;
