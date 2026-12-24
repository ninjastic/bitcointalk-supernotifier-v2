import escape from 'escape-html';
import type { HearsContext } from 'grammy';

import { addUserAlternativeUsername, MAX_ALTERNATIVE_USERNAMES } from '##/domain/users/users';

import { isValidForumUsername } from '../conversations/prompt';
import { replyTemporarily } from '../feedback';
import type IMenuContext from '../types/IMenuContext';

async function altCommand(ctx: HearsContext<IMenuContext>): Promise<void> {
  const value = ctx.match[1].trim();
  const telegramId = String(ctx.msg.chat.id);

  if (!value) {
    await replyTemporarily(ctx, 'Enter a forum username. Try /alt username.');
    return;
  }

  if (!isValidForumUsername(value)) {
    await replyTemporarily(
      ctx,
      'Send a forum username of up to 25 characters. Leave out the profile URL.',
    );
    return;
  }

  const result = await addUserAlternativeUsername(telegramId, value);
  if (result.status === 'not_found') {
    await replyTemporarily(ctx, 'Run /start before adding alternative usernames.');
    return;
  }

  ctx.session.alternative_usernames = result.usernames;
  if (result.status === 'already_exists') {
    await replyTemporarily(ctx, `“${value}” is already in your alternative usernames.`);
    return;
  }

  if (result.status === 'limit_reached') {
    await replyTemporarily(
      ctx,
      `You reached the limit of ${MAX_ALTERNATIVE_USERNAMES} alternative usernames.`,
    );
    return;
  }

  await ctx.reply(`Done! Added alternative username: <b>${escape(value)}</b>`, {
    parse_mode: 'HTML',
  });
}

export default altCommand;
