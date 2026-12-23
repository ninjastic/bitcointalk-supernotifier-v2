import { afterEach, beforeEach, expect, jest, test } from 'bun:test';
import * as runner from '@grammyjs/runner';
import { Api, Bot } from 'grammy';
import Redis from 'ioredis';

import * as users from '##/domain/users/users';
import logger from '##/platform/logger';
import TelegramBot from './bot';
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
    'help',
    'newnotifications',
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
