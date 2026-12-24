import escape from 'escape-html';
import { replyTemporarily } from '../feedback';
import type { HearsContext } from 'grammy';

import { setUserAlternativeUsername } from '##/domain/users/users';

import type IMenuContext from '../types/IMenuContext';

async function altCommand(ctx: HearsContext<IMenuContext>): Promise<void> {
  const value = ctx.match[1].trim();
  const telegram_id = ctx.msg.chat.id;

  if (!value) {
    await replyTemporarily(ctx, 'Enter a forum username. Try /alt username.');
  } else {
    await setUserAlternativeUsername(String(telegram_id), value);
    ctx.session.alternative_usernames = [value];

    await ctx.reply(`Done! Your alternative username is now: <b>${escape(value)}</b>`, {
      parse_mode: 'HTML',
    });
  }
}

export default altCommand;
