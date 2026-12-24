import 'dotenv/config';
import { deleteFeedback } from './feedback';
import type { Job } from 'bullmq';

import TelegramBot, { setTelegramBot } from '##/apps/telegram/bot';
import { Worker } from 'bullmq';

import type { JobRecipe } from '##/platform/queues/types';

import { sendAdvancedMatchNotification } from '##/apps/telegram/notifications/send-advanced-match-notification';
import { sendApiNotification } from '##/apps/telegram/notifications/send-api-notification';
import { sendAutoTrackTopicNotification } from '##/apps/telegram/notifications/send-auto-track-topic-notification';
import { sendMentionNotification } from '##/apps/telegram/notifications/send-mention-notification';
import { sendMeritNotification } from '##/apps/telegram/notifications/send-merit-notification';
import { sendRemovedTopicNotification } from '##/apps/telegram/notifications/send-removed-topic-notification';
import { sendSigBanNotification } from '##/apps/telegram/notifications/send-sig-ban-notification';
import { sendTrackedBoardNotification } from '##/apps/telegram/notifications/send-tracked-board-notification';
import { sendTrackedPhraseNotification } from '##/apps/telegram/notifications/send-tracked-phrase-notification';
import { sendTrackedTopicNotification } from '##/apps/telegram/notifications/send-tracked-topic-notification';
import { sendTrackedUserNotification } from '##/apps/telegram/notifications/send-tracked-user-notification';
import { getRedisConfig } from '##/platform/cache/cache';
import { closeDatabase, connectDatabase } from '##/platform/db/client';
import logger from '##/platform/logger';
import { telegramBackoff, TELEGRAM_QUEUE_NAME } from '##/platform/queues/telegram';

async function main() {
  await connectDatabase();

  const bot = new TelegramBot();
  setTelegramBot(bot);

  const jobRecipes: JobRecipe = {
    deleteFeedback: async ({ data }) => {
      await deleteFeedback(bot.instance.api, data.chatId, data.messageId);
    },
    sendMentionNotification: async (job) => {
      const { user, post, history, mentionType } = job.data;
      await sendMentionNotification({ bot, job, user, post, history, mentionType });
    },
    sendMeritNotification: async (job) => {
      const { merit, user, scrapedPostTitle = null } = job.data;
      await sendMeritNotification({
        bot,
        job,
        telegramId: user.telegram_id,
        merit,
        scrapedPostTitle,
      });
    },
    sendTopicTrackingNotification: async (job) => {
      const { post, user } = job.data;
      await sendTrackedTopicNotification({ bot, job, telegramId: user.telegram_id, post });
    },
    sendRemovedTopicNotification: async (job) => {
      const { postsDeleted, user, modLog } = job.data;
      await sendRemovedTopicNotification({
        bot,
        job,
        telegramId: user.telegram_id,
        posts: postsDeleted,
        modLog,
      });
    },
    sendPhraseTrackingNotification: async (job) => {
      const { post, user, trackedPhrase } = job.data;
      await sendTrackedPhraseNotification({
        bot,
        job,
        telegramId: user.telegram_id,
        post,
        phrase: trackedPhrase.phrase,
      });
    },
    sendTrackedBoardNotification: async (job) => {
      const { post, user, trackedBoard } = job.data;
      await sendTrackedBoardNotification({
        bot,
        job,
        telegramId: user.telegram_id,
        post,
        trackedBoard,
      });
    },
    sendTrackedUserNotification: async (job) => {
      const { post, user, isTopic } = job.data;
      await sendTrackedUserNotification({
        bot,
        job,
        telegramId: user.telegram_id,
        post,
        isTopic,
      });
    },
    sendAdvancedMatchNotification: async (job) => {
      const { post, user, advancedMatch } = job.data;
      await sendAdvancedMatchNotification({
        bot,
        job,
        telegramId: user.telegram_id,
        post,
        advancedMatch,
      });
    },
    sendApiNotification: async (job) => {
      const { telegram_id, message } = job.data;
      await sendApiNotification({ bot, job, telegramId: telegram_id, message });
    },
    sendAutoTrackTopicRequestNotification: async (job) => {
      const { topic, user } = job.data;
      await sendAutoTrackTopicNotification({
        bot,
        job,
        telegramId: user.telegram_id,
        topic,
      });
    },
    sendSigBanNotification: async (job) => {
      const { user, modLog } = job.data;
      await sendSigBanNotification({
        bot,
        job,
        telegramId: user.telegram_id,
        modLog,
      });
    },
  };

  const worker = new Worker(
    TELEGRAM_QUEUE_NAME,
    async (job: Job) => {
      const jobRecipe = jobRecipes[job.name as keyof JobRecipe];

      if (!jobRecipe) {
        throw new Error(`No job recipe for ${job.name}`);
      }

      await (jobRecipe as (job: Job) => Promise<void>)(job);
    },
    {
      connection: { ...getRedisConfig(), connectionName: 'TelegramQueue' },
      concurrency: 3,
      settings: { backoffStrategy: telegramBackoff },
      limiter: { max: 10, duration: 1000 },
    },
  );

  worker.on('active', async (job: Job) => {
    logger.debug(
      { jobName: job.name, jobId: job.id, data: job.data },
      `[${worker.name}][Worker][${job.id}] Active ${job.name}`,
    );
  });

  worker.on('completed', async (job: Job) => {
    logger.debug(
      { jobName: job.name, jobId: job.id, value: job.returnvalue, data: job.data },
      `[${worker.name}][Worker][${job.id}] Completed ${job.name}`,
    );
  });

  worker.on('failed', async (job, error) => {
    logger.warn(
      { jobName: job?.name, jobId: job?.id, error },
      `[${worker.name}][Worker][${job?.id ?? 'unknown'}] Failed for ${job?.failedReason ?? error.message}`,
    );
  });

  worker.on('error', async (error) => {
    logger.error(error, `[${worker.name}][Worker] Error`);
  });

  process.on('SIGINT', async () => {
    if (process.env.NODE_ENV === 'production' && bot.runner.isRunning()) {
      await bot.runner.stop();
    }
    await worker.close();
    await closeDatabase();
    process.exit(0);
  });
}

void main();
