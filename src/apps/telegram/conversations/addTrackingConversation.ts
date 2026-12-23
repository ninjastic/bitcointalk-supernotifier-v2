import type { Conversation } from '@grammyjs/conversations';
import { InlineKeyboard } from 'grammy';
import { getBoardWithChildren } from '##/domain/posts/boards';
import { batchSaveTrackedBoards } from '##/domain/tracking/tracked-boards';
import { createTrackedPhrase } from '##/domain/tracking/tracked-phrases';
import { addTrackedTopic } from '##/domain/tracking/tracked-topics';
import { saveTrackedUser } from '##/domain/tracking/tracked-users';
import logger from '##/platform/logger';
import { replyTemporarily, scheduleDeletion, temporaryHint } from '../feedback';
import { replyHtmlMenuFromConversation } from '../menus/menu-utils';
import trackedBoardsMenu, { TRACKED_BOARDS_MENU_HTML } from '../menus/trackedBoardsMenu';
import trackedPhrasesMenu, { TRACKED_PHRASES_MENU_HTML } from '../menus/trackedPhrasesMenu';
import trackedTopicsMenu, { TRACKED_TOPICS_MENU_HTML } from '../menus/trackedTopicsMenu';
import trackedUsersMenu, { TRACKED_USERS_MENU_HTML } from '../menus/trackedUsersMenu';
import type IMenuContext from '../types/IMenuContext';

type TrackingConversation = Conversation<IMenuContext, IMenuContext>;
const TIMEOUT_SECONDS = 5 * 60;
const prompts = {
  phrase: [
    '🔤 Track a phrase\n\nSend the phrase you want to track.',
    TRACKED_PHRASES_MENU_HTML,
    trackedPhrasesMenu,
  ],
  topic: [
    '💬 Track a topic\n\nSend a BitcoinTalk topic URL or ID.',
    TRACKED_TOPICS_MENU_HTML,
    trackedTopicsMenu,
  ],
  board: [
    '🗂 Track a board\n\nSend a BitcoinTalk board URL or ID.',
    TRACKED_BOARDS_MENU_HTML,
    trackedBoardsMenu,
  ],
  user: [
    '👤 Track a user\n\nSend a BitcoinTalk username.',
    TRACKED_USERS_MENU_HTML,
    trackedUsersMenu,
  ],
} as const;
type Kind = keyof typeof prompts;

function forumId(text: string, kind: 'board' | 'topic') {
  const match = text.match(
    /^(?:https?:\/\/)?(?:www\.)?bitcointalk\.org\/index\.php\?(topic|board)=(\d+)(?:\.[\w-]+)?(?:[;#&][^\s]*)?$/i,
  );
  if (match && match[1].toLowerCase() !== kind) return null;
  const digits = match?.[2] ?? text;
  if (!/^\d+$/.test(digits)) return null;
  const id = Number(digits);
  return id > 0 && id <= 2147483647 ? id : null;
}

// Also recognize buttons on board and user prompts sent before this rollout.
export const trackingButtonPattern = /^(?:track-add:|(?:tbc|tbx|tuc|tux)\/)/;

export async function expiredTrackingButton(ctx: IMenuContext) {
  await ctx.answerCallbackQuery('This prompt expired. Use /menu to start again.');
}

type Choice = [label: string, value: string];

async function ask(
  conversation: TrackingConversation,
  start: IMenuContext,
  text: string,
  choices: Choice[] = [],
): Promise<string | null> {
  const group = start.chat.type !== 'private';
  const thread = start.msg?.message_thread_id;
  const promptId = await conversation.external(async (ctx) => {
    const keyboard = new InlineKeyboard();
    for (const [label, value] of choices) keyboard.text(label, 'track-add:' + value).row();
    keyboard.text('Cancel', 'track-add:cancel');
    const prompt = await ctx.reply(
      group && !choices.length ? text + '\n\nReply directly to this message.' : text,
      { reply_markup: keyboard, message_thread_id: thread },
    );
    // Remove abandoned prompts even when no further update arrives.
    await scheduleDeletion(start.chat.id, prompt.message_id, TIMEOUT_SECONDS).catch((error) =>
      logger.warn(
        { error, promptId: prompt.message_id },
        'Could not schedule tracking prompt cleanup',
      ),
    );
    return prompt.message_id;
  });

  const input = await conversation.wait({ maxMilliseconds: TIMEOUT_SECONDS * 1000 });
  const data = input.callbackQuery?.data;
  const message = input.message;
  const reply = message?.reply_to_message;
  const replyId = reply?.message_id;
  const directReply = replyId === promptId;
  const value = message?.text?.trim() ?? '';
  const command = value.match(/^\/(\w+)(?:@(\w+))?(?:\s|$)/);
  const incomingThread = input.msg?.message_thread_id;
  const sameThread =
    incomingThread === thread ||
    (!thread && !input.msg?.is_topic_message && directReply) ||
    (!group && incomingThread === undefined && directReply);
  if (input.from?.id !== start.from.id || (group && !sameThread)) {
    if (input.callbackQuery) {
      await input.answerCallbackQuery('Another tracking request is active in this chat.');
    }
    return conversation.skip();
  }

  const clean = () =>
    start.api.deleteMessage(start.chat.id, promptId).catch(() => {
      // The delayed cleanup job will retry if immediate deletion fails.
    });
  if (data && trackingButtonPattern.test(data)) {
    const action = data.slice('track-add:'.length);
    if (
      !data.startsWith('track-add:') ||
      !sameThread ||
      input.callbackQuery.message?.message_id !== promptId ||
      (action !== 'cancel' && !choices.some(([, option]) => option === action))
    ) {
      await expiredTrackingButton(input);
      return conversation.skip();
    }
    await input.answerCallbackQuery().catch(() => {});
    await clean();
    return action === 'cancel' ? null : action;
  }
  if (command?.[2] && command[2].toLowerCase() !== start.me.username.toLowerCase()) {
    return conversation.skip();
  }
  if (
    data ||
    command ||
    message?.entities?.some((e) => e.type === 'bot_command' && e.offset === 0)
  ) {
    await clean();
    if (command?.[1] === 'cancel') return null;
    // Let ordinary commands (including /menu) and navigation run normally.
    return conversation.halt({ next: true });
  }
  if (!message || (group && !directReply)) return conversation.skip();
  if (!sameThread) {
    await temporaryHint(
      conversation,
      'Your tracking prompt is in another topic. Return there or send /menu to start again here.',
    );
    return conversation.skip();
  }
  // A topic creation service message can have a chat-local message ID.
  // Same-thread input referring to it is an ordinary message.
  const topicRoot = thread !== undefined && (replyId === thread || !!reply?.forum_topic_created);
  if (reply && !directReply && !topicRoot) {
    await temporaryHint(
      conversation,
      'Send a new message or reply directly to the current tracking prompt.',
    );
    return conversation.skip();
  }
  if (choices.length) {
    await temporaryHint(conversation, 'Choose an option above or tap Cancel.');
    return conversation.skip();
  }
  await clean();
  return value;
}

function success(label: string) {
  return `✅ Now tracking “${label.length > 120 ? label.slice(0, 119) + '…' : label}”.`;
}

function reactionSuccess(label: string) {
  return { reaction: '👍' as const, fallback: success(label) };
}

async function collectAndSave(conversation: TrackingConversation, start: IMenuContext, kind: Kind) {
  const telegram_id = String(start.chat.id);
  const duplicate = `You are already tracking this ${kind}.`;
  while (true) {
    const text = await ask(conversation, start, prompts[kind][0]);
    if (text === null) return;
    switch (kind) {
      case 'phrase': {
        if (!text) {
          await temporaryHint(conversation, 'Send a non-empty phrase.');
          continue;
        }
        const result = await conversation.external(() =>
          createTrackedPhrase({ telegram_id, phrase: text }),
        );
        return result.status === 'created' ? reactionSuccess(text) : duplicate;
      }
      case 'topic': {
        const id = forumId(text, kind);
        if (!id) {
          await temporaryHint(conversation, 'Send a numeric topic ID or a BitcoinTalk topic URL.');
          continue;
        }
        await start
          .replyWithChatAction('typing', { message_thread_id: start.msg?.message_thread_id })
          .catch(() => {});
        return conversation.external(async () => {
          const result = await addTrackedTopic(id, telegram_id);
          return result.status === 'created'
            ? reactionSuccess(result.item.post?.title || `Topic #${id}`)
            : duplicate;
        });
      }
      case 'board': {
        const id = forumId(text, kind);
        const boards = id ? await conversation.external(() => getBoardWithChildren(id)) : [];
        if (!boards.length) {
          await temporaryHint(
            conversation,
            'Board not found. Send a numeric board ID or a BitcoinTalk board URL.',
          );
          continue;
        }
        const choices: Choice[] = [['Track this board', 'one']];
        if (boards.length > 1) choices.push([`Include child boards (${boards.length - 1})`, 'all']);
        const choice = await ask(conversation, start, boards[0].name, choices);
        if (!choice) return;
        const selected = choice === 'all' ? boards : boards.slice(0, 1);
        const result = await conversation.external(() =>
          batchSaveTrackedBoards(selected.map(({ board_id }) => ({ telegram_id, board_id }))),
        );
        if (result.status === 'already_tracked')
          return selected.length === 1 ? duplicate : 'You already track all these boards.';
        if (selected.length === 1) return success(boards[0].name);
        const count = result.item.length;
        return `✅ Added ${count} new board${count === 1 ? '' : 's'}. ${selected.length - count} already tracked.`;
      }
      case 'user': {
        if (!text || text.length > 25 || /[\r\n]|https?:\/\/|bitcointalk\.org\//i.test(text)) {
          await temporaryHint(
            conversation,
            'Send a forum username of up to 25 characters. Leave out the profile URL.',
          );
          continue;
        }
        const choice = await ask(conversation, start, `Track ${text}?`, [
          ['All posts', 'posts'],
          ['New topics only', 'topics'],
        ]);
        if (!choice) return;
        const result = await conversation.external(() =>
          saveTrackedUser({
            telegram_id,
            username: text.toLowerCase(),
            only_topics: choice === 'topics',
          }),
        );
        return result.status === 'created' ? success(text) : duplicate;
      }
    }
  }
}

export async function addTrackingConversation(
  conversation: TrackingConversation,
  start: IMenuContext,
  kind: Kind,
) {
  let feedback: Awaited<ReturnType<typeof collectAndSave>>;
  try {
    feedback = await collectAndSave(conversation, start, kind);
  } catch (error) {
    logger.error({ error, kind, chatId: start.chat.id }, 'Tracking request failed');
    feedback = `Could not confirm this ${kind}. Check your list and try again.`;
  }
  if (feedback) {
    await conversation.external(async (ctx) => {
      ctx.session.page = 0;
      if (kind === 'topic') ctx.session.trackedTopicsSearch = null;
      // The external context targets the accepted input, including after retries.
      if (typeof feedback !== 'string' && (await ctx.react(feedback.reaction).catch(() => false)))
        return;
      const text = typeof feedback === 'string' ? feedback : feedback.fallback;
      await replyTemporarily(ctx, text).catch((error) =>
        logger.warn({ error }, 'Tracking feedback failed'),
      );
    });
  }
  const [, html, menu] = prompts[kind];
  try {
    await replyHtmlMenuFromConversation(conversation, start, html, menu);
  } catch (error) {
    logger.error({ error, kind }, 'Could not refresh tracking list');
    await start.reply('Could not refresh your list. Use /menu to reopen it.', {
      message_thread_id: start.msg?.message_thread_id,
    });
  }
}
