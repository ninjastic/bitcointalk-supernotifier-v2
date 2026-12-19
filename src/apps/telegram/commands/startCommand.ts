import type { CommandContext } from 'grammy';

import { createUser, findOneUser, updateUserByTelegramId } from '##/domain/users/users';

import type IMenuContext from '../types/IMenuContext';

import { mainMenu } from '../menus/mainMenu';
import { mainMenuHtml, replyHtmlMenu } from '../menus/menu-utils';

async function startCommand(ctx: CommandContext<IMenuContext>): Promise<void> {
  if (ctx.msg.chat.type === 'private') {
    ctx.session.isGroup = false;
    await ctx.reply('Hello! Welcome to the BitcoinTalk SuperNotifier V2!');
    await ctx.conversation.enter('setup', { overwrite: true });
  }

  if (ctx.msg.chat.type === 'group') {
    const user = await ctx.api.getChatMember(ctx.chat.id, ctx.from!.id);
    if (user.status !== 'creator' && user.status !== 'administrator') {
      return;
    }

    ctx.session.isGroup = true;
    let group = await findOneUser({ telegram_id: String(ctx.chat.id), is_group: true });

    if (group) {
      await updateUserByTelegramId(group.telegram_id, { blocked: false });
    } else {
      group = await createUser({
        enable_mentions: false,
        enable_ignore_nested_quotes: false,
        enable_new_notifications: false,
        enable_merits: false,
        blocked: false,
        telegram_id: String(ctx.chat.id),
        username: null,
        user_id: null,
        alternative_usernames: [],
        language: 'en',
        is_group: true,
      });
      await ctx.reply('Group initiated!');
    }

    await replyHtmlMenu(ctx, mainMenuHtml(ctx), mainMenu);
  }
}

export default startCommand;
