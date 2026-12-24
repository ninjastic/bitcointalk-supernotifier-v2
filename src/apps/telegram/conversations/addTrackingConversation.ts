import { getBoardWithChildren } from '##/domain/posts/boards';
import { batchAddIgnoredBoards } from '##/domain/tracking/ignored-boards';
import { addIgnoredTopic } from '##/domain/tracking/ignored-topics';
import { batchSaveTrackedBoards } from '##/domain/tracking/tracked-boards';
import { createTrackedPhrase } from '##/domain/tracking/tracked-phrases';
import { addTrackedTopic, createTrackedTopicUser } from '##/domain/tracking/tracked-topics';
import { saveTrackedUser } from '##/domain/tracking/tracked-users';
import { addIgnoredUser } from '##/domain/users/ignored-users';
import logger from '##/platform/logger';
import { replyTemporarily, temporaryHint } from '../feedback';
import ignoredBoardsMenu, { IGNORED_BOARDS_MENU_HTML } from '../menus/ignoredBoardsMenu';
import ignoredTopicsMenu, { IGNORED_TOPICS_MENU_HTML } from '../menus/ignoredTopicsMenu';
import ignoredUsersMenu, { IGNORED_USERS_MENU_HTML } from '../menus/ignoredUsersMenu';
import { replyHtmlMenuFromConversation } from '../menus/menu-utils';
import trackedBoardsMenu, { TRACKED_BOARDS_MENU_HTML } from '../menus/trackedBoardsMenu';
import trackedPhrasesMenu, { TRACKED_PHRASES_MENU_HTML } from '../menus/trackedPhrasesMenu';
import trackedTopicsMenu, {
  TRACKED_TOPICS_MENU_HTML,
  trackedTopicAuthorsHtml,
  trackedTopicAuthorsMenu,
} from '../menus/trackedTopicsMenu';
import trackedUsersMenu, { TRACKED_USERS_MENU_HTML } from '../menus/trackedUsersMenu';
import type IMenuContext from '../types/IMenuContext';
import {
  askPrompt,
  DEFAULT_TRACKING_PATTERN,
  forumId,
  isValidForumUsername,
  type Choice,
  type PromptConversation,
} from './prompt';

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
  ignoredBoard: [
    '🚫 Ignore a board\n\nSend a BitcoinTalk board URL or ID.',
    IGNORED_BOARDS_MENU_HTML,
    ignoredBoardsMenu,
  ],
  ignoredTopic: [
    '🔇 Ignore a topic\n\nSend a BitcoinTalk topic URL or ID.',
    IGNORED_TOPICS_MENU_HTML,
    ignoredTopicsMenu,
  ],
  ignoredUser: [
    '🚫 Ignore a user\n\nSend a BitcoinTalk username.',
    IGNORED_USERS_MENU_HTML,
    ignoredUsersMenu,
  ],
  topicAuthor: [
    '👤 Whitelist an author\n\nSend a BitcoinTalk username.',
    TRACKED_TOPICS_MENU_HTML,
    trackedTopicAuthorsMenu,
  ],
  topicSearch: [
    '🔎 Search tracked topics\n\nSend a topic title or ID.',
    TRACKED_TOPICS_MENU_HTML,
    trackedTopicsMenu,
  ],
} as const;
type Kind = keyof typeof prompts;

// Also recognize buttons on board, user, and ignored-board prompts sent before this rollout.
export const trackingButtonPattern = DEFAULT_TRACKING_PATTERN;

export async function expiredTrackingButton(ctx: IMenuContext) {
  await ctx.answerCallbackQuery('This prompt expired. Use /menu to start again.');
}

function success(label: string) {
  return `✅ Now tracking “${label.length > 120 ? label.slice(0, 119) + '…' : label}”.`;
}

function ignoredSuccess(label: string) {
  return `✅ Now ignoring “${label.length > 120 ? label.slice(0, 119) + '…' : label}”.`;
}

function reactionSuccess(label: string, fallback = success(label)) {
  return { reaction: '👍' as const, fallback };
}

async function collectAndSave(
  conversation: PromptConversation,
  start: IMenuContext,
  kind: Kind,
  topicId?: number,
) {
  const telegram_id = String(start.chat.id);
  const duplicate = `You are already tracking this ${kind}.`;
  const targetTopicId =
    kind === 'topicAuthor'
      ? (topicId ??
        (await conversation.external((ctx) => ctx.session.selectedTrackedTopicId ?? undefined)))
      : undefined;

  if (kind === 'topicAuthor' && targetTopicId == null) {
    return 'No tracked topic selected. Reopen /menu and try again.';
  }

  while (true) {
    const text = await askPrompt(conversation, start, prompts[kind][0]);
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
        const choice = await askPrompt(conversation, start, boards[0].name, choices);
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
        if (!isValidForumUsername(text)) {
          await temporaryHint(
            conversation,
            'Send a forum username of up to 25 characters. Leave out the profile URL.',
          );
          continue;
        }
        const choice = await askPrompt(conversation, start, `Track ${text}?`, [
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
      case 'ignoredBoard': {
        const id = forumId(text, 'board');
        const boards = id ? await conversation.external(() => getBoardWithChildren(id)) : [];
        if (!boards.length) {
          await temporaryHint(
            conversation,
            'Board not found. Send a numeric board ID or a BitcoinTalk board URL.',
          );
          continue;
        }
        const choices: Choice[] = [['Ignore this board', 'one']];
        if (boards.length > 1) choices.push([`Include child boards (${boards.length - 1})`, 'all']);
        const choice = await askPrompt(conversation, start, boards[0].name, choices);
        if (!choice) return;
        const selected = choice === 'all' ? boards : boards.slice(0, 1);
        const result = await conversation.external(() =>
          batchAddIgnoredBoards(selected.map(({ board_id }) => ({ telegram_id, board_id }))),
        );
        if (result.status === 'already_tracked')
          return selected.length === 1
            ? 'You are already ignoring this board.'
            : 'You already ignore all these boards.';
        if (selected.length === 1) return ignoredSuccess(boards[0].name);
        const count = result.item.length;
        return `✅ Ignoring ${count} new board${count === 1 ? '' : 's'}. ${selected.length - count} already ignored.`;
      }
      case 'ignoredTopic': {
        const id = forumId(text, 'topic');
        if (!id) {
          await temporaryHint(conversation, 'Send a numeric topic ID or a BitcoinTalk topic URL.');
          continue;
        }
        await start
          .replyWithChatAction('typing', { message_thread_id: start.msg?.message_thread_id })
          .catch(() => {});
        return conversation.external(async () => {
          try {
            const result = await addIgnoredTopic(id, telegram_id);
            const title = result.post?.title || `Topic #${id}`;
            return reactionSuccess(title, ignoredSuccess(title));
          } catch (error) {
            if (error instanceof Error && error.message === 'Topic already being ignored.') {
              return 'You are already ignoring this topic.';
            }
            throw error;
          }
        });
      }
      case 'ignoredUser': {
        if (!isValidForumUsername(text)) {
          await temporaryHint(
            conversation,
            'Send a forum username of up to 25 characters. Leave out the profile URL.',
          );
          continue;
        }
        return conversation.external(async () => {
          try {
            await addIgnoredUser(text.toLowerCase(), telegram_id);
            return reactionSuccess(text, ignoredSuccess(text));
          } catch (error) {
            if (error instanceof Error && error.message === 'User already being ignored.') {
              return 'You are already ignoring this user.';
            }
            throw error;
          }
        });
      }
      case 'topicAuthor': {
        if (!isValidForumUsername(text)) {
          await temporaryHint(
            conversation,
            'Send a forum username of up to 25 characters. Leave out the profile URL.',
          );
          continue;
        }
        return conversation.external(async (ctx) => {
          try {
            await createTrackedTopicUser({
              telegram_id,
              topic_id: targetTopicId!,
              username: text.toLowerCase(),
            });
            ctx.session.selectedTrackedTopicId = targetTopicId!;
            return reactionSuccess(text);
          } catch (error) {
            if (
              error instanceof Error &&
              error.message === 'User already exists in the specified tracked topic'
            ) {
              return 'You already added this user.';
            }
            throw error;
          }
        });
      }
      case 'topicSearch': {
        if (!text) {
          await temporaryHint(conversation, 'Send a non-empty search term.');
          continue;
        }
        await conversation.external((ctx) => {
          ctx.session.trackedTopicsSearch = text;
          ctx.session.page = 0;
        });
        return;
      }
    }
  }
}

export async function addTrackingConversation(
  conversation: PromptConversation,
  start: IMenuContext,
  kind: Kind,
  topicId?: number,
) {
  let feedback: Awaited<ReturnType<typeof collectAndSave>>;
  try {
    feedback = await collectAndSave(conversation, start, kind, topicId);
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
    if (kind === 'topicAuthor') {
      const targetTopicId =
        topicId ??
        (await conversation.external((ctx) => ctx.session.selectedTrackedTopicId ?? undefined));
      if (targetTopicId == null) {
        await replyHtmlMenuFromConversation(
          conversation,
          start,
          TRACKED_TOPICS_MENU_HTML,
          trackedTopicsMenu,
        );
      } else {
        await replyHtmlMenuFromConversation(
          conversation,
          start,
          async (externalCtx) =>
            (await trackedTopicAuthorsHtml(externalCtx)) ?? TRACKED_TOPICS_MENU_HTML,
          trackedTopicAuthorsMenu,
        );
      }
      return;
    }
    await replyHtmlMenuFromConversation(conversation, start, html, menu);
  } catch (error) {
    logger.error({ error, kind }, 'Could not refresh tracking list');
    await start.reply('Could not refresh your list. Use /menu to reopen it.', {
      message_thread_id: start.msg?.message_thread_id,
    });
  }
}
