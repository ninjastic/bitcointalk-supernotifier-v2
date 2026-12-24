import { type Bot, InlineKeyboard } from 'grammy';
import {
  createAdvancedMatch,
  type CreateAdvancedMatchInput,
} from '##/domain/tracking/advanced-matches';
import { batchAddIgnoredBoards } from '##/domain/tracking/ignored-boards';
import { addIgnoredTopic } from '##/domain/tracking/ignored-topics';
import { saveTrackedBoard } from '##/domain/tracking/tracked-boards';
import { createTrackedPhrase } from '##/domain/tracking/tracked-phrases';
import { addTrackedTopic, createTrackedTopicUser } from '##/domain/tracking/tracked-topics';
import { saveTrackedUser } from '##/domain/tracking/tracked-users';
import { addIgnoredUser } from '##/domain/users/ignored-users';
import { cache, getRedisClient } from '##/platform/cache/cache';
import logger from '##/platform/logger';
import { FEEDBACK_SECONDS, replyTemporarily } from '../feedback';
import type IMenuContext from '../types/IMenuContext';

type Subscription =
  | { kind: 'topic'; topic_id: number }
  | { kind: 'board'; board_id: number }
  | { kind: 'user'; username: string; only_topics: boolean }
  | { kind: 'phrase'; phrase: string }
  | { kind: 'rule'; rule: Omit<CreateAdvancedMatchInput, 'telegram_id'> }
  | { kind: 'ignored_board'; board_id: number }
  | { kind: 'ignored_topic'; topic_id: number }
  | { kind: 'ignored_user'; username: string }
  | { kind: 'topic_author'; topic_id: number; username: string };

const kindLabels: Record<Subscription['kind'], string> = {
  topic: 'topic',
  board: 'board',
  user: 'user',
  phrase: 'phrase',
  rule: 'rule',
  ignored_board: 'ignored board',
  ignored_topic: 'ignored topic',
  ignored_user: 'ignored user',
  topic_author: 'whitelisted author',
};

function undoKey(ctx: IMenuContext, token: string) {
  return `telegramUndo:${ctx.chat.id}:${ctx.from.id}:${token}`;
}

export async function offerUndo(ctx: IMenuContext, subscription: Subscription, label: string) {
  const token = crypto.randomUUID();
  await cache.save(undoKey(ctx, token), subscription, 'EX', FEEDBACK_SECONDS);
  await replyTemporarily(
    ctx,
    `Removed ${kindLabels[subscription.kind]} “${label.slice(0, 100)}”.`,
    new InlineKeyboard().text(`Undo (${FEEDBACK_SECONDS}s)`, `undo:${token}`),
  );
}

async function restore(telegram_id: string, subscription: Subscription) {
  switch (subscription.kind) {
    case 'topic':
      return addTrackedTopic(subscription.topic_id, telegram_id);
    case 'board':
      return saveTrackedBoard({ telegram_id, board_id: subscription.board_id });
    case 'user':
      return saveTrackedUser({
        telegram_id,
        username: subscription.username,
        only_topics: subscription.only_topics,
      });
    case 'phrase':
      return createTrackedPhrase({ telegram_id, phrase: subscription.phrase });
    case 'rule':
      return createAdvancedMatch({ ...subscription.rule, telegram_id });
    case 'ignored_board':
      return batchAddIgnoredBoards([{ telegram_id, board_id: subscription.board_id }]);
    case 'ignored_topic':
      try {
        return await addIgnoredTopic(subscription.topic_id, telegram_id);
      } catch (error) {
        if (error instanceof Error && error.message === 'Topic already being ignored.') {
          return { status: 'already_tracked' as const };
        }
        throw error;
      }
    case 'ignored_user':
      try {
        return await addIgnoredUser(subscription.username, telegram_id);
      } catch (error) {
        if (error instanceof Error && error.message === 'User already being ignored.') {
          return { status: 'already_tracked' as const };
        }
        throw error;
      }
    case 'topic_author':
      try {
        return await createTrackedTopicUser({
          telegram_id,
          topic_id: subscription.topic_id,
          username: subscription.username,
        });
      } catch (error) {
        if (
          error instanceof Error &&
          error.message === 'User already exists in the specified tracked topic'
        ) {
          return { status: 'already_tracked' as const };
        }
        throw error;
      }
  }
}

export function handleUndo(bot: Bot<IMenuContext>) {
  bot.callbackQuery(/^undo:([a-f0-9-]{36})$/, async (ctx) => {
    // Claim once, even when two taps arrive concurrently.
    const data = await getRedisClient().getdel(undoKey(ctx, ctx.match[1]));
    if (!data) {
      await ctx.answerCallbackQuery({
        text: 'Undo is no longer available for you.',
        show_alert: true,
      });
      return;
    }

    let feedback = 'Subscription restored. Reopen /menu to see it.';
    try {
      const result = await restore(String(ctx.chat.id), JSON.parse(data));
      if ('status' in result && result.status === 'already_tracked') {
        feedback = 'Already tracking this item. Your current settings were kept.';
      }
    } catch (error) {
      logger.warn({ error, chatId: ctx.chat.id }, 'Could not restore subscription');
      await ctx.answerCallbackQuery({
        text: 'Could not restore this subscription. Check /menu to add it again.',
        show_alert: true,
      });
      return;
    }
    await ctx.answerCallbackQuery(feedback);
    await ctx.deleteMessage().catch(() => {});
  });
}
