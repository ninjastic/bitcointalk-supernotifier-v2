import { afterEach, expect, jest, test } from 'bun:test';
import { conversations, createConversation } from '@grammyjs/conversations';
import { hydrate } from '@grammyjs/hydrate';
import { Bot } from 'grammy';
import type { BotFullInfo, Update } from 'grammy/types';
import * as forum from '##/domain/posts/boards';
import * as ignoredBoards from '##/domain/tracking/ignored-boards';
import * as ignoredTopics from '##/domain/tracking/ignored-topics';
import * as phrases from '##/domain/tracking/tracked-phrases';
import * as topics from '##/domain/tracking/tracked-topics';
import * as boards from '##/domain/tracking/tracked-boards';
import * as users from '##/domain/tracking/tracked-users';
import * as ignoredUsers from '##/domain/users/ignored-users';
import * as queue from '##/platform/queues/telegram';
import logger from '##/platform/logger';
import type IMenuContext from '../types/IMenuContext';
import ignoredBoardsMenu from '../menus/ignoredBoardsMenu';
import ignoredTopicsMenu from '../menus/ignoredTopicsMenu';
import ignoredUsersMenu from '../menus/ignoredUsersMenu';
import { mainMenu } from '../menus/mainMenu';
import trackedBoardsMenu from '../menus/trackedBoardsMenu';
import trackedPhrasesMenu from '../menus/trackedPhrasesMenu';
import trackedTopicsMenu, { trackedTopicAuthorsMenu } from '../menus/trackedTopicsMenu';
import trackedUsersMenu from '../menus/trackedUsersMenu';
import {
  addTrackingConversation,
  expiredTrackingButton,
  trackingButtonPattern,
} from './addTrackingConversation';

afterEach(() => jest.restoreAllMocks());

const menus = {
  phrase: trackedPhrasesMenu,
  topic: trackedTopicsMenu,
  board: trackedBoardsMenu,
  user: trackedUsersMenu,
  ignoredBoard: ignoredBoardsMenu,
  ignoredTopic: ignoredTopicsMenu,
  ignoredUser: ignoredUsersMenu,
  topicAuthor: trackedTopicAuthorsMenu,
  topicSearch: trackedTopicsMenu,
};
type Call = {
  method: string;
  text?: string;
  chat_id?: number;
  reaction?: { type: string; emoji: string }[];
  message_id: number;
  message_thread_id?: number;
  reply_markup?: { inline_keyboard: { text: string; callback_data: string }[][] };
};

const from = (id: number) => ({ id, is_bot: false, first_name: 'Test' });

async function open(kind: keyof typeof menus, group = false, thread = group ? 7 : undefined) {
  const add = jest.fn().mockResolvedValue({});
  jest.spyOn(queue, 'getTelegramQueue').mockReturnValue({ add } as never);
  jest.spyOn(phrases, 'findTrackedPhrasesByTelegramId').mockResolvedValue([]);
  jest.spyOn(topics, 'getTrackedTopicsByTelegramIdCached').mockResolvedValue(
    kind === 'topicSearch'
      ? [
          {
            topic_id: 55,
            post: { topic_id: 55, post_id: 550, title: 'Bitcoin fees' },
          } as never,
        ]
      : [],
  );
  jest.spyOn(topics, 'findTrackedTopicUsersCached').mockResolvedValue([]);
  jest.spyOn(boards, 'findTrackedBoardsByTelegramId').mockResolvedValue([]);
  jest.spyOn(users, 'findTrackedUsersByTelegramId').mockResolvedValue([]);
  jest.spyOn(ignoredBoards, 'findIgnoredBoardsByTelegramId').mockResolvedValue([]);
  jest.spyOn(ignoredTopics, 'getIgnoredTopicsByTelegramIdCached').mockResolvedValue([]);
  jest.spyOn(ignoredUsers, 'getIgnoredUsersByTelegramIdCached').mockResolvedValue([]);
  jest.spyOn(topics, 'findPostByTrackedTopic').mockResolvedValue({
    topic_id: 55,
    post_id: 550,
    title: 'Topic 55',
    author: 'satoshi',
    date: new Date('2026-01-01T00:00:00Z'),
  } as never);
  const calls: Call[] = [];
  const chat = group
    ? { id: -901, type: 'supergroup' as const, title: 'Test' }
    : { id: 701, type: 'private' as const, first_name: 'Test' };
  let sequence = 100;
  let rejectReaction = false;
  const bot = new Bot<IMenuContext>('123:test', {
    botInfo: { id: 123, is_bot: true, username: 'test_bot' } as BotFullInfo,
    // Mock the HTTP boundary so replay-created grammY contexts are covered too.
    client: {
      fetch: (async (url, options) => {
        const method = String(url).split('/').at(-1);
        const payload = JSON.parse(String(options.body));
        if (method === 'sendMessage') payload.message_id = ++sequence;
        calls.push({ method, ...payload });
        if (method === 'setMessageReaction' && rejectReaction) {
          return Response.json({ ok: false, error_code: 400, description: 'REACTION_INVALID' });
        }
        return Response.json({
          ok: true,
          result: method === 'sendMessage' ? { chat, ...payload } : true,
        });
      }) as never,
    },
  });
  const session = {
    page: 3,
    trackedTopicsSearch: kind === 'topicSearch' ? null : 'previous',
    selectedTrackedTopicId: 55,
  } as IMenuContext['session'];
  bot.use(async (ctx, next) => {
    ctx.session = session;
    await next();
  });
  // Exercise the same JSON serialization boundary as the Redis adapter.
  const storage = new Map<string, string>();
  bot.use(
    hydrate(),
    conversations({
      storage: {
        read: (key) => (storage.has(key) ? JSON.parse(storage.get(key)) : undefined),
        write: (key, state) => {
          storage.set(key, JSON.stringify(state));
        },
        delete: (key) => {
          storage.delete(key);
        },
      },
    }),
    createConversation(addTrackingConversation, { id: 'addTracking' }),
  );
  bot.callbackQuery(trackingButtonPattern, expiredTrackingButton);
  bot.use(mainMenu);
  bot.callbackQuery('open', (ctx) => ctx.reply('List', { reply_markup: menus[kind] }));
  bot.command(['menu', 'help'], (ctx) => ctx.reply('Handled command'));
  const tap = (data: string, id: number, actor = 701) =>
    bot.handleUpdate({
      update_id: ++sequence,
      callback_query: {
        id: String(sequence),
        chat_instance: 'test',
        data,
        from: from(actor),
        message: {
          chat,
          date: 1,
          message_id: id,
          message_thread_id: thread,
          is_topic_message: !!thread,
          from: bot.botInfo,
        },
      },
    } as Update);
  const send = (
    text: string,
    reply?:
      | number
      | { message_id: number; forum_topic_created?: { name: string; icon_color: number } },
    actor = 701,
    threadId = thread,
  ) =>
    bot.handleUpdate({
      update_id: ++sequence,
      message: {
        chat,
        message_id: sequence,
        date: 1,
        from: from(actor),
        text,
        message_thread_id: threadId,
        is_topic_message: !!threadId,
        entities: text.startsWith('/')
          ? [{ type: 'bot_command', offset: 0, length: text.length }]
          : undefined,
        reply_to_message: typeof reply === 'number' ? { message_id: reply } : reply,
      },
    } as Update);
  const last = () => calls.filter((c) => c.method === 'sendMessage').at(-1)!;
  const click = (label: string, prompt = last(), actor = 701) => {
    const button = prompt.reply_markup.inline_keyboard.flat().find((b) => b.text === label);
    if (!button) throw new Error('Missing button ' + label);
    return tap(button.callback_data, prompt.message_id, actor);
  };
  await tap('open', 1);
  if (kind === 'topicSearch') {
    await click('🔎 Search');
  } else {
    await click('✨ Add new');
  }
  return {
    calls,
    send,
    click,
    tap,
    last,
    add,
    session,
    disableReactions: () => {
      rejectReaction = true;
    },
  };
}

test('a private topic can attach a creation message whose ID differs from the thread ID', async () => {
  const create = jest
    .spyOn(phrases, 'createTrackedPhrase')
    .mockResolvedValue({ status: 'created', item: {} as never });
  const { send, last, calls } = await open('phrase', false, 12000);
  expect(last().message_thread_id).toBe(12000);
  await send('Bitcoin', { message_id: 80, forum_topic_created: { name: 'Boards', icon_color: 1 } });
  expect(create).toHaveBeenCalledWith({ telegram_id: '701', phrase: 'Bitcoin' });
  expect(
    calls
      .filter((c) => c.method === 'sendMessage')
      .slice(-2)
      .map((c) => c.message_thread_id),
  ).toEqual([12000, 12000]);
  expect(last().text).toContain('Tracked Phrases');
});

test('private topic rejects replies to old prompts and accepts the next ordinary message', async () => {
  const create = jest
    .spyOn(phrases, 'createTrackedPhrase')
    .mockResolvedValue({ status: 'created', item: {} as never });
  const { send, last } = await open('phrase', false, 12000);
  await send('stale', 77);
  expect(create).not.toHaveBeenCalled();
  expect(last().text).toContain('current tracking prompt');
  await send('Bitcoin');
  expect(create).toHaveBeenCalledTimes(1);
  expect(create).toHaveBeenCalledWith({ telegram_id: '701', phrase: 'Bitcoin' });
});

test('an active prompt in another private topic does not swallow /menu', async () => {
  const create = jest
    .spyOn(phrases, 'createTrackedPhrase')
    .mockResolvedValue({ status: 'already_tracked' });
  const { send, last } = await open('phrase', false, 12000);
  await send('other topic', undefined, 701, 12001);
  expect(create).not.toHaveBeenCalled();
  expect(last().text).toContain('another topic');
  await send('/menu', undefined, 701, 12001);
  expect(last().text).toBe('Handled command');
  await send('later');
  expect(create).not.toHaveBeenCalled();
});

test('ordinary phrase input is consumed once, with no forced reply or hidden link', async () => {
  const create = jest
    .spyOn(phrases, 'createTrackedPhrase')
    .mockResolvedValue({ status: 'created', item: {} as never });
  const { calls, send, last, add } = await open('phrase');
  const prompt = last();
  expect(prompt.text).toContain('Track a phrase');
  expect(prompt.text).not.toContain('t.me');
  expect(prompt.reply_markup).not.toHaveProperty('force_reply');
  await send('  Bitcoin & <news>  ');
  expect(create).toHaveBeenCalledWith({ telegram_id: '701', phrase: 'Bitcoin & <news>' });
  expect(calls.filter((c) => c.method === 'deleteMessage').map((c) => c.message_id)).toEqual([
    prompt.message_id,
  ]);
  expect(add.mock.calls.map((call) => call[2].delay)).toEqual([300000]);
  expect(calls.filter((c) => c.method === 'setMessageReaction')).toEqual([
    {
      method: 'setMessageReaction',
      chat_id: 701,
      message_id: prompt.message_id + 1,
      reaction: [{ type: 'emoji', emoji: '👍' }],
    },
  ]);
  expect(calls.some((c) => c.text?.includes('Now tracking'))).toBe(false);
  expect(last().text).toContain('Tracked Phrases');
  await send('unrelated', prompt.message_id);
  expect(create).toHaveBeenCalledTimes(1);
});

test.each(['123', 'https://bitcointalk.org/index.php?topic=123.msg45#msg45'])(
  'retries malformed topics, then accepts %s',
  async (value) => {
    const save = jest
      .spyOn(topics, 'addTrackedTopic')
      .mockResolvedValue({ status: 'created', item: { post: { title: 'Test topic' } } as never });
    const { send, last, session, calls } = await open('topic', false, 12000);
    await send('https://other.test/index.php?topic=123');
    expect(save).not.toHaveBeenCalled();
    expect(last().text).toContain('Track a topic');
    expect(calls.some((c) => c.method === 'setMessageReaction')).toBe(false);
    const correctedId = last().message_id + 1;
    await send(value);
    expect(save).toHaveBeenCalledWith(123, '701');
    expect(save).toHaveBeenCalledTimes(1);
    expect(session.trackedTopicsSearch).toBeNull();
    expect(session.page).toBe(0);
    expect(calls.filter((c) => c.method === 'setMessageReaction')).toEqual([
      {
        method: 'setMessageReaction',
        chat_id: 701,
        message_id: correctedId,
        reaction: [{ type: 'emoji', emoji: '👍' }],
      },
    ]);
    expect(calls.some((c) => c.text?.includes('Now tracking'))).toBe(false);
    expect(last().text).toContain('Tracked Topics');
  },
);

test('a rejected reaction falls back to one temporary confirmation without repeating the save', async () => {
  const save = jest
    .spyOn(topics, 'addTrackedTopic')
    .mockResolvedValue({ status: 'created', item: { post: { title: 'Test topic' } } as never });
  const { send, calls, last, disableReactions, add } = await open('topic');
  disableReactions();
  await send('123');
  expect(save).toHaveBeenCalledTimes(1);
  expect(calls.filter((c) => c.text?.includes('Now tracking “Test topic”'))).toHaveLength(1);
  expect(add.mock.calls.map((call) => call[2].delay)).toEqual([300000, 30000]);
  expect(last().text).toContain('Tracked Topics');
});

test('duplicates keep the notice without reacting', async () => {
  jest.spyOn(phrases, 'createTrackedPhrase').mockResolvedValue({ status: 'already_tracked' });
  const { send, calls } = await open('phrase');
  await send('Bitcoin');
  expect(calls.some((c) => c.method === 'setMessageReaction')).toBe(false);
  expect(calls.some((c) => c.text?.includes('already tracking'))).toBe(true);
});

test('only current board choices work and partial batches report the inserted count', async () => {
  const find = jest.spyOn(forum, 'getBoardWithChildren').mockResolvedValue([
    { board_id: 1, name: 'Parent', parent_id: null },
    { board_id: 2, name: 'Child', parent_id: 1 },
  ]);
  const save = jest
    .spyOn(boards, 'batchSaveTrackedBoards')
    .mockResolvedValue({ status: 'created', item: [{} as never] });
  const { send, click, last, calls } = await open('board', false, 12000);
  const first = last();
  await send('https://bitcointalk.org/index.php?board=1.0');
  const confirm = last();
  await click('Cancel', first);
  await click('Include child boards (1)', confirm);
  await click('Include child boards (1)', confirm);
  expect(find).toHaveBeenCalledTimes(1);
  expect(save).toHaveBeenCalledTimes(1);
  expect(save).toHaveBeenCalledWith([
    { telegram_id: '701', board_id: 1 },
    { telegram_id: '701', board_id: 2 },
  ]);
  expect(calls.some((c) => c.text?.includes('1 already tracked'))).toBe(true);
  expect(last().text).toContain('Tracked Boards');
});

test('old board and user buttons cannot overwrite or cancel the new phrase prompt', async () => {
  const save = jest
    .spyOn(phrases, 'createTrackedPhrase')
    .mockResolvedValue({ status: 'already_tracked' });
  const { tap, send, calls } = await open('phrase');
  await tap('tbc/0/0/yes/', 12);
  await tap('tux/0/0//', 13);
  expect(calls.filter((c) => c.text?.includes('prompt expired'))).toHaveLength(2);
  await send('Bitcoin');
  expect(save).toHaveBeenCalledTimes(1);
});

test('leaf boards omit children and cancellation returns to the list', async () => {
  jest
    .spyOn(forum, 'getBoardWithChildren')
    .mockResolvedValue([{ board_id: 1, name: 'Leaf', parent_id: null }]);
  const save = jest
    .spyOn(boards, 'batchSaveTrackedBoards')
    .mockResolvedValue({ status: 'already_tracked' });
  const { send, click, last } = await open('board');
  await send('1');
  expect(
    last()
      .reply_markup.inline_keyboard.flat()
      .map((b) => b.text),
  ).toEqual(['Track this board', 'Cancel']);
  await click('Cancel');
  expect(save).not.toHaveBeenCalled();
  expect(last().text).toContain('Tracked Boards');
});

test.each(['New topics only', 'All posts'])(
  'tracked user choice %s survives replay',
  async (label) => {
    const save = jest
      .spyOn(users, 'saveTrackedUser')
      .mockResolvedValue({ status: 'already_tracked' });
    const { send, click, last, calls } = await open('user', false, 12000);
    await send('https://bitcointalk.org/index.php?action=profile;u=1');
    await send(' Sam ');
    await click(label);
    expect(save).toHaveBeenCalledWith({
      telegram_id: '701',
      username: 'sam',
      only_topics: label === 'New topics only',
    });
    expect(calls.some((c) => c.text?.includes('already tracking'))).toBe(true);
    expect(last().text).toContain('Tracked Users');
  },
);

test.each(['/menu', '/help', '/cancel@test_bot'])(
  'handles %s during a confirmation',
  async (command) => {
    const save = jest
      .spyOn(users, 'saveTrackedUser')
      .mockResolvedValue({ status: 'already_tracked' });
    const { send, last, click } = await open('user');
    await send('Sam');
    const confirm = last();
    await send(command);
    expect(last().text).toContain(
      command.startsWith('/cancel') ? 'Tracked Users' : 'Handled command',
    );
    await click('All posts', confirm);
    expect(save).not.toHaveBeenCalled();
  },
);

test('group replies must be from the initiator in the original thread and target the current prompt', async () => {
  const create = jest
    .spyOn(phrases, 'createTrackedPhrase')
    .mockResolvedValue({ status: 'already_tracked' });
  const { send, last, click } = await open('phrase', true);
  const prompt = last();
  await send('chat message');
  await send('wrong user', prompt.message_id, 702);
  await click('Cancel', prompt, 702);
  await send('wrong thread', prompt.message_id, 701, 8);
  await send('old prompt', 1);
  await send('Correct', prompt.message_id);
  expect(create).toHaveBeenCalledTimes(1);
  expect(create).toHaveBeenCalledWith({ telegram_id: '-901', phrase: 'Correct' });
  expect(last().message_thread_id).toBe(7);
});

test('a command replying to a phrase prompt cannot become a subscription', async () => {
  const create = jest
    .spyOn(phrases, 'createTrackedPhrase')
    .mockResolvedValue({ status: 'already_tracked' });
  const { send, last } = await open('phrase');
  await send('/menu', last().message_id);
  expect(last().text).toBe('Handled command');
  await send('later');
  expect(create).not.toHaveBeenCalled();
});

test('a prompt expires after five minutes and cannot capture later input', async () => {
  const now = Date.now();
  const time = jest.spyOn(Date, 'now').mockReturnValue(now);
  const save = jest
    .spyOn(phrases, 'createTrackedPhrase')
    .mockResolvedValue({ status: 'already_tracked' });
  const { send } = await open('phrase');
  time.mockReturnValue(now + 300001);
  await send('late');
  expect(save).not.toHaveBeenCalled();
});

test('errors end the flow without exposing internal details', async () => {
  jest.spyOn(logger, 'error').mockImplementation(() => {});
  const save = jest
    .spyOn(phrases, 'createTrackedPhrase')
    .mockRejectedValue(new Error('internal details'));
  const { send, calls, last } = await open('phrase');
  await send('Bitcoin');
  await send('another');
  expect(save).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(calls)).not.toContain('internal details');
  expect(calls.some((c) => c.text?.includes('Could not confirm'))).toBe(true);
  expect(last().text).toContain('Tracked Phrases');
});

test('ignoredBoard supports single and child boards and expires legacy ibc/ibx buttons', async () => {
  jest.spyOn(forum, 'getBoardWithChildren').mockResolvedValue([
    { board_id: 1, name: 'Parent & News', parent_id: null },
    { board_id: 2, name: 'Child', parent_id: 1 },
  ]);
  const save = jest
    .spyOn(ignoredBoards, 'batchAddIgnoredBoards')
    .mockResolvedValue({ status: 'created', item: [{} as never] });
  const { send, click, tap, last, calls } = await open('ignoredBoard');
  await tap('ibc/0/0/yes/', 10);
  await tap('ibx/0/0//', 11);
  expect(calls.filter((c) => c.text?.includes('prompt expired'))).toHaveLength(2);
  await send('https://bitcointalk.org/index.php?board=1.0');
  await click('Include child boards (1)');
  expect(save).toHaveBeenCalledWith([
    { telegram_id: '701', board_id: 1 },
    { telegram_id: '701', board_id: 2 },
  ]);
  expect(calls.some((c) => c.text?.includes('1 already ignored'))).toBe(true);
  expect(last().text).toContain('Ignored Boards');
});

test('ignoredTopic accepts ID and handles duplicates', async () => {
  const add = jest
    .spyOn(ignoredTopics, 'addIgnoredTopic')
    .mockResolvedValueOnce({ post: { title: 'Noisy topic' } } as never)
    .mockRejectedValueOnce(new Error('Topic already being ignored.'));
  const first = await open('ignoredTopic');
  await first.send('123');
  expect(add).toHaveBeenCalledWith(123, '701');
  expect(first.last().text).toContain('Ignored Topics');
  const second = await open('ignoredTopic');
  await second.send('https://bitcointalk.org/index.php?topic=123.0');
  expect(second.calls.some((c) => c.text?.includes('already ignoring this topic'))).toBe(true);
});

test('ignoredUser handles duplicates and updates list', async () => {
  jest
    .spyOn(ignoredUsers, 'addIgnoredUser')
    .mockRejectedValueOnce(new Error('User already being ignored.'));
  const { send, calls, last } = await open('ignoredUser');
  await send('Spammer');
  expect(calls.some((c) => c.text?.includes('already ignoring this user'))).toBe(true);
  expect(last().text).toContain('Ignored Users');
});

test('topicAuthor adds whitelisted author and handles duplicates', async () => {
  const create = jest
    .spyOn(topics, 'createTrackedTopicUser')
    .mockResolvedValueOnce({} as never)
    .mockRejectedValueOnce(new Error('User already exists in the specified tracked topic'));
  const { send, last } = await open('topicAuthor');
  await send(' Alice ');
  expect(create).toHaveBeenCalledWith({
    telegram_id: '701',
    topic_id: 55,
    username: 'alice',
  });
  expect(last().text).toContain('Selected Topic:');
  const second = await open('topicAuthor');
  await second.send('alice');
  expect(second.calls.some((c) => c.text?.includes('already added this user'))).toBe(true);
});

test('topicSearch updates trackedTopicsSearch and resets page', async () => {
  const { send, session, last } = await open('topicSearch');
  await send('fees');
  expect(session.trackedTopicsSearch).toBe('fees');
  expect(session.page).toBe(0);
  expect(last().text).toContain('Tracked Topics');
});
