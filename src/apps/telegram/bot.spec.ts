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
