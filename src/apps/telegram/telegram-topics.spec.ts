import { afterEach, beforeEach, expect, jest, test } from 'bun:test';
import type { User } from '##/platform/db/types';
import type { RecipeNames } from '##/platform/queues/types';
import * as topics from '##/domain/notifications/telegram-topics';
import * as users from '##/domain/users/users';
import logger from '##/platform/logger';
import {
  clearTopicCreateCooldowns,
  runTelegramJob,
  sendRichTelegramMessage,
  type DeliveryJob,
} from './send';

const previous = process.env.TELEGRAM_NOTIFICATION_TOPICS;
const routes: Record<RecipeNames, string | null> = {
  sendMentionNotification: 'mentions',
  sendMeritNotification: 'merits',
  sendTrackedUserNotification: 'users',
  sendTopicTrackingNotification: 'topics',
  sendTrackedBoardNotification: 'boards',
  sendPhraseTrackingNotification: 'phrases',
  sendAdvancedMatchNotification: null,
  sendAutoTrackTopicRequestNotification: null,
  sendApiNotification: null,
  sendRemovedTopicNotification: null,
  sendSigBanNotification: null,
};

const topicTitles: Record<string, string> = {
  mentions: '💬 Mentions',
  merits: '⭐ Merits',
  topics: '📄 Tracked Topics',
  users: '👤 Tracked Users',
  phrases: '🔍 Tracked Phrases',
  boards: '🗂️ Tracked Boards',
};

const missing = { error_code: 400, description: 'Bad Request: message thread not found' };

beforeEach(() => {
  clearTopicCreateCooldowns();
  process.env.TELEGRAM_NOTIFICATION_TOPICS = '701, 702';
  jest.spyOn(logger, 'warn').mockImplementation(() => {});
  jest.spyOn(logger, 'error').mockImplementation(() => {});
  jest.spyOn(topics, 'getTelegramTopicThread').mockResolvedValue(17);
  jest.spyOn(topics, 'saveTelegramTopicThread').mockResolvedValue(undefined);
  jest.spyOn(topics, 'deleteTelegramTopic').mockResolvedValue(undefined);
});

afterEach(() => {
  clearTopicCreateCooldowns();
  jest.restoreAllMocks();
  if (previous === undefined) delete process.env.TELEGRAM_NOTIFICATION_TOPICS;
  else process.env.TELEGRAM_NOTIFICATION_TOPICS = previous;
});

function fixture(name: string, rich = false) {
  const user = { enable_new_notifications: rich, enable_topics: true, is_group: false } as User;
  jest.spyOn(users, 'findUserByTelegramId').mockResolvedValue(user);
  const send = jest.fn<(...args: unknown[]) => Promise<{ message_id: number }>>(async () => ({
    message_id: 3,
  }));
  const createForumTopic = jest.fn(async (_chat: string, title: string) => ({
    message_thread_id: 41,
    name: title,
    icon_color: 0x6fb9f0,
  }));
  const instance = {
    isInited: () => true,
    botInfo: { has_topics_enabled: true },
    api: {
      sendMessage: rich ? undefined : send,
      sendRichMessage: rich ? send : undefined,
      createForumTopic,
    },
  };
  const job: DeliveryJob = {
    name,
    progress: 0,
    updateProgress: async (progress) => {
      job.progress = progress;
    },
  };
  const options = { reply_markup: { inline_keyboard: [] } };
  const deliver = (id = '701') =>
    sendRichTelegramMessage({ instance } as never, id, 'Hello', job, options);
  return { job, instance, user, send, createForumTopic, deliver };
}

for (const [name, category] of Object.entries(routes)) {
  for (const rich of [true, false]) {
    test(`${name} uses ${category ?? 'General'} for ${rich ? 'rich' : 'legacy'} messages`, async () => {
      const { send, createForumTopic, deliver } = fixture(name, rich);
      const sent = await deliver();
      expect(sent.message_id).toBe(3);
      expect(send).toHaveBeenCalledTimes(1);
      expect(createForumTopic).not.toHaveBeenCalled();
      expect(send.mock.calls[0][2]).toEqual({
        reply_markup: { inline_keyboard: [] },
        ...(!rich && { parse_mode: 'HTML' }),
        ...(category && { message_thread_id: 17 }),
      });
      if (category) expect(topics.getTelegramTopicThread).toHaveBeenCalledWith('701', category);
      else expect(topics.getTelegramTopicThread).not.toHaveBeenCalled();
    });
  }
}

test('first delivery lazily creates and persists the category topic', async () => {
  jest.spyOn(topics, 'getTelegramTopicThread').mockResolvedValue(undefined);
  const { send, createForumTopic, deliver } = fixture('sendMeritNotification');
  const sent = await deliver();
  expect(sent.message_id).toBe(3);
  expect(createForumTopic).toHaveBeenCalledWith('701', topicTitles.merits);
  expect(topics.saveTelegramTopicThread).toHaveBeenCalledWith('701', 'merits', 41);
  expect(send.mock.calls[0][2]).toEqual({
    reply_markup: { inline_keyboard: [] },
    parse_mode: 'HTML',
    message_thread_id: 41,
  });
});

test('concurrent first deliveries share one createForumTopic call', async () => {
  jest.spyOn(topics, 'getTelegramTopicThread').mockResolvedValue(undefined);
  const { send, createForumTopic, instance, user } = fixture('sendMentionNotification');
  let notifyStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    notifyStarted = resolve;
  });
  let resolveCreate!: (value: {
    message_thread_id: number;
    name: string;
    icon_color: number;
  }) => void;
  createForumTopic.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveCreate = resolve;
        notifyStarted();
      }),
  );
  jest.spyOn(users, 'findUserByTelegramId').mockResolvedValue(user);
  const jobA: DeliveryJob = {
    name: 'sendMentionNotification',
    progress: 0,
    updateProgress: async (progress) => {
      jobA.progress = progress;
    },
  };
  const jobB: DeliveryJob = {
    name: 'sendMentionNotification',
    progress: 0,
    updateProgress: async (progress) => {
      jobB.progress = progress;
    },
  };
  const first = sendRichTelegramMessage({ instance } as never, '701', 'First', jobA);
  const second = sendRichTelegramMessage({ instance } as never, '701', 'Second', jobB);
  await started;
  resolveCreate({ message_thread_id: 55, name: topicTitles.mentions, icon_color: 0x6fb9f0 });
  await Promise.all([first, second]);
  expect(createForumTopic).toHaveBeenCalledTimes(1);
  expect(topics.saveTelegramTopicThread).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0][2]).toMatchObject({ message_thread_id: 55 });
  expect(send.mock.calls[1][2]).toMatchObject({ message_thread_id: 55 });
});

test('disabled, unsupported, uninitialized, group and excluded chats skip topic resolution', async () => {
  const { deliver, instance, user, job, send, createForumTopic } =
    fixture('sendMentionNotification');
  await deliver('999');
  job.progress = 0;
  instance.botInfo.has_topics_enabled = false;
  await deliver();
  job.progress = 0;
  instance.botInfo.has_topics_enabled = true;
  instance.isInited = () => false;
  await deliver();
  job.progress = 0;
  instance.isInited = () => true;
  user.is_group = true;
  await deliver();
  job.progress = 0;
  user.is_group = false;
  user.enable_topics = false;
  await deliver();
  job.progress = 0;
  user.enable_topics = true;
  process.env.TELEGRAM_NOTIFICATION_TOPICS = 'off';
  await deliver();
  expect(send).toHaveBeenCalledTimes(6);
  expect(topics.getTelegramTopicThread).not.toHaveBeenCalled();
  expect(createForumTopic).not.toHaveBeenCalled();
});

test('a deleted topic is recreated for the same alert and bookkeeping retries never re-send', async () => {
  jest
    .spyOn(topics, 'getTelegramTopicThread')
    .mockResolvedValueOnce(17)
    .mockResolvedValue(undefined);
  const { send, deliver, createForumTopic } = fixture('sendMeritNotification', true);
  send.mockRejectedValueOnce(missing);
  const receipt = await deliver();
  expect(topics.deleteTelegramTopic).toHaveBeenCalledWith('701', 'merits', 17);
  expect(createForumTopic).toHaveBeenCalledWith('701', '⭐ Merits');
  expect(send.mock.calls[1][2]).toMatchObject({ message_thread_id: 41 });
  expect(await deliver()).toMatchObject(receipt);
  expect(send).toHaveBeenCalledTimes(2);
});

test('a database failure while deleting an unavailable topic still delivers to General', async () => {
  jest.spyOn(topics, 'deleteTelegramTopic').mockRejectedValueOnce(new Error('connection timeout'));
  const { send, deliver } = fixture('sendMeritNotification', true);
  send.mockRejectedValueOnce(missing);
  const receipt = await deliver();
  expect(receipt.message_id).toBe(3);
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1][2]).not.toHaveProperty('message_thread_id');
  expect(logger.warn).toHaveBeenCalledWith(
    expect.objectContaining({ telegramId: '701', category: 'merits', threadId: 17 }),
    'Could not remove unavailable Telegram topic mapping',
  );
  expect(logger.warn).toHaveBeenCalledWith(
    expect.objectContaining({ telegramId: '701', category: 'merits', threadId: 17 }),
    'Telegram topic unavailable, delivering to General',
  );
});

test('a rejected replacement falls back to General without creating another topic', async () => {
  jest
    .spyOn(topics, 'getTelegramTopicThread')
    .mockResolvedValueOnce(17)
    .mockResolvedValue(undefined);
  const { send, deliver, createForumTopic } = fixture('sendMeritNotification');
  send.mockRejectedValueOnce(missing).mockRejectedValueOnce(missing);
  await deliver();
  expect(createForumTopic).toHaveBeenCalledTimes(1);
  expect(topics.deleteTelegramTopic).toHaveBeenCalledWith('701', 'merits', 41);
  expect(send.mock.calls[2][2]).not.toHaveProperty('message_thread_id');
});

test('a timeout during recovery cannot cause another delivery', async () => {
  const { send, deliver } = fixture('sendTrackedUserNotification');
  send.mockRejectedValueOnce(missing).mockRejectedValueOnce(new Error('timeout'));
  await expect(deliver()).rejects.toThrow('Unconfirmed');
  await expect(deliver()).rejects.toThrow('Unconfirmed');
  expect(send).toHaveBeenCalledTimes(2);
});

for (const error of [
  new Error('timeout'),
  { error_code: 429 },
  { error_code: 400, description: 'Bad Request: invalid markup' },
]) {
  test(`a ${error instanceof Error ? error.message : error.error_code} failure never redirects to General`, async () => {
    const { send, deliver } = fixture('sendMentionNotification');
    send.mockRejectedValueOnce(error);
    await expect(deliver()).rejects.toBeDefined();
    expect(send).toHaveBeenCalledTimes(1);
    expect(topics.deleteTelegramTopic).not.toHaveBeenCalled();
  });
}

for (const [error_code, description, blocked] of [
  [403, 'Forbidden: bot was blocked by the user', true],
  [403, 'Forbidden: user is deactivated', true],
  [403, 'Forbidden: not enough rights', false],
  [400, 'Bad Request: chat not found', false],
] as const) {
  test(`lazy topic creation handles ${description}`, async () => {
    jest.spyOn(topics, 'getTelegramTopicThread').mockResolvedValue(undefined);
    const block = jest.spyOn(users, 'setUserBlocked').mockResolvedValue({} as User);
    const { send, createForumTopic, deliver } = fixture('sendMeritNotification');
    createForumTopic.mockRejectedValueOnce({ error_code, description });
    if (blocked) {
      await expect(deliver()).rejects.toThrow(description);
      expect(block).toHaveBeenCalledWith('701');
      expect(send).not.toHaveBeenCalled();
    } else {
      const receipt = await deliver();
      expect(receipt.message_id).toBe(3);
      expect(block).not.toHaveBeenCalled();
      expect(send).toHaveBeenCalledTimes(1);
      expect(send.mock.calls[0][2]).not.toHaveProperty('message_thread_id');
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ telegramId: '701', category: 'merits', code: error_code }),
        'Telegram topic creation failed, delivering to General',
      );
    }
    expect(logger.error).toHaveBeenCalledTimes(error_code === 403 && !blocked ? 1 : 0);
  });
}

test('rate-limited topic creation sets cooldown and delivers subsequent alerts to General', async () => {
  jest.spyOn(topics, 'getTelegramTopicThread').mockResolvedValue(undefined);
  const { send, createForumTopic, job, deliver } = fixture('sendMeritNotification');
  createForumTopic.mockRejectedValueOnce({
    error_code: 429,
    description: 'Too Many Requests',
    parameters: { retry_after: 12 },
  });
  await deliver();
  job.progress = 0;
  await deliver();
  expect(createForumTopic).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[0][2]).not.toHaveProperty('message_thread_id');
  expect(send.mock.calls[1][2]).not.toHaveProperty('message_thread_id');
});

test('a persistence failure after topic creation logs message_thread_id and still delivers', async () => {
  jest.spyOn(topics, 'getTelegramTopicThread').mockResolvedValue(undefined);
  jest.spyOn(topics, 'saveTelegramTopicThread').mockRejectedValueOnce(new Error('db write failed'));
  const { send, deliver } = fixture('sendMeritNotification');
  const receipt = await deliver();
  expect(receipt.message_id).toBe(3);
  expect(send.mock.calls[0][2]).toMatchObject({ message_thread_id: 41 });
  expect(logger.error).toHaveBeenCalledWith(
    expect.objectContaining({
      telegramId: '701',
      category: 'merits',
      message_thread_id: 41,
    }),
    'Could not persist created Telegram topic',
  );
});

test('topicsAvailableFor handles unset, off, all, valid lists and warns once per invalid value', () => {
  delete process.env.TELEGRAM_NOTIFICATION_TOPICS;
  expect(topics.topicsAvailableFor('701')).toBe(false);
  process.env.TELEGRAM_NOTIFICATION_TOPICS = 'OFF';
  expect(topics.topicsAvailableFor('701')).toBe(false);
  expect(logger.warn).not.toHaveBeenCalled();

  process.env.TELEGRAM_NOTIFICATION_TOPICS = 'ALL';
  expect(topics.topicsAvailableFor('701')).toBe(true);

  process.env.TELEGRAM_NOTIFICATION_TOPICS = '701, 702';
  expect(topics.topicsAvailableFor('701')).toBe(true);
  expect(topics.topicsAvailableFor('999')).toBe(false);

  for (const invalid of ['701,all', '701,']) {
    process.env.TELEGRAM_NOTIFICATION_TOPICS = invalid;
    expect(topics.topicsAvailableFor('701')).toBe(false);
    expect(topics.topicsAvailableFor('701')).toBe(false);
    expect(logger.warn).toHaveBeenCalledWith(
      { value: invalid },
      'Invalid TELEGRAM_NOTIFICATION_TOPICS value; notification topics disabled',
    );
  }
  expect(logger.warn).toHaveBeenCalledTimes(2);
});

for (const description of [
  'Forbidden: bot was blocked by the user',
  'Forbidden: user is deactivated',
  'Forbidden: bot was kicked from the group chat',
  'Forbidden: the group chat was deleted',
  'Bad Request: chat not found',
]) {
  test(`worker skips unavailable recipients for ${description}`, async () => {
    const { job, send, deliver, user } = fixture('sendMentionNotification');
    const block = jest.spyOn(users, 'setUserBlocked').mockResolvedValue(user);
    send.mockRejectedValueOnce({
      error_code: description.startsWith('Forbidden') ? 403 : 400,
      description,
    });
    const skipped = { status: 'skipped', reason: 'user_blocked' } as const;
    expect(await runTelegramJob(job, deliver)).toEqual(skipped);
    expect(job.progress).toEqual({ state: 'skipped', reason: 'user_blocked' });
    expect(block).toHaveBeenCalledWith('701');
    user.blocked = true;
    job.progress = 0;
    expect(await runTelegramJob(job, deliver)).toEqual(skipped);
    expect(send).toHaveBeenCalledTimes(1);
    expect(block).toHaveBeenCalledTimes(1);
  });
}

test('worker propagates unrelated Telegram permission failures', async () => {
  const { job, send, deliver } = fixture('sendMentionNotification');
  send.mockRejectedValueOnce({ error_code: 403, description: 'Forbidden: not enough rights' });
  await expect(runTelegramJob(job, deliver)).rejects.toThrow('Telegram rejected notification');
});

test('worker skips a blocked recipient during topic recreation', async () => {
  const { job, send, deliver, createForumTopic, user } = fixture('sendMentionNotification');
  const block = jest.spyOn(users, 'setUserBlocked').mockResolvedValue(user);
  jest
    .spyOn(topics, 'getTelegramTopicThread')
    .mockResolvedValueOnce(17)
    .mockResolvedValue(undefined);
  send.mockRejectedValueOnce(missing);
  createForumTopic.mockRejectedValueOnce({
    error_code: 403,
    description: 'Forbidden: bot was blocked by the user',
  });
  expect(await runTelegramJob(job, deliver)).toEqual({ status: 'skipped', reason: 'user_blocked' });
  expect(block).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledTimes(1);
  expect(job.progress).toEqual({ state: 'skipped', reason: 'user_blocked' });
});
