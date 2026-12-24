import { afterEach, beforeEach, expect, jest, test } from 'bun:test';
import * as runner from '@grammyjs/runner';
import { Api, Bot } from 'grammy';
import Redis from 'ioredis';

import * as forumAccount from '##/domain/users/forum-account';
import * as users from '##/domain/users/users';
import * as redisCache from '##/platform/cache/cache';
import logger from '##/platform/logger';
import TelegramBot from './bot';
import setMeritCommand from './commands/setMeritCommand';
import { setupConversation } from './conversations/setupConversation';
import { sendApiNotification } from './notifications/send-api-notification';

const originalToken = process.env.TELEGRAM_BOT_TOKEN;

beforeEach(() => {
  process.env.TELEGRAM_BOT_TOKEN = '123:test';
  jest.useFakeTimers();
  jest.spyOn(Redis.prototype, 'connect').mockResolvedValue(undefined);
  jest.spyOn(runner, 'run').mockReturnValue({} as runner.RunnerHandle);
  jest.spyOn(logger, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  if (originalToken === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
  else process.env.TELEGRAM_BOT_TOKEN = originalToken;
});

function startBot() {
  const bot = new TelegramBot();
  expect(runner.run).toHaveBeenCalledWith(bot.instance);
  return bot;
}

test('a queued alert is sent while command menu publication keeps failing', async () => {
  const publish = jest
    .spyOn(Api.prototype, 'setMyCommands')
    .mockRejectedValue(new Error('offline'));
  const command = jest.spyOn(Bot.prototype, 'command');
  const bot = startBot();
  expect(command).toHaveBeenCalledWith('alert', expect.any(Function));
  expect(command).not.toHaveBeenCalledWith('newnotifications', expect.any(Function));

  await jest.advanceTimersByTimeAsync(500);
  jest.spyOn(users, 'findUserByTelegramId').mockResolvedValue(undefined);
  const send = jest
    .spyOn(bot.instance.api, 'sendMessage')
    .mockResolvedValue({ message_id: 42 } as never);
  const job = { progress: 0, updateProgress: jest.fn(async () => {}) };
  await sendApiNotification({ bot, job, telegramId: '701', message: 'test alert' });
  expect(send).toHaveBeenCalledWith('701', 'test alert', { parse_mode: 'HTML' });
  expect(job.updateProgress).toHaveBeenLastCalledWith(
    expect.objectContaining({ state: 'sent', message_id: 42 }),
  );

  await jest.runAllTimersAsync();
  expect(publish).toHaveBeenCalledTimes(5);
  expect(command.mock.calls.filter(([name]) => name === 'alert')).toHaveLength(1);
  expect(send).toHaveBeenCalledTimes(1);
});

test('menu retries back off, honor retry_after and stop on success', async () => {
  const publish = jest
    .spyOn(Api.prototype, 'setMyCommands')
    .mockRejectedValueOnce(Object.assign(new Error('unavailable'), { error_code: 503 }))
    .mockRejectedValueOnce(new Error('timeout'))
    .mockRejectedValueOnce(
      Object.assign(new Error('rate limited'), {
        error_code: 429,
        parameters: { retry_after: 10 },
      }),
    )
    .mockResolvedValue(true);
  startBot();
  expect(publish.mock.calls[0][0].map(({ command }) => command)).toEqual([
    'menu',
    'actions',
    'help',
  ]);
  for (const delay of [1000, 2000, 10000]) {
    const attempts = publish.mock.calls.length;
    await jest.advanceTimersByTimeAsync(delay - 1);
    expect(publish).toHaveBeenCalledTimes(attempts);
    await jest.advanceTimersByTimeAsync(1);
    expect(publish).toHaveBeenCalledTimes(attempts + 1);
  }
  await jest.runAllTimersAsync();
  expect(publish).toHaveBeenCalledTimes(4);
});

test('a permanent menu rejection is logged once without retrying', async () => {
  const publish = jest
    .spyOn(Api.prototype, 'setMyCommands')
    .mockRejectedValue(Object.assign(new Error('invalid command'), { error_code: 400 }));
  startBot();
  await jest.runAllTimersAsync();
  expect(publish).toHaveBeenCalledTimes(1);
  expect(logger.warn).toHaveBeenCalledTimes(1);
});

test('/reset exits an active private setup conversation so subsequent commands work', async () => {
  jest.useRealTimers();
  jest.spyOn(Api.prototype, 'setMyCommands').mockResolvedValue(true);
  jest.spyOn(users, 'findUserByTelegramId').mockResolvedValue(undefined);

  const store = new Map<string, string>();
  jest.spyOn(Redis.prototype, 'get').mockImplementation(async function (this: Redis, key: string) {
    return store.get(`${this.options.db}:${key}`) ?? null;
  });
  jest.spyOn(Redis.prototype, 'set').mockImplementation(async function (
    this: Redis,
    key: string,
    value: string,
  ) {
    store.set(`${this.options.db}:${key}`, value);
    return 'OK';
  } as never);
  jest.spyOn(Redis.prototype, 'del').mockImplementation(async function (
    this: Redis,
    ...keys: string[]
  ) {
    let deleted = 0;
    for (const key of keys) {
      if (store.delete(`${this.options.db}:${key}`)) deleted++;
    }
    return deleted;
  } as never);

  const bot = startBot();
  const chat = { id: 701, type: 'private' as const, first_name: 'Test' };
  const from = { id: 701, is_bot: false, first_name: 'Test' };
  bot.instance.botInfo = {
    id: 123,
    is_bot: true,
    first_name: 'Bot',
    username: 'test_bot',
  } as never;

  const sentTexts: string[] = [];
  let seq = 1;
  (bot.instance as unknown as { clientConfig: { fetch: unknown } }).clientConfig = {
    fetch: async (url: unknown, options?: { body?: unknown }) => {
      const method = String(url).split('/').at(-1) ?? '';
      const payload = options?.body ? JSON.parse(String(options.body)) : {};
      if (method === 'sendMessage') {
        const text = payload.text ?? '';
        sentTexts.push(text);
        return Response.json({
          ok: true,
          result: { message_id: ++seq, chat, date: 1, text },
        });
      }
      return Response.json({ ok: true, result: true });
    },
  };

  const sendCommand = (text: string) =>
    bot.instance.handleUpdate({
      update_id: ++seq,
      message: {
        message_id: seq,
        from,
        chat,
        date: 1,
        text,
        entities: [{ offset: 0, length: text.length, type: 'bot_command' }],
      },
    } as never);

  await sendCommand('/start');
  expect(sentTexts).toContain('What is your BitcoinTalk username?');
  expect(store.has('2:701')).toBe(true);

  sentTexts.length = 0;
  await sendCommand('/reset');
  expect(sentTexts).toContain('Reset...');
  expect(store.has('2:701')).toBe(false);

  sentTexts.length = 0;
  await sendCommand('/help');
  expect(sentTexts.some((text) => text.startsWith('<b>Commands</b>'))).toBe(true);
  expect(sentTexts).not.toContain('What is your BitcoinTalk username?');
});

test('setMeritCommand saves merit count under chat ID instead of sender ID', async () => {
  jest.useRealTimers();
  const save = jest.spyOn(redisCache.cache, 'save').mockResolvedValue('OK');
  const reply = jest.fn(async () => ({}));
  await setMeritCommand({
    match: ['setmerit 250', '250'],
    chat: { id: -100555 },
    msg: { from: { id: 999 }, chat: { id: -100555 } },
    reply,
  } as never);
  expect(save).toHaveBeenCalledWith('meritCount:-100555', 250);
  expect(reply).toHaveBeenCalledWith('Done! Your merit count is now: <b>250</b>', {
    parse_mode: 'HTML',
  });
});

test('/start on an existing private account preserves config, unblocks, and offers setup choice', async () => {
  jest.useRealTimers();
  jest.spyOn(Api.prototype, 'setMyCommands').mockResolvedValue(true);
  const existingUser = {
    telegram_id: '701',
    username: 'Alice<BT>',
    user_id: 42,
    enable_mentions: true,
    enable_merits: true,
    enable_modlogs: true,
    enable_auto_track_topics: true,
    enable_only_direct_mentions: true,
    enable_ignore_nested_quotes: true,
    enable_new_notifications: true,
    alternative_usernames: ['ally', 'al2'],
    blocked: true,
    is_group: false,
  };
  jest.spyOn(users, 'findUserByTelegramId').mockResolvedValue(existingUser as never);
  const update = jest
    .spyOn(users, 'updateUserByTelegramId')
    .mockResolvedValue(existingUser as never);

  const store = new Map<string, string>();
  jest.spyOn(Redis.prototype, 'get').mockImplementation(async function (this: Redis, key: string) {
    return store.get(`${this.options.db}:${key}`) ?? null;
  });
  jest.spyOn(Redis.prototype, 'set').mockImplementation(async function (
    this: Redis,
    key: string,
    value: string,
  ) {
    store.set(`${this.options.db}:${key}`, value);
    return 'OK';
  } as never);
  jest.spyOn(Redis.prototype, 'del').mockImplementation(async function (
    this: Redis,
    ...keys: string[]
  ) {
    let deleted = 0;
    for (const key of keys) {
      if (store.delete(`${this.options.db}:${key}`)) deleted++;
    }
    return deleted;
  } as never);

  const bot = startBot();
  const chat = { id: 701, type: 'private' as const, first_name: 'Alice' };
  const from = { id: 701, is_bot: false, first_name: 'Alice' };
  bot.instance.botInfo = {
    id: 123,
    is_bot: true,
    first_name: 'Bot',
    username: 'test_bot',
  } as never;

  const calls: { method: string; payload: Record<string, unknown> }[] = [];
  let seq = 1;
  (bot.instance as unknown as { clientConfig: { fetch: unknown } }).clientConfig = {
    fetch: async (url: unknown, options?: { body?: unknown }) => {
      const method = String(url).split('/').at(-1) ?? '';
      const payload = options?.body ? JSON.parse(String(options.body)) : {};
      calls.push({ method, payload });
      if (method === 'sendMessage') {
        return Response.json({
          ok: true,
          result: { message_id: ++seq, chat, date: 1, text: payload.text ?? '' },
        });
      }
      return Response.json({ ok: true, result: true });
    },
  };

  await bot.instance.handleUpdate({
    update_id: ++seq,
    message: {
      message_id: seq,
      from,
      chat,
      date: 1,
      text: '/start',
      entities: [{ offset: 0, length: 6, type: 'bot_command' }],
    },
  } as never);

  expect(update).toHaveBeenCalledWith('701', { blocked: false });
  const welcome = calls.find((c) => c.method === 'sendMessage');
  expect(welcome).toBeDefined();
  expect(welcome!.payload.text).toContain('Alice&lt;BT&gt;');
  expect(welcome!.payload.text).toContain('Your current settings were kept.');
  expect(store.has('2:701')).toBe(false);
  expect(
    (
      welcome!.payload.reply_markup as {
        inline_keyboard: { text: string; callback_data: string }[][];
      }
    ).inline_keyboard[0].map((b) => b.callback_data),
  ).toEqual(['start:menu', 'start:setup']);

  calls.length = 0;
  await bot.instance.handleUpdate({
    update_id: ++seq,
    callback_query: {
      id: 'cb-setup',
      chat_instance: 'test',
      data: 'start:setup',
      from,
      message: { message_id: 2, chat, date: 1 },
    },
  } as never);

  expect(calls.some((c) => c.method === 'deleteMessage')).toBe(true);
  expect(
    calls.some((c) => c.method === 'sendMessage' && String(c.payload.text).includes('username?')),
  ).toBe(true);
  expect(store.has('2:701')).toBe(true);
});

test('setupConversation preserves existing settings and runs DB calls in conversation.external', async () => {
  jest.useRealTimers();
  jest.spyOn(forumAccount, 'findForumUid').mockResolvedValue(42);
  const existing = {
    telegram_id: '701',
    username: 'OldName',
    user_id: 42,
    alternative_usernames: ['alias1', 'alias2'],
    enable_ignore_nested_quotes: true,
    enable_new_notifications: true,
    enable_modlogs: true,
    enable_auto_track_topics: true,
    enable_topics: true,
  };
  const find = jest.spyOn(users, 'findUserByTelegramId').mockResolvedValue(existing as never);
  const update = jest.spyOn(users, 'updateUserByTelegramId').mockResolvedValue(existing as never);

  let externalCalls = 0;
  const inputs = ['NewName'];
  const callbacks = [
    'setup-confirm:yes',
    'setup-mentions:yes',
    'setup-mention-type:direct',
    'setup-merits:no',
  ];
  const ctx = {
    session: {
      username: 'OldName',
      userId: 42,
      ignoreNestedQuotes: true,
      alternative_usernames: ['alias1', 'alias2'],
    },
    chat: { id: 701 },
    from: { id: 701 },
    reply: async () => ({ message_id: 42, chat: { id: 701 } }),
    api: { deleteMessage: async () => {} },
  };
  const convo = {
    form: { text: async () => inputs.shift() },
    external: async (fn: (c: unknown) => unknown) => {
      externalCalls++;
      return fn(ctx);
    },
    waitForCallbackQuery: async (pattern: RegExp) => {
      const data = callbacks.shift()!;
      expect(data).toMatch(pattern);
      return { callbackQuery: { data }, answerCallbackQuery: async () => {} };
    },
  };

  await setupConversation(convo as never, ctx as never);

  expect(externalCalls).toBeGreaterThanOrEqual(6);
  expect(find).toHaveBeenCalledWith('701');
  expect(update).toHaveBeenCalledWith('701', {
    user_id: 42,
    username: 'NewName',
    enable_mentions: true,
    enable_only_direct_mentions: true,
    enable_merits: false,
    blocked: false,
    is_group: false,
  });
  expect(ctx.session.ignoreNestedQuotes).toBe(true);
  expect(ctx.session.alternative_usernames).toEqual(['alias1', 'alias2']);
});

test('/start initializes and unblocks supergroup chats for admins', async () => {
  jest.useRealTimers();
  jest.spyOn(Api.prototype, 'setMyCommands').mockResolvedValue(true);
  jest.spyOn(users, 'findUserByTelegramId').mockResolvedValue(undefined);
  const findGroup = jest
    .spyOn(users, 'findOneUser')
    .mockResolvedValue({ telegram_id: '-100999', is_group: true } as never);
  const update = jest.spyOn(users, 'updateUserByTelegramId').mockResolvedValue({} as never);

  const bot = startBot();
  const chat = { id: -100999, type: 'supergroup' as const, title: 'Alerts' };
  const from = { id: 701, is_bot: false, first_name: 'Admin' };
  bot.instance.botInfo = {
    id: 123,
    is_bot: true,
    first_name: 'Bot',
    username: 'test_bot',
  } as never;

  const sentTexts: string[] = [];
  let seq = 1;
  (bot.instance as unknown as { clientConfig: { fetch: unknown } }).clientConfig = {
    fetch: async (url: unknown, options?: { body?: unknown }) => {
      const method = String(url).split('/').at(-1) ?? '';
      const payload = options?.body ? JSON.parse(String(options.body)) : {};
      if (method === 'getChatMember') {
        return Response.json({ ok: true, result: { status: 'administrator', user: from } });
      }
      if (method === 'sendMessage') {
        sentTexts.push(payload.text ?? '');
        return Response.json({
          ok: true,
          result: { message_id: ++seq, chat, date: 1, text: payload.text ?? '' },
        });
      }
      return Response.json({ ok: true, result: true });
    },
  };

  jest.spyOn(Redis.prototype, 'get').mockResolvedValue(null);
  jest.spyOn(Redis.prototype, 'set').mockResolvedValue('OK' as never);
  jest.spyOn(Redis.prototype, 'del').mockResolvedValue(0 as never);

  await bot.instance.handleUpdate({
    update_id: ++seq,
    message: {
      message_id: seq,
      from,
      chat,
      date: 1,
      text: '/start',
      entities: [{ offset: 0, length: 6, type: 'bot_command' }],
    },
  } as never);

  expect(findGroup).toHaveBeenCalledWith({ telegram_id: '-100999', is_group: true });
  expect(update).toHaveBeenCalledWith('-100999', { blocked: false });
  expect(sentTexts.some((t) => t.includes('What would you like to manage?'))).toBe(true);
});

test('versioned conversation storage ignores v0 state and writes v1 state', async () => {
  jest.useRealTimers();
  jest.spyOn(Api.prototype, 'setMyCommands').mockResolvedValue(true);
  jest.spyOn(users, 'findUserByTelegramId').mockResolvedValue(undefined);

  const store = new Map<string, string>();
  store.set('2:701', JSON.stringify({ version: [0, 0], state: { addTrackedBoard: [{}] } }));

  jest.spyOn(Redis.prototype, 'get').mockImplementation(async function (this: Redis, key: string) {
    return store.get(`${this.options.db}:${key}`) ?? null;
  });
  jest.spyOn(Redis.prototype, 'set').mockImplementation(async function (
    this: Redis,
    key: string,
    value: string,
  ) {
    store.set(`${this.options.db}:${key}`, value);
    return 'OK';
  } as never);
  jest.spyOn(Redis.prototype, 'del').mockImplementation(async function (
    this: Redis,
    ...keys: string[]
  ) {
    let deleted = 0;
    for (const key of keys) {
      if (store.delete(`${this.options.db}:${key}`)) deleted++;
    }
    return deleted;
  } as never);

  const bot = startBot();
  const chat = { id: 701, type: 'private' as const, first_name: 'Test' };
  const from = { id: 701, is_bot: false, first_name: 'Test' };
  bot.instance.botInfo = {
    id: 123,
    is_bot: true,
    first_name: 'Bot',
    username: 'test_bot',
  } as never;

  const sentTexts: string[] = [];
  let seq = 1;
  (bot.instance as unknown as { clientConfig: { fetch: unknown } }).clientConfig = {
    fetch: async (url: unknown, options?: { body?: unknown }) => {
      const method = String(url).split('/').at(-1) ?? '';
      const payload = options?.body ? JSON.parse(String(options.body)) : {};
      if (method === 'sendMessage') {
        const text = payload.text ?? '';
        sentTexts.push(text);
        return Response.json({
          ok: true,
          result: { message_id: ++seq, chat, date: 1, text },
        });
      }
      return Response.json({ ok: true, result: true });
    },
  };

  const sendCommand = (text: string) =>
    bot.instance.handleUpdate({
      update_id: ++seq,
      message: {
        message_id: seq,
        from,
        chat,
        date: 1,
        text,
        entities: [{ offset: 0, length: text.length, type: 'bot_command' }],
      },
    } as never);

  await sendCommand('/help');
  expect(sentTexts.some((text) => text.startsWith('<b>Commands</b>'))).toBe(true);

  sentTexts.length = 0;
  await sendCommand('/start');
  expect(sentTexts).toContain('What is your BitcoinTalk username?');
  const stored = JSON.parse(store.get('2:701') ?? '{}') as { version?: number[] };
  expect(stored.version).toEqual([0, 1]);
});
