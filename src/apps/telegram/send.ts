import { UnrecoverableError, type Job } from 'bullmq';
import { HttpError } from 'grammy';
import type TelegramBot from '##/apps/telegram/bot';

import { findUserByTelegramId, setUserBlocked } from '##/domain/users/users';
import { sponsorTexts } from '##/platform/config/constants';
import logger from '##/platform/logger';

const userNextSponsorMap = new Map<string, number>();

export function getSponsorPhrase(telegramId: string): string {
  const sponsorIndex = userNextSponsorMap.get(telegramId) || 0;
  userNextSponsorMap.set(telegramId, sponsorIndex + 1);
  return sponsorTexts[sponsorIndex % sponsorTexts.length];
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

async function shouldUseNewNotifications(chatId: string | number): Promise<boolean> {
  const user = await findUserByTelegramId(String(chatId));
  return user?.enable_new_notifications ?? false;
}

export type DeliveryJob = Pick<Job, 'progress' | 'updateProgress'>;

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

  const rich = await shouldUseNewNotifications(chatId);
  await job?.updateProgress({ state: 'sending' });
  let sent;
  try {
    sent = rich
      ? await bot.instance.api.sendRichMessage(
          chatId,
          { html, skip_entity_detection: true },
          options,
        )
      : await bot.instance.api.sendMessage(chatId, toLegacyTelegramHtml(html), {
          ...(options as SendTelegramMessageOptions),
          parse_mode: 'HTML',
        });
  } catch (error) {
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
    const blocked = await checkBotNotificationError(error, String(chatId));
    if (blocked || (status && status >= 400 && status < 500 && status !== 429 && status !== 408)) {
      throw new UnrecoverableError(err.message ?? 'Telegram rejected notification');
    }
    throw error;
  }
  const receipt = { message_id: sent.message_id, notificationId: crypto.randomUUID() };
  await job?.updateProgress({ state: 'sent', ...receipt });
  return receipt;
}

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
  const errorMessage: string = err.description || err.response?.description || err.message || '';

  const isBotBlocked = [
    'Forbidden: bot was blocked by the user',
    'Forbidden: user is deactivated',
    'Forbidden: bot was kicked from the group chat',
    'Forbidden: the group chat was deleted',
    'Bad Request: chat not found',
  ].some((patternMessage) => errorMessage.match(new RegExp(patternMessage, 'i')));

  if (isBotBlocked) {
    logger.info({ telegramId, meta }, 'Telegram user marked as blocked');
    await setUserBlocked(telegramId);
    return true;
  }

  logger.error({ error, telegramId, meta }, 'Error while sending telegram message');
  return false;
}
