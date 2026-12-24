import { afterEach, expect, jest, test } from 'bun:test';
import { conversations, createConversation } from '@grammyjs/conversations';
import { Bot } from 'grammy';
import type { BotFullInfo, InlineKeyboardMarkup, Update } from 'grammy/types';

import * as ignoredBoards from '##/domain/tracking/ignored-boards';
import * as ignoredTopics from '##/domain/tracking/ignored-topics';
import * as trackedBoards from '##/domain/tracking/tracked-boards';
import * as trackedPhrases from '##/domain/tracking/tracked-phrases';
import * as trackedTopics from '##/domain/tracking/tracked-topics';
import * as trackedUsers from '##/domain/tracking/tracked-users';
import * as ignoredUsers from '##/domain/users/ignored-users';
import * as users from '##/domain/users/users';

import { isUserMentionedInPost } from '##/platform/forum/utils';
import * as queue from '##/platform/queues/telegram';

import {
  editPreferenceConversation,
  expiredPreferenceButton,
  preferenceButtonPattern,
} from '../conversations/editPreferenceConversation';
import ignoredBoardsMenu from './ignoredBoardsMenu';
import ignoredTopicsMenu from './ignoredTopicsMenu';
import ignoredUsersMenu from './ignoredUsersMenu';
import {
  altUsernamesMenu,
  altUsernamesMenuHtml,
  minPostsMenu,
  minPostsMenuHtml,
  previewLengthMenu,
  previewLengthMenuHtml,
} from './preferencesMenu';
import trackedBoardsMenu from './trackedBoardsMenu';
import trackedPhrasesMenu from './trackedPhrasesMenu';
import trackedTopicsMenu from './trackedTopicsMenu';
import trackedUsersMenu from './trackedUsersMenu';
import type IMenuContext from '../types/IMenuContext';

afterEach(() => jest.restoreAllMocks());

function createBotHarness(initialSession: Partial<IMenuContext['session']> = {}) {
  jest
    .spyOn(queue, 'getTelegramQueue')
    .mockReturnValue({ add: jest.fn().mockResolvedValue({}) } as never);
  const calls: {
    method: string;
    text?: string;
    message_id?: number;
    parse_mode?: string;
    reply_markup?: InlineKeyboardMarkup;
  }[] = [];
  const chat = { id: 701, type: 'private' as const, first_name: 'Test' };
  const from = { id: 701, is_bot: false, first_name: 'Test' };
  let sequence = 10;

  const bot = new Bot<IMenuContext>('123:test', {
    botInfo: { id: 123, is_bot: true, username: 'test_bot' } as BotFullInfo,
    client: {
      fetch: (async (url, options) => {
        const method = String(url).split('/').at(-1)!;
        const payload = JSON.parse(String(options?.body ?? '{}'));
        if (method === 'sendMessage') payload.message_id = ++sequence;
        calls.push({ method, ...payload });
        return Response.json({
          ok: true,
          result: method === 'sendMessage' ? { chat, ...payload } : true,
        });
      }) as never,
    },
  });

  const session = { ...initialSession } as IMenuContext['session'];
  bot.use(async (ctx, next) => {
    ctx.session = session;
    await next();
  });

  const storage = new Map<string, string>();
  bot.use(
    conversations({
      storage: {
        read: (key) => (storage.has(key) ? JSON.parse(storage.get(key)!) : undefined),
        write: (key, state) => {
          storage.set(key, JSON.stringify(state));
        },
        delete: (key) => {
          storage.delete(key);
        },
      },
    }),
    createConversation(editPreferenceConversation, { id: 'editPreference' }),
  );
  bot.callbackQuery(preferenceButtonPattern, expiredPreferenceButton);

  const tap = (data: string, messageId = 10) =>
    bot.handleUpdate({
      update_id: ++sequence,
      callback_query: {
        id: String(sequence),
        chat_instance: 'test',
        data,
        from,
        message: { chat, date: 1, message_id: messageId, from: bot.botInfo },
      },
    } as Update);

  const send = (text: string) =>
    bot.handleUpdate({
      update_id: ++sequence,
      message: { chat, message_id: sequence, date: 1, from, text },
    } as Update);

  const click = (label: string, markup: InlineKeyboardMarkup, messageId = 10) => {
    const button = markup.inline_keyboard.flat().find((b) => b.text === label);
    if (!button || !('callback_data' in button)) throw new Error(`Missing button: ${label}`);
    return tap(button.callback_data, messageId);
  };

  return { bot, calls, session, tap, send, click };
}

test('previewLengthMenu preset saves to PostgreSQL and updates menu', async () => {
  let stored = 150;
  jest
    .spyOn(users, 'findUserByTelegramId')
    .mockImplementation(async () => ({ post_length: stored }) as never);
  const save = jest.spyOn(users, 'updateUserByTelegramId').mockImplementation(async (_id, data) => {
    stored = data.post_length;
    return data as never;
  });
  const { bot, calls, tap, click } = createBotHarness();
  bot.use(previewLengthMenu);
  bot.callbackQuery('open', async (ctx) => {
    await ctx.reply(await previewLengthMenuHtml(ctx), {
      parse_mode: 'HTML',
      reply_markup: previewLengthMenu,
    });
  });

  await tap('open');
  const opened = calls.find((c) => c.method === 'sendMessage')!;
  await click('300', opened.reply_markup!, opened.message_id);

  expect(save).toHaveBeenCalledWith('701', { post_length: 300 });
  const edit = calls.find((c) => c.method === 'editMessageText');
  expect(edit?.text).toContain('Current: <b>300</b>');
});

test('minPostsMenu preset saves to PostgreSQL and updates menu', async () => {
  let stored = 1;
  jest
    .spyOn(users, 'findUserByTelegramId')
    .mockImplementation(async () => ({ min_tracked_board_posts: stored }) as never);
  const save = jest.spyOn(users, 'updateUserByTelegramId').mockImplementation(async (_id, data) => {
    stored = data.min_tracked_board_posts;
    return data as never;
  });
  const { bot, calls, tap, click } = createBotHarness();
  bot.use(minPostsMenu);
  bot.callbackQuery('open', async (ctx) => {
    await ctx.reply(await minPostsMenuHtml(ctx), {
      parse_mode: 'HTML',
      reply_markup: minPostsMenu,
    });
  });

  await tap('open');
  const opened = calls.find((c) => c.method === 'sendMessage')!;
  await click('50', opened.reply_markup!, opened.message_id);

  expect(save).toHaveBeenCalledWith('701', { min_tracked_board_posts: 50 });
  const edit = calls.find((c) => c.method === 'editMessageText');
  expect(edit?.text).toContain('Current: <b>50</b>');
});

test('altUsernamesMenu escapes aliases, removes by index, and hides Add at max limit', async () => {
  const find = jest.spyOn(users, 'findUserByTelegramId').mockResolvedValue({
    telegram_id: '701',
    alternative_usernames: ['a&b', 'u2', 'u3', 'u4', 'u5'],
  } as never);
  const remove = jest.spyOn(users, 'removeUserAlternativeUsername').mockResolvedValue({
    removed: true,
    usernames: ['u2', 'u3', 'u4', 'u5'],
  });
  const { bot, calls, session, tap, click } = createBotHarness();
  bot.use(altUsernamesMenu);
  bot.callbackQuery('open', async (ctx) => {
    await ctx.reply(await altUsernamesMenuHtml(ctx), {
      parse_mode: 'HTML',
      reply_markup: altUsernamesMenu,
    });
  });

  await tap('open');
  const opened = calls.find((c) => c.method === 'sendMessage')!;
  expect(opened.text).toContain('a&amp;b');
  expect(opened.reply_markup!.inline_keyboard.flat().map((b) => b.text)).not.toContain(
    '✨ Add alias',
  );

  find.mockResolvedValue({
    telegram_id: '701',
    alternative_usernames: ['a&b', 'u2', 'u3', 'u4', 'u5'],
  } as never);
  await click('🗑️ a&b', opened.reply_markup!, opened.message_id);
  expect(remove).toHaveBeenCalledWith('701', 'a&b');
  expect(session.alternative_usernames).toEqual(['u2', 'u3', 'u4', 'u5']);
});

test('editPreferenceConversation validates postLength, minPosts, and altUsername', async () => {
  const save = jest.spyOn(users, 'updateUserByTelegramId').mockResolvedValue({} as never);
  jest.spyOn(users, 'findUserByTelegramId').mockResolvedValue({
    telegram_id: '701',
    alternative_usernames: ['second'],
  } as never);
  const addAlt = jest
    .spyOn(users, 'addUserAlternativeUsername')
    .mockResolvedValueOnce({ status: 'already_exists', usernames: ['second'] })
    .mockResolvedValueOnce({ status: 'limit_reached', usernames: ['a', 'b', 'c', 'd', 'e'] })
    .mockResolvedValueOnce({ status: 'created', usernames: ['second', 'third'] });

  const lenHarness = createBotHarness();
  lenHarness.bot.callbackQuery('go', (ctx) =>
    ctx.conversation.enter('editPreference', 'postLength'),
  );
  await lenHarness.tap('go');
  await lenHarness.send('1500');
  expect(save).not.toHaveBeenCalled();
  await lenHarness.send('250');
  expect(save).toHaveBeenCalledWith('701', { post_length: 250 });

  const minHarness = createBotHarness();
  minHarness.bot.callbackQuery('go', (ctx) => ctx.conversation.enter('editPreference', 'minPosts'));
  await minHarness.tap('go');
  await minHarness.send('-1');
  await minHarness.send('12');
  expect(save).toHaveBeenCalledWith('701', { min_tracked_board_posts: 12 });

  const altHarness = createBotHarness();
  altHarness.bot.callbackQuery('go', (ctx) =>
    ctx.conversation.enter('editPreference', 'altUsername'),
  );
  await altHarness.tap('go');
  await altHarness.send('second');
  expect(
    altHarness.calls.some((c) => c.text?.includes('already in your alternative usernames')),
  ).toBe(true);
  await altHarness.tap('go');
  await altHarness.send('sixth');
  expect(altHarness.calls.some((c) => c.text?.includes('limit of 5'))).toBe(true);
  await altHarness.tap('go');
  await altHarness.send('third');
  expect(addAlt).toHaveBeenCalledTimes(3);
  expect(altHarness.session.alternative_usernames).toEqual(['second', 'third']);
});

test('isUserMentionedInPost checks all alternative usernames', () => {
  const user = { username: 'primary', alternative_usernames: ['first_alt', 'second_alt'] };
  expect(isUserMentionedInPost('hello second_alt!', user)).toEqual({
    isMentioned: true,
    mentionType: 'alternative_username',
  });
  expect(isUserMentionedInPost('hello third_alt!', user)).toEqual({
    isMentioned: false,
    mentionType: null,
  });
});

test('ignored menus HTML-escape names, titles, and usernames', async () => {
  jest
    .spyOn(ignoredBoards, 'findIgnoredBoardsByTelegramId')
    .mockResolvedValue([
      { board_id: 1, board: { board_id: 1, name: 'Politics & <Society>' } } as never,
    ]);
  jest.spyOn(ignoredBoards, 'findOneIgnoredBoard').mockResolvedValue({
    board_id: 1,
    board: { board_id: 1, name: 'Politics & <Society>' },
  } as never);
  const bHarness = createBotHarness();
  bHarness.bot.use(ignoredBoardsMenu);
  bHarness.bot.callbackQuery('open', (ctx) =>
    ctx.reply('Boards', { reply_markup: ignoredBoardsMenu }),
  );
  await bHarness.tap('open');
  const bMenu = bHarness.calls.find((c) => c.method === 'sendMessage')!;
  await bHarness.click('1 - Politics & <Society>', bMenu.reply_markup!, bMenu.message_id);
  expect(bHarness.calls.find((c) => c.method === 'editMessageText')?.text).toContain(
    'Politics &amp; &lt;Society&gt;',
  );

  jest.spyOn(ignoredTopics, 'findIgnoredTopicsByTelegramId').mockResolvedValue([
    {
      topic_id: 7,
      post: { post_id: 70, topic_id: 7, title: 'A & <B>', author: 'Bob<1>', date: new Date() },
    } as never,
  ]);
  const selected = jest.spyOn(ignoredTopics, 'findIgnoredTopicByTopicId').mockResolvedValue({
    post: { post_id: 70, topic_id: 7, title: 'A & <B>', author: 'Bob<1>', date: new Date() },
  } as never);
  const tHarness = createBotHarness();
  tHarness.bot.use(ignoredTopicsMenu);
  tHarness.bot.callbackQuery('open', (ctx) =>
    ctx.reply('Topics', { reply_markup: ignoredTopicsMenu }),
  );
  await tHarness.tap('open');
  const tMenu = tHarness.calls.find((c) => c.method === 'sendMessage')!;
  await tHarness.click('A & <B>', tMenu.reply_markup!, tMenu.message_id);
  const tEdit = tHarness.calls.find((c) => c.method === 'editMessageText')?.text ?? '';
  expect(tEdit).toContain('A &amp; &lt;B&gt;');
  expect(selected).toHaveBeenCalledWith(7, '701');
  expect(tEdit).toContain('Bob&lt;1&gt;');

  jest
    .spyOn(ignoredUsers, 'findIgnoredUsersByTelegramId')
    .mockResolvedValue([{ id: 'u-1', username: 'user<x>&y' } as never]);
  const uHarness = createBotHarness();
  uHarness.bot.use(ignoredUsersMenu);
  uHarness.bot.callbackQuery('open', (ctx) =>
    ctx.reply('Users', { reply_markup: ignoredUsersMenu }),
  );
  await uHarness.tap('open');
  const uMenu = uHarness.calls.find((c) => c.method === 'sendMessage')!;
  await uHarness.click('user<x>&y', uMenu.reply_markup!, uMenu.message_id);
  expect(uHarness.calls.find((c) => c.method === 'editMessageText')?.text).toContain(
    'user&lt;x&gt;&amp;y',
  );
});

test('stale menu selections do not throw on null session values', async () => {
  jest
    .spyOn(trackedBoards, 'findTrackedBoardsByTelegramId')
    .mockResolvedValue([{ board_id: 1, board: { board_id: 1, name: 'Meta' } } as never]);
  jest.spyOn(trackedBoards, 'findOneTrackedBoard').mockResolvedValue(undefined);
  jest
    .spyOn(trackedPhrases, 'findTrackedPhrasesByTelegramId')
    .mockResolvedValue([{ id: 'p1', phrase: 'btc' } as never]);
  jest.spyOn(trackedPhrases, 'findTrackedPhraseById').mockResolvedValue(undefined);
  jest
    .spyOn(trackedUsers, 'findTrackedUsersByTelegramId')
    .mockResolvedValue([{ id: 'u1', username: 'alice', only_topics: false } as never]);
  jest.spyOn(trackedUsers, 'findOneTrackedUser').mockResolvedValue(undefined);
  jest.spyOn(trackedTopics, 'findTrackedTopicsByTelegramId').mockResolvedValue([
    {
      topic_id: 5,
      post: { topic_id: 5, post_id: 50, title: 'Topic 5', author: 'bob', date: new Date() },
    } as never,
  ]);
  jest.spyOn(trackedTopics, 'findTrackedTopicUsers').mockResolvedValue([]);
  jest.spyOn(trackedTopics, 'findPostByTrackedTopic').mockResolvedValue(undefined);

  for (const [menu, label, fallbackText] of [
    [trackedBoardsMenu, '1 - Meta', 'Tracked Boards'],
    [trackedPhrasesMenu, 'btc', 'Tracked Phrases'],
    [trackedUsersMenu, 'alice', 'Tracked Users'],
    [trackedTopicsMenu, 'Topic 5', 'Tracked Topics'],
  ] as const) {
    const harness = createBotHarness();
    harness.bot.use(menu);
    harness.bot.callbackQuery('open', (ctx) => ctx.reply('List', { reply_markup: menu }));
    await harness.tap('open');
    const opened = harness.calls.find((c) => c.method === 'sendMessage')!;
    await harness.click(label, opened.reply_markup!, opened.message_id);
    const edit = harness.calls.find((c) => c.method === 'editMessageText');
    expect(edit?.text).toContain(fallbackText);
  }
});
