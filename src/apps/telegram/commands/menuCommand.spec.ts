import { afterEach, expect, jest, test } from 'bun:test';
import { Bot } from 'grammy';
import type { BotFullInfo, InlineKeyboardMarkup, Update } from 'grammy/types';

import * as topics from '##/domain/tracking/tracked-topics';
import * as trackedUsers from '##/domain/tracking/tracked-users';
import * as redis from '##/platform/cache/cache';
import logger from '##/platform/logger';
import * as queue from '##/platform/queues/telegram';

import { handleTrackTopicRepliesMenu } from '../callbacks/handle-track-topic-replies';
import { handleUndo } from '../callbacks/handle-undo';
import { mainMenu } from '../menus/mainMenu';
import type IMenuContext from '../types/IMenuContext';
import menuCommand, { TOPIC_MENU_NOTICE_SECONDS } from './menuCommand';

afterEach(() => jest.restoreAllMocks());

type ApiCall = {
  method: string;
  chat_id?: number;
  text?: string;
  parse_mode?: string;
  disable_notification?: boolean;
  message_id?: number;
  message_thread_id?: number;
  show_alert?: boolean;
  reply_markup?: InlineKeyboardMarkup;
};

function createFixture(chatType: 'private' | 'supergroup' = 'private') {
  const calls: ApiCall[] = [];
  const add = jest.fn().mockResolvedValue({});
  jest.spyOn(queue, 'getTelegramQueue').mockReturnValue({ add } as never);

  const chat =
    chatType === 'supergroup'
      ? { id: -901, type: 'supergroup' as const, title: 'Alerts' }
      : { id: 701, type: 'private' as const, first_name: 'Alice' };
  const from = { id: 701, is_bot: false, first_name: 'Alice', username: 'alice' };

  let seq = 100;
  const bot = new Bot<IMenuContext>('123:test', {
    botInfo: { id: 123, is_bot: true, username: 'test_bot' } as BotFullInfo,
    client: {
      fetch: (async (url, options) => {
        const method = String(url).split('/').at(-1) ?? '';
        const payload = options?.body
          ? (JSON.parse(String(options.body)) as ApiCall)
          : ({} as ApiCall);
        const messageId = method === 'sendMessage' ? ++seq : payload.message_id;
        calls.push({
          ...payload,
          method,
          ...(messageId !== undefined && { message_id: messageId }),
        });
        return Response.json({
          ok: true,
          result:
            method === 'sendMessage' ? { ...payload, chat, date: 1, message_id: messageId } : true,
        });
      }) as never,
    },
  });

  const session = {
    username: 'Alice',
    isGroup: chatType === 'supergroup',
    mentions: false,
    onlyDirectMentions: false,
    ignoreNestedQuotes: false,
    newNotifications: false,
    merits: false,
    modlogs: false,
    track_topics: false,
  } as IMenuContext['session'];

  bot.use(async (ctx, next) => {
    ctx.session = session;
    await next();
  });
  handleTrackTopicRepliesMenu(bot);
  handleUndo(bot);
  bot.use(mainMenu);
  bot.command('menu', menuCommand);

  const sendMenu = (options: { message_thread_id?: number; is_topic_message?: boolean } = {}) =>
    bot.handleUpdate({
      update_id: ++seq,
      message: {
        message_id: seq,
        chat,
        from,
        date: 1,
        text: '/menu',
        entities: [{ type: 'bot_command', offset: 0, length: 5 }],
        ...options,
      },
    } as Update);

  const tap = (
    data: string,
    messageId: number,
    options: { message_thread_id?: number; is_topic_message?: boolean } = {},
  ) =>
    bot.handleUpdate({
      update_id: ++seq,
      callback_query: {
        id: `cb-${seq}`,
        chat_instance: 'test',
        data,
        from,
        message: {
          message_id: messageId,
          chat,
          date: 1,
          ...options,
        },
      },
    } as Update);

  return { calls, add, sendMenu, tap };
}

test('/menu in private General sends the menu to General without a notice', async () => {
  const { calls, add, sendMenu } = createFixture('private');
  await sendMenu();

  const sent = calls.filter((c) => c.method === 'sendMessage');
  expect(sent).toHaveLength(1);
  expect(sent[0].parse_mode).toBe('HTML');
  expect(sent[0].message_thread_id).toBeUndefined();
  expect(sent[0].reply_markup?.inline_keyboard.length).toBeGreaterThan(0);
  expect(add).not.toHaveBeenCalled();
});

test('/menu in private General reply with thread id but is_topic_message false stays in General', async () => {
  const { calls, add, sendMenu } = createFixture('private');
  await sendMenu({ message_thread_id: 55, is_topic_message: false });

  const sent = calls.filter((c) => c.method === 'sendMessage');
  expect(sent).toHaveLength(1);
  expect(sent[0].parse_mode).toBe('HTML');
  expect(sent[0].message_thread_id).toBeUndefined();
  expect(sent[0].reply_markup?.inline_keyboard.length).toBeGreaterThan(0);
  expect(add).not.toHaveBeenCalled();
});

test('/menu in a private topic sends an auto-deleting notice then opens the menu in General', async () => {
  const { calls, add, sendMenu } = createFixture('private');
  await sendMenu({ message_thread_id: 12000, is_topic_message: true });

  const sent = calls.filter((c) => c.method === 'sendMessage');
  expect(sent).toHaveLength(2);

  expect(sent[0].message_thread_id).toBe(12000);
  expect(sent[0].disable_notification).toBe(true);
  expect(sent[0].text).toContain('/menu');
  expect(sent[0].text).toContain('"All" tab');

  expect(sent[1].parse_mode).toBe('HTML');
  expect(sent[1].message_thread_id).toBeUndefined();
  expect(sent[1].reply_markup?.inline_keyboard.length).toBeGreaterThan(0);
  expect(sent[1].message_id!).toBeGreaterThan(sent[0].message_id!);

  expect(add).toHaveBeenCalledTimes(1);
  expect(add).toHaveBeenCalledWith(
    'deleteFeedback',
    { chatId: 701, messageId: sent[0].message_id },
    { delay: TOPIC_MENU_NOTICE_SECONDS * 1000, removeOnComplete: true },
  );
});

test('/menu in a private topic still opens General if scheduling the notice deletion fails', async () => {
  const warn = jest.spyOn(logger, 'warn').mockImplementation(() => {});
  const { calls, add, sendMenu } = createFixture('private');
  add.mockRejectedValueOnce(new Error('redis down'));

  await sendMenu({ message_thread_id: 12000, is_topic_message: true });

  const sent = calls.filter((c) => c.method === 'sendMessage');
  expect(sent).toHaveLength(2);
  expect(sent[0].message_thread_id).toBe(12000);
  expect(sent[0].disable_notification).toBe(true);
  expect(sent[1].parse_mode).toBe('HTML');
  expect(sent[1].message_thread_id).toBeUndefined();
  expect(sent[1].reply_markup?.inline_keyboard.length).toBeGreaterThan(0);
  expect(sent[1].message_id!).toBeGreaterThan(sent[0].message_id!);
  expect(warn).toHaveBeenCalledWith(
    expect.objectContaining({ chatId: 701 }),
    'Could not send /menu topic notice',
  );
});

test('/menu in a supergroup forum topic replies inside that topic', async () => {
  const { calls, add, sendMenu } = createFixture('supergroup');
  await sendMenu({ message_thread_id: 7, is_topic_message: true });

  const sent = calls.filter((c) => c.method === 'sendMessage');
  expect(sent).toHaveLength(1);
  expect(sent[0].parse_mode).toBe('HTML');
  expect(sent[0].message_thread_id).toBe(7);
  expect(sent[0].reply_markup?.inline_keyboard.length).toBeGreaterThan(0);
  expect(add).not.toHaveBeenCalled();
});

test('inline quick-action callbacks keep working inside private notification topics', async () => {
  const { calls, tap } = createFixture('private');
  const topicOptions = { message_thread_id: 12000, is_topic_message: true };

  jest.spyOn(redis.cache, 'recover').mockResolvedValue({ telegram_id: '701', topic_id: 99 });
  jest.spyOn(topics, 'addTrackedTopic').mockResolvedValue({} as never);

  await tap('add-tt', 47, topicOptions);
  expect(calls.map((c) => c.method)).toEqual(['answerCallbackQuery', 'editMessageReplyMarkup']);
  expect(calls[1].reply_markup?.inline_keyboard).toEqual([
    [{ text: '✓ Tracking', callback_data: 'tracked-tt' }],
  ]);

  calls.length = 0;
  jest.spyOn(redis, 'getRedisClient').mockReturnValue({
    getdel: async () => JSON.stringify({ kind: 'user', username: 'sam', only_topics: true }),
  } as never);
  const restore = jest.spyOn(trackedUsers, 'saveTrackedUser').mockResolvedValue({} as never);

  await tap(`undo:${crypto.randomUUID()}`, 48, topicOptions);
  expect(restore).toHaveBeenCalledWith({ telegram_id: '701', username: 'sam', only_topics: true });
  expect(calls.map((c) => c.method)).toEqual(['answerCallbackQuery', 'deleteMessage']);
  expect(calls.some((c) => c.method === 'sendMessage')).toBe(false);
});
