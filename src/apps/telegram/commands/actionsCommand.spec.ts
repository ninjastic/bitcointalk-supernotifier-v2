import { afterEach, expect, jest, test } from 'bun:test';
import * as undo from '../callbacks/handle-undo';
import * as phrases from '##/domain/tracking/tracked-phrases';
import * as topics from '##/domain/tracking/tracked-topics';
import { Bot } from 'grammy';
import * as notifications from '##/domain/notifications/notifications';
import * as trackedUsers from '##/domain/tracking/tracked-users';
import * as ignoredBoards from '##/domain/tracking/ignored-boards';
import type IMenuContext from '../types/IMenuContext';
import { handleNotificationActions } from './actionsCommand';

const post = {
  type: 'post_mention' as const,
  phrase: null,
  phraseId: null,
  trackedAuthor: null,
  ignoredAuthor: null,
  trackedTopic: null,
  ignoredTopic: null,
  trackedBoard: null,
  ignoredBoard: null,
  id: '11111111-2222-3333-4444-555555555555',
  author: 'TryNinja',
  title: 'Re: A different subject',
  topicTitle: 'Bitcoin & <privacy>',
  topicId: 45,
  boardId: 12,
  boardName: 'Meta',
};

afterEach(() => jest.restoreAllMocks());

function setup({ failDelete = false } = {}) {
  const calls: Array<{ method: string; payload: any }> = [];
  const bot = new Bot<IMenuContext>('123:test', {
    botInfo: { id: 123, is_bot: true, first_name: 'Bot', username: 'test_bot' } as never,
  });
  bot.api.config.use(async (_prev, method, payload) => {
    calls.push({ method, payload });
    if (failDelete && method === 'deleteMessage') throw new Error('Cannot delete message');
    return { ok: true, result: true } as never;
  });
  handleNotificationActions(bot);
  const lookup = jest.spyOn(notifications, 'findNotificationPost').mockResolvedValue(post);
  const message = {
    chat: { id: 701, type: 'private' },
    message_id: 17,
    message_thread_id: 8,
    date: 1,
  };
  const command = (sender = 123) =>
    bot.handleUpdate({
      update_id: 1,
      message: {
        ...message,
        text: '/actions',
        entities: [{ type: 'bot_command', offset: 0, length: 8 }],
        reply_to_message: { ...message, message_id: 15, from: { id: sender } },
      },
    } as never);
  const click = (data: string) =>
    bot.handleUpdate({
      update_id: 2,
      callback_query: { id: 'test', data, message },
    } as never);
  return { calls, command, click, lookup };
}

test('post reply shows six actions in the same thread and tracks the saved author', async () => {
  const { calls, command, click, lookup } = setup();
  const save = jest
    .spyOn(trackedUsers, 'saveTrackedUser')
    .mockResolvedValue({ status: 'created', item: {} as never });
  await command();
  expect(lookup).toHaveBeenCalledWith('701', 15);
  expect(calls[0].payload.message_thread_id).toBe(8);
  expect(calls[0].payload.text).toContain(
    '<a href="https://bitcointalk.org/index.php?topic=45.0">Bitcoin &amp; &lt;privacy&gt;</a>',
  );
  expect(calls[0].payload.text).not.toContain('A different subject');
  expect(calls[0].payload.parse_mode).toBe('HTML');
  const rows = calls[0].payload.reply_markup.inline_keyboard;
  expect(rows.map((row) => row.map(({ text }) => text))).toEqual([
    ['🚫 Ignore author', '✍️ Track author'],
    ['🚫 Ignore topic', '📗 Track topic'],
    ['🚫 Ignore board', '🗂️ Track board'],
    ['✖️ Close'],
  ]);
  await click(rows[0][1].callback_data);
  expect(lookup).toHaveBeenLastCalledWith('701', post.id);
  expect(save).toHaveBeenCalledWith({
    telegram_id: '701',
    username: 'TryNinja',
    only_topics: false,
  });
  expect(calls.at(-1)?.payload.text).toContain('Now tracking author TryNinja');
});

test('Close deletes only the quick actions message without looking up the post again', async () => {
  const { calls, command, click, lookup } = setup();
  await command();
  const [close] = calls[0].payload.reply_markup.inline_keyboard.at(-1);
  await click(close.callback_data);
  expect(lookup).toHaveBeenCalledTimes(1);
  expect(calls.map(({ method }) => method)).toEqual([
    'sendMessage',
    'answerCallbackQuery',
    'deleteMessage',
  ]);
  expect(calls[2].payload).toMatchObject({ chat_id: 701, message_id: 17 });
});

test('Close removes the buttons if Telegram refuses to delete the message', async () => {
  const { calls, click } = setup({ failDelete: true });
  await click('actions:close');
  expect(calls.at(-1)).toMatchObject({
    method: 'editMessageReplyMarkup',
    payload: { chat_id: 701, message_id: 17 },
  });
  expect(calls.at(-1)?.payload.reply_markup).toBeUndefined();
});

test('ignoring a board targets only that board and handles duplicates', async () => {
  const { calls, click } = setup();
  const save = jest
    .spyOn(ignoredBoards, 'batchAddIgnoredBoards')
    .mockResolvedValue({ status: 'already_tracked' });
  await click(`actions:${post.id}:ignore:board`);
  expect(save).toHaveBeenCalledWith([{ telegram_id: '701', board_id: 12 }]);
  expect(calls.at(-1)?.payload.text).toContain('Already ignoring board Meta');
});

test('missing board is omitted and stale buttons cannot save a rule', async () => {
  const { calls, command, click, lookup } = setup();
  const save = jest.spyOn(ignoredBoards, 'batchAddIgnoredBoards');
  lookup
    .mockResolvedValueOnce({ ...post, topicTitle: null, boardId: null, boardName: null })
    .mockResolvedValue(undefined);
  await command();
  expect(calls[0].payload.text).toContain('>A different subject</a>');
  expect(calls[0].payload.text).not.toContain('🗂️');
  expect(calls[0].payload.reply_markup.inline_keyboard.map((row) => row.length)).toEqual([2, 2, 1]);
  await click(`actions:${post.id}:ignore:board`);
  expect(save).not.toHaveBeenCalled();
  expect(calls.at(-1)?.payload.text).toContain('unavailable');
});

test('other senders and unsupported bot messages get guidance', async () => {
  const { calls, command, lookup } = setup();
  await command(999);
  expect(lookup).not.toHaveBeenCalled();
  lookup.mockResolvedValue(undefined);
  await command();
  expect(calls[0].payload.text).toContain('/actions');
  expect(calls[1].payload.text).toContain('/menu');
});

test('the matching phrase comes first and only that chat subscription is removed', async () => {
  const { calls, command, click, lookup } = setup();
  const phrase = 'BTC & <ETH>';
  const alert = { ...post, type: 'tracked_phrase' as const, phrase, phraseId: 'phrase-id' };
  lookup.mockResolvedValue(alert);
  const remove = jest.spyOn(phrases, 'removeTrackedPhrase').mockResolvedValue({ phrase } as never);
  const offer = jest.spyOn(undo, 'offerUndo').mockResolvedValue(undefined);
  await command();
  const [first] = calls[0].payload.reply_markup.inline_keyboard;
  expect(first.map((button) => button.text)).toEqual(['💬 Stop tracking phrase']);
  expect(calls[0].payload.text).toContain('BTC &amp; &lt;ETH&gt;');
  await click(first[0].callback_data);
  expect(remove).toHaveBeenCalledWith('phrase-id', '701');
  expect(offer).toHaveBeenCalledWith(
    expect.anything(),
    { kind: 'phrase', phrase },
    expect.any(String),
  );
  lookup.mockResolvedValue({ ...alert, phraseId: null });
  await click(first[0].callback_data);
  expect(remove).toHaveBeenCalledTimes(1);
  expect(calls.at(-1)?.payload.text).toContain('unavailable');
  await command();
  expect(calls.at(-1)?.payload.text).toContain('no longer track');
  expect(calls.at(-1)?.payload.reply_markup.inline_keyboard).toHaveLength(4);
});

test('tracked author and ignored board offer removal, preserving topics-only for undo', async () => {
  const { calls, command, click, lookup } = setup();
  lookup.mockResolvedValue({
    ...post,
    type: 'tracked_user',
    trackedAuthor: 'tryninja',
    ignoredBoard: 'board-id',
  });
  const remove = jest.spyOn(trackedUsers, 'deleteTrackedUser').mockResolvedValue({
    affected: 1,
    removed: { username: 'tryninja', only_topics: true } as never,
  });
  const offer = jest.spyOn(undo, 'offerUndo').mockResolvedValue(undefined);
  const add = jest.spyOn(trackedUsers, 'saveTrackedUser');
  await command();
  const rows = calls[0].payload.reply_markup.inline_keyboard;
  expect(rows[0].map((b) => b.text)).toEqual(['✍️ Stop tracking author']);
  expect(rows[2].map((b) => b.text)).toEqual(['✅ Stop ignoring board']);
  await click(`actions:${post.id}:track:author`);
  expect(add).not.toHaveBeenCalled();
  await click(rows[0][0].callback_data);
  expect(remove).toHaveBeenCalledWith('701', 'tryninja');
  expect(offer).toHaveBeenCalledWith(
    expect.anything(),
    { kind: 'user', username: 'tryninja', only_topics: true },
    expect.any(String),
  );
});

test('topic alert prioritizes topic and preserves its author filters for undo', async () => {
  const { calls, command, click, lookup } = setup();
  lookup.mockResolvedValue({
    ...post,
    type: 'tracked_topic',
    trackedTopic: 'topic-id',
    ignoredTopic: 'ignore-id',
  });
  const remove = jest
    .spyOn(topics, 'removeTrackedTopic')
    .mockResolvedValue({ post_id: 13, authors: ['alice'] } as never);
  const offer = jest.spyOn(undo, 'offerUndo').mockResolvedValue(undefined);
  await command();
  const [first] = calls[0].payload.reply_markup.inline_keyboard;
  expect(first.map((b) => b.text)).toEqual(['✅ Stop ignoring topic', '📗 Stop tracking topic']);
  await click(first[1].callback_data);
  expect(remove).toHaveBeenCalledWith(45, '701');
  expect(offer).toHaveBeenCalledWith(
    expect.anything(),
    { kind: 'topic', topic_id: 45, post_id: 13, authors: ['alice'] },
    expect.any(String),
  );
});
