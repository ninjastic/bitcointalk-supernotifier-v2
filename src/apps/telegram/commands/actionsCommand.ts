import escape from 'escape-html';
import { type Bot, InlineKeyboard } from 'grammy';
import { findNotificationPost } from '##/domain/notifications/notifications';
import { batchAddIgnoredBoards, removeIgnoredBoard } from '##/domain/tracking/ignored-boards';
import { addIgnoredTopic, removeIgnoredTopic } from '##/domain/tracking/ignored-topics';
import { saveTrackedBoard, deleteTrackedBoard } from '##/domain/tracking/tracked-boards';
import { addTrackedTopic, removeTrackedTopic } from '##/domain/tracking/tracked-topics';
import { saveTrackedUser, deleteTrackedUser } from '##/domain/tracking/tracked-users';
import { addIgnoredUser, removeIgnoredUser } from '##/domain/users/ignored-users';
import { removeTrackedPhrase } from '##/domain/tracking/tracked-phrases';
import { offerUndo } from '../callbacks/handle-undo';
import logger from '##/platform/logger';
import type IMenuContext from '../types/IMenuContext';

type Post = NonNullable<Awaited<ReturnType<typeof findNotificationPost>>>;

function topicTitle(post: Post) {
  return (
    post.topicTitle?.trim() ||
    post.title.replace(/^(?:Re:\s*)+/i, '').trim() ||
    `Topic #${post.topicId}`
  );
}

function reason(post: Post) {
  switch (post.type) {
    case 'tracked_phrase':
      return post.phrase
        ? `This post matched your phrase <b>“${escape(shortPhrase(post.phrase))}”</b>.`
        : 'This post matched a tracked phrase.';
    case 'tracked_user':
      return 'You received this post because you tracked the author.';
    case 'tracked_topic':
      return 'You received this reply because you tracked the topic.';
    case 'tracked_board':
      return 'A new topic was posted on a board you tracked.';
    case 'advanced_match':
      return 'This post matched one of your advanced rules.';
    default:
      return 'You were mentioned in this post.';
  }
}

function shortPhrase(phrase: string) {
  return phrase.length > 120 ? phrase.slice(0, 119) + '…' : phrase;
}

type Undo = Parameters<typeof offerUndo>[1];
type Target = {
  key: string;
  icon: string;
  label: string;
  name: string;
  track?: () => Promise<{ status: string }>;
  ignore?: () => Promise<{ status: string }>;
  untrack?: () => Promise<Undo | undefined>;
  unignore?: () => Promise<Undo | undefined>;
};

function actions(post: Post, telegram_id: string) {
  const { author, topicId, boardId, boardName, trackedAuthor, ignoredAuthor, phraseId, phrase } =
    post;
  const targets: Target[] = [
    {
      key: 'author',
      name: author,
      icon: '✍️',
      label: `author ${author}`,
      ignore: () => addIgnoredUser(author, telegram_id),
      track: () => saveTrackedUser({ telegram_id, username: author, only_topics: false }),
      untrack: trackedAuthor
        ? async () => {
            const { removed } = await deleteTrackedUser(telegram_id, trackedAuthor);
            return (
              removed && {
                kind: 'user',
                username: removed.username,
                only_topics: removed.only_topics,
              }
            );
          }
        : undefined,
      unignore: ignoredAuthor
        ? async () => {
            const removed = await removeIgnoredUser(ignoredAuthor, telegram_id);
            return { kind: 'ignored_user', username: removed.username };
          }
        : undefined,
    },
    {
      key: 'topic',
      name: topicTitle(post),
      icon: '📗',
      label: `“${topicTitle(post)}”`,
      ignore: () => addIgnoredTopic(topicId, telegram_id),
      track: () => addTrackedTopic(topicId, telegram_id),
      untrack: post.trackedTopic
        ? async () => {
            const removed = await removeTrackedTopic(topicId, telegram_id);
            return {
              kind: 'topic',
              topic_id: topicId,
              post_id: removed.post_id,
              authors: removed.authors,
            };
          }
        : undefined,
      unignore: post.ignoredTopic
        ? async () => {
            await removeIgnoredTopic(topicId, telegram_id);
            return { kind: 'ignored_topic', topic_id: topicId };
          }
        : undefined,
    },
  ];
  if (boardId && boardName) {
    targets.push({
      key: 'board',
      name: boardName,
      icon: '🗂️',
      label: `board ${boardName}`,
      ignore: () => batchAddIgnoredBoards([{ telegram_id, board_id: boardId }]),
      track: () => saveTrackedBoard({ telegram_id, board_id: boardId }),
      untrack: post.trackedBoard
        ? async () => {
            const result = await deleteTrackedBoard(telegram_id, boardId);
            return result.affected ? { kind: 'board', board_id: boardId } : undefined;
          }
        : undefined,
      unignore: post.ignoredBoard
        ? async () => {
            const result = await removeIgnoredBoard(telegram_id, boardId);
            return result.affected ? { kind: 'ignored_board', board_id: boardId } : undefined;
          }
        : undefined,
    });
  }
  if (post.type === 'tracked_phrase' && phraseId && phrase) {
    targets.push({
      key: 'phrase',
      name: phrase,
      icon: '💬',
      label: `phrase “${shortPhrase(phrase)}”`,
      untrack: async () => {
        const removed = await removeTrackedPhrase(phraseId, telegram_id);
        return { kind: 'phrase', phrase: removed.phrase };
      },
    });
  }
  const source = post.type === 'tracked_user' ? 'author' : post.type.replace('tracked_', '');
  return targets.toSorted((a, b) => Number(b.key === source) - Number(a.key === source));
}

function options(target: Target) {
  const { key, icon, unignore, untrack } = target;
  if (unignore || untrack) {
    return [
      ...(unignore ? [{ verb: 'unignore', text: `✅ Stop ignoring ${key}`, run: unignore }] : []),
      ...(untrack ? [{ verb: 'untrack', text: `${icon} Stop tracking ${key}`, run: untrack }] : []),
    ];
  }
  return [
    { verb: 'ignore', text: `🚫 Ignore ${key}`, run: target.ignore },
    { verb: 'track', text: `${icon} Track ${key}`, run: target.track },
  ];
}

const button =
  /^actions:([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}):(ignore|track|unignore|untrack):(author|topic|board|phrase)$/;

export function handleNotificationActions(bot: Bot<IMenuContext>) {
  bot.command('actions', async (ctx) => {
    const reply = ctx.message?.reply_to_message;
    const chatId = String(ctx.chat.id);
    const thread = { message_thread_id: ctx.message?.message_thread_id };
    if (!reply || reply.from?.id !== ctx.me.id) {
      await ctx.reply('Reply to a post notification from me with /actions.', thread);
      return;
    }
    const post = await findNotificationPost(chatId, reply.message_id);
    if (!post) {
      await ctx.reply(
        'No post found for this message. Try a newer post notification or use /menu.',
        thread,
      );
      return;
    }
    const keyboard = new InlineKeyboard(
      actions(post, chatId).map((target) =>
        options(target).map(({ verb, text }) =>
          InlineKeyboard.text(text, `actions:${post.id}:${verb}:${target.key}`),
        ),
      ),
    );
    keyboard.row().text('✖️ Close', 'actions:close');
    const topicUrl = `https://bitcointalk.org/index.php?topic=${post.topicId}.0`;
    const message = [
      '<b>Quick actions</b>',
      '',
      `📗 <a href="${topicUrl}">${escape(topicTitle(post))}</a>`,
      `✍️ Post by <b>${escape(post.author)}</b>`,
      ...(post.boardName ? [`🗂️ ${escape(post.boardName)}`] : []),
      '',
      reason(post),
      ...(post.type === 'tracked_phrase' && !post.phraseId
        ? ['You no longer track this phrase.']
        : []),
      '<i>Tracking can override ignores. Manage your rules in /menu.</i>',
    ].join('\n');
    await ctx.reply(message, {
      ...thread,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      reply_markup: keyboard,
    });
  });

  bot.callbackQuery('actions:close', async (ctx) => {
    await ctx.answerCallbackQuery();
    await ctx.deleteMessage().catch(() => ctx.editMessageReplyMarkup());
  });

  bot.callbackQuery(button, async (ctx) => {
    const [, id, verb, key] = ctx.match;
    const chatId = String(ctx.chat.id);
    const post = await findNotificationPost(chatId, id);
    const target = post && actions(post, chatId).find((item) => item.key === key);
    const action = target && options(target).find((option) => option.verb === verb);
    if (!target || !action?.run) {
      await ctx.answerCallbackQuery('This action is unavailable. Use /menu.');
      return;
    }
    await ctx.answerCallbackQuery('Saving…');
    let result;
    try {
      result = await action.run();
    } catch (error) {
      logger.error({ error, chatId, id, verb, key }, 'Could not save notification action');
      await ctx.reply('Could not save this rule. Tap again to retry.', {
        message_thread_id: ctx.msg?.message_thread_id,
      });
      return;
    }
    let message = 'This rule was already removed.';
    if (result && 'status' in result) {
      const status = result.status === 'created' ? 'Now' : 'Already';
      message = `${status} ${verb === 'track' ? 'tracking' : 'ignoring'} ${target.label}.`;
    } else if (result) {
      message = `Stopped ${verb === 'untrack' ? 'tracking' : 'ignoring'} ${target.label}.`;
      await offerUndo(ctx, result, target.name).catch((error) => {
        logger.warn({ error, chatId }, 'Could not offer notification action undo');
      });
    }
    message += ' Manage rules in /menu.';
    await ctx.editMessageText(message).catch(() =>
      ctx.reply(message, {
        message_thread_id: ctx.msg?.message_thread_id,
      }),
    );
  });
}
