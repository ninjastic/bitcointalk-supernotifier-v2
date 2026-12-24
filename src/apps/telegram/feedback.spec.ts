import { afterEach, expect, jest, test } from 'bun:test';
import { Bot, InlineKeyboard } from 'grammy';
import type { InlineKeyboardMarkup, Update, BotFullInfo } from 'grammy/types';
import * as ignoredBoards from '##/domain/tracking/ignored-boards';
import * as ignoredTopics from '##/domain/tracking/ignored-topics';
import * as topics from '##/domain/tracking/tracked-topics';
import * as trackedUsers from '##/domain/tracking/tracked-users';
import * as ignoredUsers from '##/domain/users/ignored-users';
import * as users from '##/domain/users/users';
import * as redis from '##/platform/cache/cache';
import logger from '##/platform/logger';
import * as queue from '##/platform/queues/telegram';
import { handleTrackTopicRepliesMenu } from './callbacks/handle-track-topic-replies';
import { handleUndo, offerUndo } from './callbacks/handle-undo';
import { deleteFeedback, FEEDBACK_SECONDS } from './feedback';
import * as matches from '##/domain/tracking/advanced-matches';
import { advancedMatchListMenu, confirmRemoveAdvancedMatchMenu } from './menus/advancedMatchesMenu';
import notificationsMenu from './menus/notificationsMenu';
import { sendRichTelegramMessage } from './send';
import type IMenuContext from './types/IMenuContext';

afterEach(() => jest.restoreAllMocks());

function firstCallback(markup: InlineKeyboardMarkup) {
  const button = markup.inline_keyboard[0][0];
  if (!('callback_data' in button)) throw new Error('Expected a callback button');
  return button.callback_data;
}

function fixture() {
  const bot = new Bot<IMenuContext>('123:test', {
    botInfo: { id: 123, is_bot: true, username: 'test_bot' } as BotFullInfo,
  });
  const calls: {
    method: string;
    text?: string;
    show_alert?: boolean;
    reply_markup?: InlineKeyboardMarkup;
  }[] = [];
  const chat = { id: 701, type: 'private' };
  const message = { message_id: 47, chat, date: 1 };
  bot.api.config.use(async (_prev, method, payload) => {
    calls.push({ method, ...payload } as (typeof calls)[number]);
    return { ok: true, result: (method === 'sendMessage' ? message : true) as never };
  });
  const session = { mentions: false } as IMenuContext['session'];
  bot.use(async (ctx, next) => {
    ctx.session = session;
    await next();
  });
  handleTrackTopicRepliesMenu(bot);
  handleUndo(bot);
  const tap = (data: string, keyboard?: InlineKeyboardMarkup, actor = 701) =>
    bot.handleUpdate({
      update_id: 1,
      callback_query: {
        id: 'callback',
        data,
        from: { id: actor, is_bot: false, first_name: 'Test' },
        message: { ...message, reply_markup: keyboard },
        chat_instance: 'test',
      },
    } as Update);
  return { bot, calls, tap, session };
}

test('missing and foreign cached requests only answer the callback', async () => {
  const { calls, tap } = fixture();
  const recover = jest.spyOn(redis.cache, 'recover').mockResolvedValue(null);
  const add = jest.spyOn(topics, 'addTrackedTopic').mockResolvedValue({} as never);
  await tap('add-tt');
  recover.mockResolvedValueOnce(null).mockResolvedValueOnce({ telegram_id: '702', topic_id: 99 });
  await tap('add-tt');
  expect(add).not.toHaveBeenCalled();
  expect(calls).toHaveLength(2);
  for (const call of calls)
    expect(call).toMatchObject({
      method: 'answerCallbackQuery',
      show_alert: true,
      text: expect.stringContaining('/menu'),
    });
});

test('tracking acknowledges before work and edits only the original action', async () => {
  const { calls, tap } = fixture();
  const recover = jest
    .spyOn(redis.cache, 'recover')
    .mockResolvedValue({ telegram_id: '701', topic_id: 99 });
  jest.spyOn(topics, 'addTrackedTopic').mockImplementation(async () => {
    expect(calls.map((c) => c.method)).toEqual(['answerCallbackQuery']);
    return {} as never;
  });
  const keyboard = new InlineKeyboard().text('Track', 'add-tt');
  await tap('add-tt', keyboard);
  expect(recover).toHaveBeenCalledWith('autoTrackTopic:701:47');
  expect(topics.addTrackedTopic).toHaveBeenCalledWith(99, '701');
  expect(calls.map((c) => c.method)).toEqual(['answerCallbackQuery', 'editMessageReplyMarkup']);
  expect(calls[1].reply_markup?.inline_keyboard).toEqual([
    [{ text: '✓ Tracking', callback_data: 'tracked-tt' }],
  ]);
  await tap('tracked-tt');
  expect(calls.at(-1)?.method).toBe('answerCallbackQuery');
  expect(topics.addTrackedTopic).toHaveBeenCalledTimes(1);
});

test('legacy requests handle existing subscriptions and failed tracking separately', async () => {
  const { calls, tap } = fixture();
  jest.spyOn(logger, 'error').mockImplementation(() => {});
  jest
    .spyOn(redis.cache, 'recover')
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ telegram_id: '701', topic_id: 99 })
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ telegram_id: '701', topic_id: 99 });
  jest
    .spyOn(topics, 'addTrackedTopic')
    .mockResolvedValueOnce({ status: 'already_tracked' })
    .mockRejectedValueOnce(new Error('internal details'));
  await tap('add-tt');
  await tap('add-tt');
  expect(redis.cache.recover).toHaveBeenCalledWith('autoTrackTopic:47');
  expect(calls.map((c) => c.method)).toEqual([
    'answerCallbackQuery',
    'editMessageReplyMarkup',
    'answerCallbackQuery',
    'sendMessage',
  ]);
  expect(calls.at(-1)?.text).toContain('try again');
  expect(calls.at(-1)?.text).not.toContain('internal details');
});

test('a notification toggle updates the keyboard with one toast', async () => {
  const { bot, calls, tap, session } = fixture();
  jest.spyOn(users, 'updateUserNotification').mockResolvedValue({} as never);
  bot.use(notificationsMenu);
  bot.callbackQuery('open', (ctx) => ctx.reply('Settings', { reply_markup: notificationsMenu }));
  await tap('open');
  const button = firstCallback(calls[0].reply_markup!);
  calls.length = 0;
  await tap(button);
  expect(session.mentions).toBe(true);
  expect(users.updateUserNotification).toHaveBeenCalledWith('701', 'mentions', true);
  expect(calls.map((c) => c.method)).toEqual(['answerCallbackQuery', 'editMessageReplyMarkup']);
  expect(calls[0].text).toBe('Enabled');
});

test('undo is scoped to the actor, expires and restores the user filter only once', async () => {
  const { bot, calls, tap } = fixture();
  const add = jest.fn().mockResolvedValue({});
  jest.spyOn(queue, 'getTelegramQueue').mockReturnValue({ add } as never);
  const save = jest.spyOn(redis.cache, 'save').mockResolvedValue('OK');
  const restore = jest.spyOn(trackedUsers, 'saveTrackedUser').mockResolvedValue({} as never);
  bot.callbackQuery('remove', (ctx) =>
    offerUndo(ctx, { kind: 'user', username: 'sam', only_topics: true }, 'sam'),
  );
  await tap('remove');
  const data = firstCallback(calls[0].reply_markup!);
  const [key, value, mode, seconds] = save.mock.calls[0];
  expect(key).toBe('telegramUndo:701:701:' + data.slice(5));
  expect([mode, seconds]).toEqual(['EX', FEEDBACK_SECONDS]);
  expect(add).toHaveBeenCalledWith(
    'deleteFeedback',
    { chatId: 701, messageId: 47 },
    { delay: FEEDBACK_SECONDS * 1000, removeOnComplete: true },
  );
  const pending = new Map([[key, JSON.stringify(value)]]);
  jest.spyOn(redis, 'getRedisClient').mockReturnValue({
    getdel: async (id: string) => {
      const result = pending.get(id);
      pending.delete(id);
      return result;
    },
  } as never);
  await tap(data, undefined, 702);
  expect(restore).not.toHaveBeenCalled();
  await tap(data);
  await tap(data);
  expect(restore).toHaveBeenCalledTimes(1);
  expect(restore).toHaveBeenCalledWith({ telegram_id: '701', username: 'sam', only_topics: true });
  expect(calls.filter((c) => c.method === 'deleteMessage')).toHaveLength(1);
  expect(calls.at(-1)?.show_alert).toBe(true);
});

test('undo leaves a re-added subscription intact and reports it', async () => {
  const { calls, tap } = fixture();
  jest.spyOn(redis, 'getRedisClient').mockReturnValue({
    getdel: async () => JSON.stringify({ kind: 'user', username: 'sam', only_topics: true }),
  } as never);
  jest.spyOn(trackedUsers, 'saveTrackedUser').mockResolvedValue({ status: 'already_tracked' });
  await tap('undo:' + crypto.randomUUID());
  expect(calls.map((c) => c.method)).toEqual(['answerCallbackQuery', 'deleteMessage']);
  expect(calls[0].text).toContain('current settings were kept');
});

test('cleanup tolerates a message already deleted by Undo and retries other failures', async () => {
  const api = {
    deleteMessage: jest
      .fn()
      .mockRejectedValueOnce({ description: 'Bad Request: message to delete not found' })
      .mockRejectedValueOnce(new Error('offline')),
  };
  await deleteFeedback(api as never, 701, 47);
  await expect(deleteFeedback(api as never, 701, 47)).rejects.toThrow('offline');
});

test('ordinary notifications are delivered without an inline keyboard', async () => {
  const { bot, calls } = fixture();
  jest.spyOn(users, 'findUserByTelegramId').mockResolvedValue(undefined);
  await sendRichTelegramMessage({ instance: bot } as never, '701', 'Post');
  expect(calls[0].method).toBe('sendMessage');
  expect(calls[0].reply_markup).toBeUndefined();
});

test('removing an advanced rule preserves every filter for Undo', async () => {
  const { bot, calls, tap, session } = fixture();
  session.advancedMatchCurrentMatchId = 'rule-1';
  const save = jest.spyOn(redis.cache, 'save').mockResolvedValue('OK');
  jest.spyOn(queue, 'getTelegramQueue').mockReturnValue({ add: jest.fn() } as never);
  jest.spyOn(matches, 'findAdvancedMatchesByTelegramId').mockResolvedValue([]);
  jest.spyOn(matches, 'removeAdvancedMatch').mockResolvedValue({
    name: 'News',
    only_topics: true,
    title_regex: 'bitcoin',
    content_regex: 'fees',
    boards: [{ board_id: 2 }],
    topics: [{ topic_id: 5 }],
    authors: [{ author: 'sam' }],
  } as never);
  bot.use(advancedMatchListMenu);
  bot.callbackQuery('confirm', (ctx) =>
    ctx.reply('Remove?', { reply_markup: confirmRemoveAdvancedMatchMenu }),
  );
  await tap('confirm');
  await tap(firstCallback(calls[0].reply_markup!));
  expect(matches.removeAdvancedMatch).toHaveBeenCalledWith('rule-1', '701');
  expect(save.mock.calls[0][1]).toEqual({
    kind: 'rule',
    rule: {
      name: 'News',
      only_topics: true,
      title_regex: 'bitcoin',
      content_regex: 'fees',
      board_ids: [2],
      topic_ids: [5],
      authors: ['sam'],
    },
  });
});

test.each([
  ['ignored_board', { kind: 'ignored_board', board_id: 9 }],
  ['ignored_topic', { kind: 'ignored_topic', topic_id: 42 }],
  ['ignored_user', { kind: 'ignored_user', username: 'spammer' }],
  ['topic_author', { kind: 'topic_author', topic_id: 42, username: 'alice' }],
] as const)('undo restores %s and maps duplicates cleanly', async (_label, payload) => {
  const { calls, tap } = fixture();
  const addBoard = jest
    .spyOn(ignoredBoards, 'batchAddIgnoredBoards')
    .mockResolvedValue({ status: 'already_tracked' });
  const addTopic = jest
    .spyOn(ignoredTopics, 'addIgnoredTopic')
    .mockRejectedValue(new Error('Topic already being ignored.'));
  const addUser = jest
    .spyOn(ignoredUsers, 'addIgnoredUser')
    .mockRejectedValue(new Error('User already being ignored.'));
  const addAuthor = jest
    .spyOn(topics, 'createTrackedTopicUser')
    .mockRejectedValue(new Error('User already exists in the specified tracked topic'));

  jest.spyOn(redis, 'getRedisClient').mockReturnValue({
    getdel: async () => JSON.stringify(payload),
  } as never);

  await tap('undo:' + crypto.randomUUID());
  expect(calls.map((c) => c.method)).toEqual(['answerCallbackQuery', 'deleteMessage']);
  expect(calls[0].text).toContain('current settings were kept');
  if (payload.kind === 'ignored_board') {
    expect(addBoard).toHaveBeenCalledWith([{ telegram_id: '701', board_id: 9 }]);
  } else if (payload.kind === 'ignored_topic') {
    expect(addTopic).toHaveBeenCalledWith(42, '701');
  } else if (payload.kind === 'ignored_user') {
    expect(addUser).toHaveBeenCalledWith('spammer', '701');
  } else if (payload.kind === 'topic_author') {
    expect(addAuthor).toHaveBeenCalledWith({
      telegram_id: '701',
      topic_id: 42,
      username: 'alice',
    });
  }
});
