import { temporaryHint } from '../feedback';
import type { Conversation } from '@grammyjs/conversations';

import { Menu } from '@grammyjs/menu';
import escape from 'escape-html';
import { InlineKeyboard } from 'grammy';

import { findForumUid, parseForumUid } from '##/domain/users/forum-account';
import { createUser, findUserByTelegramId, updateUserByTelegramId } from '##/domain/users/users';

import type IMenuContext from '../types/IMenuContext';

import { mainMenu } from '../menus/mainMenu';
import { mainMenuHtml, replyHtmlMenuFromConversation } from '../menus/menu-utils';

const uidHelpInlineMenu = new Menu('uh').text("I don't know", async (ctx) =>
  ctx.replyWithPhoto('https://i.imgur.com/XFB3TeA.png'),
);

async function askForUid(
  conversation: Conversation<IMenuContext, IMenuContext>,
  ctx: IMenuContext,
  username: string,
): Promise<number | null> {
  await ctx.reply(
    `I couldn't automatically find your account ${username}.\nWhat's your BitcoinTalk UID?\n\nSend /start to try another username.`,
    { reply_markup: uidHelpInlineMenu },
  );
  while (true) {
    const input = (await conversation.form.text()).trim();
    if (input.toLowerCase() === '/start') return null;
    const uid = parseForumUid(input);
    if (uid !== null) return uid;
    await temporaryHint(
      conversation,
      'Enter your numeric BitcoinTalk UID or send /start to try another username.',
    );
  }
}

async function askForAccount(
  conversation: Conversation<IMenuContext, IMenuContext>,
  ctx: IMenuContext,
): Promise<{ username: string; userId: number }> {
  const confirmMenu = new InlineKeyboard()
    .text('Yes', 'setup-confirm:yes')
    .text('No', 'setup-confirm:no');

  while (true) {
    await ctx.reply('What is your BitcoinTalk username?');
    const username = (await conversation.form.text()).trim();
    if (!username || username.startsWith('/')) continue;

    const matchedUid = await conversation.external(() => findForumUid(username));
    const userId = matchedUid ?? (await askForUid(conversation, ctx, username));
    if (userId === null) continue;

    const profile = `https://bitcointalk.org/index.php?action=profile;u=${userId}`;
    const prompt = await ctx.reply(
      `Is this your BitcoinTalk account?\n<a href="${profile}">${escape(username)}</a> (UID ${userId})`,
      {
        parse_mode: 'HTML',
        reply_markup: confirmMenu,
        link_preview_options: { is_disabled: true },
      },
    );
    const cb = await conversation.waitForCallbackQuery(/^setup-confirm:(yes|no)$/);
    await cb.answerCallbackQuery();
    await ctx.api.deleteMessage(ctx.chat.id, prompt.message_id).catch(() => {});
    if (cb.callbackQuery.data === 'setup-confirm:yes') return { username, userId };
  }
}

async function askForConfirmation(
  conversation: Conversation<IMenuContext, IMenuContext>,
  ctx: IMenuContext,
  type: string,
): Promise<boolean> {
  const confirmMenu = new InlineKeyboard()
    .text('Yes', `setup-${type}:yes`)
    .text('No', `setup-${type}:no`);

  const promptMsg = await ctx.reply(`Do you want to be notified of new <b>${type}</b>?`, {
    parse_mode: 'HTML',
    reply_markup: confirmMenu,
  });

  const cb = await conversation.waitForCallbackQuery(new RegExp(`^setup-${type}:(yes|no)$`));
  const answer = cb.callbackQuery.data === `setup-${type}:yes`;

  await cb.answerCallbackQuery(answer ? `Enabled ${type}` : `Disabled ${type}`);
  await ctx.api.deleteMessage(ctx.chat.id, promptMsg.message_id).catch(() => {});
  return answer;
}

async function askForMentionType(
  conversation: Conversation<IMenuContext, IMenuContext>,
  ctx: IMenuContext,
): Promise<boolean> {
  const mentionTypeMenu = new InlineKeyboard()
    .text('All mentions', 'setup-mention-type:all')
    .text('Only quotes and @ tags', 'setup-mention-type:direct');
  const username = escape(
    await conversation.external((externalCtx) => externalCtx.session.username),
  );

  const promptMsg = await ctx.reply(
    `Do you want to be notified every time someone writes your username <b>${username}</b>...\n\nOr <b>only</b> when they quote your post or tag you with <b>@${username}</b>?`,
    {
      parse_mode: 'HTML',
      reply_markup: mentionTypeMenu,
    },
  );

  const cb = await conversation.waitForCallbackQuery(/^setup-mention-type:(all|direct)$/);
  const answer = cb.callbackQuery.data === 'setup-mention-type:all';

  await cb.answerCallbackQuery(
    answer ? 'All mentions selected' : 'Only quotes and @ tags selected',
  );
  await ctx.api.deleteMessage(ctx.chat.id, promptMsg.message_id).catch(() => {});
  return !answer;
}

async function setupConversation(
  conversation: Conversation<IMenuContext, IMenuContext>,
  ctx: IMenuContext,
): Promise<void> {
  const { username, userId } = await askForAccount(conversation, ctx);
  await conversation.external((externalCtx) => {
    externalCtx.session.username = username;
    externalCtx.session.userId = userId;
  });

  const mentionsEnabled = await askForConfirmation(conversation, ctx, 'mentions');
  await conversation.external((externalCtx) => {
    externalCtx.session.mentions = mentionsEnabled;
  });

  const onlyDirectMentions = mentionsEnabled && (await askForMentionType(conversation, ctx));
  await conversation.external((externalCtx) => {
    externalCtx.session.onlyDirectMentions = onlyDirectMentions;
  });

  const meritsEnabled = await askForConfirmation(conversation, ctx, 'merits');
  await conversation.external((externalCtx) => {
    externalCtx.session.merits = meritsEnabled;
    externalCtx.session.isGroup = false;
  });

  await conversation.external(async (externalCtx) => {
    const telegramId = String(externalCtx.chat.id);
    const userExists = await findUserByTelegramId(telegramId);

    if (userExists) {
      const updated = await updateUserByTelegramId(telegramId, {
        user_id: userId,
        username,
        enable_mentions: mentionsEnabled,
        enable_only_direct_mentions: onlyDirectMentions,
        enable_merits: meritsEnabled,
        blocked: false,
        is_group: false,
      });
      externalCtx.session.ignoreNestedQuotes = updated.enable_ignore_nested_quotes;
      externalCtx.session.newNotifications = updated.enable_new_notifications;
      externalCtx.session.modlogs = updated.enable_modlogs;
      externalCtx.session.track_topics = updated.enable_auto_track_topics;
      externalCtx.session.alternative_usernames = updated.alternative_usernames;
    } else {
      await createUser({
        user_id: userId,
        username,
        alternative_usernames: [],
        enable_mentions: mentionsEnabled,
        enable_only_direct_mentions: onlyDirectMentions,
        enable_ignore_nested_quotes: false,
        enable_new_notifications: false,
        enable_merits: meritsEnabled,
        language: 'en',
        telegram_id: telegramId,
        blocked: false,
        is_group: false,
      });
      externalCtx.session.ignoreNestedQuotes = false;
    }
  });

  await replyHtmlMenuFromConversation(conversation, ctx, mainMenuHtml, mainMenu);
}

export { setupConversation, uidHelpInlineMenu };
