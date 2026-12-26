import { UnrecoverableError, type Job } from 'bullmq';
import { HttpError } from 'grammy';
import type TelegramBot from '##/apps/telegram/bot';

import { findUserByTelegramId, setUserBlocked } from '##/domain/users/users';
import type { RecipeNames } from '##/platform/queues/types';
import {
  deleteTelegramTopic,
  getTelegramTopicThread,
  saveTelegramTopicThread,
  topicsAvailableFor,
  type TopicCategory,
} from '##/domain/notifications/telegram-topics';
import logger from '##/platform/logger';

import { telegramFresh } from '##/domain/notifications/freshness';
class ExpiredAlert extends Error {}
function ensureFresh(job?: DeliveryJob) {
  if (job?.data !== undefined && !telegramFresh(job.name, job.data)) throw new ExpiredAlert();
}
class BlockedRecipient extends Error {}

export async function runTelegramJob<T>(job: DeliveryJob, run: () => Promise<T>) {
  try {
    if ((job.progress as { state?: string })?.state !== 'sent') ensureFresh(job);
    return await run();
  } catch (error) {
    if (!(error instanceof BlockedRecipient || error instanceof ExpiredAlert)) throw error;

    const result = {
      status: 'skipped',
      reason: error instanceof ExpiredAlert ? 'expired' : 'user_blocked',
    } as const;
    await job.updateProgress({ state: result.status, reason: result.reason });
    logger.info({ jobName: job.name, reason: result.reason }, 'Telegram notification skipped');
    return result;
  }
}

const blockedErrors = [
  /Forbidden: bot was blocked by the user/i,
  /Forbidden: user is deactivated/i,
  /Forbidden: bot was kicked from the group chat/i,
  /Forbidden: the group chat was deleted/i,
  /Bad Request: chat not found/i,
];

export async function checkBotNotificationError(
  error: unknown,
  telegramId: string,
  ...meta: unknown[]
): Promise<boolean> {
  const err = error as {
    description?: string;
    response?: { description?: string };
    message?: string;
  };
  const description = err?.description || err?.response?.description || err?.message || '';
  if (!blockedErrors.some((pattern) => pattern.test(description))) {
    logger.error({ error, telegramId, meta }, 'Telegram API request failed');
    return false;
  }

  await setUserBlocked(telegramId);
  logger.info({ telegramId, meta }, 'Telegram user marked as blocked');
  return true;
}

const recipeTopics: Record<RecipeNames, TopicCategory | null> = {
  sendMentionNotification: 'mentions',
  sendMeritNotification: 'merits',
  sendTopicTrackingNotification: 'topics',
  sendTrackedUserNotification: 'users',
  sendPhraseTrackingNotification: 'phrases',
  sendTrackedBoardNotification: 'boards',
  sendAdvancedMatchNotification: null,
  sendAutoTrackTopicRequestNotification: null,
  sendRemovedTopicNotification: null,
  sendSigBanNotification: null,
  sendApiNotification: null,
};

const topicNames: Record<TopicCategory, string> = {
  mentions: '💬 Mentions',
  merits: '⭐ Merits',
  topics: '📄 Tracked Topics',
  users: '👤 Tracked Users',
  phrases: '🔍 Tracked Phrases',
  boards: '🗂️ Tracked Boards',
};

const CREATE_COOLDOWN_MS = 5 * 60 * 1000;
const pendingTopicCreates = new Map<string, Promise<number | undefined>>();
const topicCreateCooldowns = new Map<string, number>();

export function clearTopicCreateCooldowns(): void {
  topicCreateCooldowns.clear();
}

async function resolveTopicThread(
  bot: TelegramBot,
  telegramId: string,
  category: TopicCategory,
): Promise<number | undefined> {
  const existing = await getTelegramTopicThread(telegramId, category);
  if (existing) return existing;

  const key = `${telegramId}:${category}`;
  const cooldownUntil = topicCreateCooldowns.get(key);
  if (cooldownUntil !== undefined) {
    if (Date.now() < cooldownUntil) return undefined;
    topicCreateCooldowns.delete(key);
  }

  const inFlight = pendingTopicCreates.get(key);
  if (inFlight) return inFlight;

  const creation = Promise.resolve()
    .then(async () => {
      try {
        const created = await bot.instance.api.createForumTopic(telegramId, topicNames[category]);
        await saveTelegramTopicThread(telegramId, category, created.message_thread_id).catch(
          (err) =>
            logger.error(
              { err, telegramId, category, message_thread_id: created.message_thread_id },
              'Could not persist created Telegram topic',
            ),
        );
        return created.message_thread_id;
      } catch (error) {
        const err = error as {
          error_code?: number;
          description?: string;
          parameters?: { retry_after?: number };
          message?: string;
        };
        if (err?.error_code === 403) {
          const blocked = await checkBotNotificationError(error, telegramId);
          if (blocked) {
            throw new BlockedRecipient(
              err.message ?? err.description ?? 'Telegram user blocked bot',
            );
          }
        }
        const cooldownMs =
          err?.error_code === 429
            ? Math.max(5_000, (err.parameters?.retry_after ?? 5) * 1000)
            : CREATE_COOLDOWN_MS;
        const now = Date.now();
        if (topicCreateCooldowns.size >= 500) {
          for (const [entryKey, expiresAt] of topicCreateCooldowns) {
            if (expiresAt <= now) topicCreateCooldowns.delete(entryKey);
          }
        }
        topicCreateCooldowns.set(key, now + cooldownMs);
        logger.warn(
          { telegramId, category, code: err?.error_code, description: err?.description },
          'Telegram topic creation failed, delivering to General',
        );
        return undefined;
      }
    })
    .finally(() => {
      pendingTopicCreates.delete(key);
    });
  pendingTopicCreates.set(key, creation);
  return creation;
}

export function toLegacyTelegramHtml(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>\s*<p>/gi, '\n\n')
    .replace(/<\/?p>/gi, '\n')
    .replace(/<\/blockquote>/gi, '</blockquote>\n')
    .replace(/<footer>/gi, '\n')
    .replace(/<\/footer>/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

type SendRichTelegramMessageOptions = NonNullable<
  Parameters<TelegramBot['instance']['api']['sendRichMessage']>[2]
>;

type SendTelegramMessageOptions = NonNullable<
  Parameters<TelegramBot['instance']['api']['sendMessage']>[2]
>;

export type DeliveryJob = Pick<Job, 'progress' | 'updateProgress'> & {
  name?: string;
  data?: unknown;
};

function missingThread(error: unknown): boolean {
  const err = error as { error_code?: number; description?: string };
  return (
    err?.error_code === 400 &&
    /^(?:Bad Request: )?(?:message[ _]thread[ _]not[ _]found|TOPIC_ID_INVALID|TOPIC_DELETED|TOPIC_CLOSED)$/i.test(
      err.description ?? '',
    )
  );
}

interface DeliveryReceipt {
  message_id: number;
  notificationId: string;
}

export async function sendRichTelegramMessage(
  bot: TelegramBot,
  chatId: string | number,
  html: string,
  job?: DeliveryJob,
  options: SendRichTelegramMessageOptions = {},
): Promise<DeliveryReceipt> {
  const progress = job?.progress as
    | ({ state: 'sent' } & DeliveryReceipt)
    | { state: 'sending' }
    | undefined;
  // A bookkeeping retry can resume after the Telegram API call.
  if (progress?.state === 'sent') return progress;
  if (progress?.state === 'sending')
    throw new UnrecoverableError('Unconfirmed Telegram delivery. Verify before resending.');

  const telegramId = String(chatId);
  const user = await findUserByTelegramId(telegramId);
  if (user?.blocked) throw new BlockedRecipient('Telegram recipient already blocked');
  const category = job?.name ? recipeTopics[job.name as RecipeNames] : null;
  const threadId =
    category &&
    user &&
    !user.is_group &&
    user.enable_topics &&
    topicsAvailableFor(telegramId) &&
    bot.instance.isInited() &&
    bot.instance.botInfo.has_topics_enabled
      ? await resolveTopicThread(bot, telegramId, category)
      : undefined;

  function send(thread?: number) {
    ensureFresh(job);
    const params = thread ? { ...options, message_thread_id: thread } : options;
    return user?.enable_new_notifications
      ? bot.instance.api.sendRichMessage(chatId, { html, skip_entity_detection: true }, params)
      : bot.instance.api.sendMessage(chatId, toLegacyTelegramHtml(html), {
          ...(params as SendTelegramMessageOptions),
          parse_mode: 'HTML',
        });
  }

  async function deliver() {
    if (!category) return send();

    let thread = threadId;
    for (let attempt = 0; thread && attempt < 2; attempt++) {
      try {
        return await send(thread);
      } catch (error) {
        if (!missingThread(error)) throw error;
      }

      // A concurrent delivery may already have replaced this thread.
      try {
        await deleteTelegramTopic(telegramId, category, thread);
      } catch (err) {
        logger.warn(
          { err, telegramId, category, threadId: thread },
          'Could not remove unavailable Telegram topic mapping',
        );
        break;
      }
      if (attempt === 0) thread = await resolveTopicThread(bot, telegramId, category);
    }
    if (thread) {
      logger.warn(
        { telegramId, category, threadId: thread },
        'Telegram topic unavailable, delivering to General',
      );
    }
    return send();
  }

  await job?.updateProgress({ state: 'sending' });
  let sent;
  try {
    sent = await deliver();
  } catch (error) {
    // Topic recreation may already have recorded the block.
    if (error instanceof BlockedRecipient || error instanceof ExpiredAlert) throw error;
    const err = error as {
      error_code?: number;
      response?: { error_code?: number; status?: number };
      message?: string;
      code?: string;
    };
    const status = err.error_code ?? err.response?.error_code ?? err.response?.status;
    const code = error instanceof HttpError ? (error.error as { code?: string })?.code : err.code;
    const beforeConnection = ['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH'].includes(
      code ?? '',
    );
    if (
      !status &&
      !beforeConnection &&
      (error instanceof HttpError ||
        /timeout|timed out|ECONNRESET|aborted/i.test(`${code} ${err.message}`))
    ) {
      throw new UnrecoverableError('Unconfirmed Telegram delivery. Verify before resending.');
    }
    await job?.updateProgress(0);
    const blocked = await checkBotNotificationError(error, telegramId);
    if (blocked) throw new BlockedRecipient(err.message ?? 'Telegram recipient blocked');
    if (status && status >= 400 && status < 500 && status !== 429 && status !== 408) {
      throw new UnrecoverableError(err.message ?? 'Telegram rejected notification');
    }
    throw error;
  }
  const receipt = { message_id: sent.message_id, notificationId: crypto.randomUUID() };
  await job?.updateProgress({ state: 'sent', ...receipt });
  return receipt;
}
