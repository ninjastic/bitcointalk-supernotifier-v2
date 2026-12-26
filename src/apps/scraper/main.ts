import 'dotenv/config';
import type { Job } from 'bullmq';
import type {
  ForumScraperJobRecipes,
  ForumScraperQueueInput,
  ForumScraperQueueJobName,
  ForumScraperQueueOutput,
} from '##/platform/queues/forum-scraper';

import { Worker } from 'bullmq';

import { scrapeUserMeritCount } from '##/domain/merits/merits';
import { scrapeRecentMerits } from '##/domain/merits/scraper';
import { capturePost, dispatchCaptures } from '##/domain/posts/captures';
import { scrapeModLog } from '##/domain/modlog/scraper';
import {
  discoverPost,
  scrapePostVersion,
  scrapeRecentPosts,
  scrapeTopicOp,
} from '##/domain/posts/scraper/post-scraper';
import { getRedisConfig } from '##/platform/cache/cache';
import { connectDatabase } from '##/platform/db/client';
import { loginToForum } from '##/platform/forum/login';
import { queueRepeatableFunction } from '##/platform/forum/utils';
import logger from '##/platform/logger';
import { FORUM_SCRAPER_QUEUE_NAME } from '##/platform/queues/forum-scraper';

async function scraper() {
  await connectDatabase();
  await loginToForum();

  const jobRecipes: ForumScraperJobRecipes = {
    archivePost: async (job) =>
      capturePost(job.data.id, job.attemptsMade >= (job.opts.attempts ?? 1)),
    scrapePost: async (job) => discoverPost(job.data.post_id, job.data.topic_id),
    scrapeUserMeritCount: async (job) => scrapeUserMeritCount(job.data.uid),
    scrapeTopic: async (job) => {
      const result = await scrapeTopicOp(job.data.topic_id);
      if (!result.success) throw new Error(result.failedReason ?? 'Failed to fetch topic');
      return result;
    },
    scrapePostForChanges: async (job) =>
      scrapePostVersion(job.data.post_id, job.data.topic_id, job.data.dueAt, job.data.minutes),
  };

  const worker = new Worker<
    ForumScraperQueueInput<ForumScraperQueueJobName>,
    ForumScraperQueueOutput<ForumScraperQueueJobName>,
    ForumScraperQueueJobName
  >(
    FORUM_SCRAPER_QUEUE_NAME,
    async (job: Job) => {
      const jobRecipe = jobRecipes[job.name as ForumScraperQueueJobName];

      if (!jobRecipe) {
        throw new Error(`No job recipe for ${job.name}`);
      }

      return (jobRecipe as (j: Job) => Promise<ForumScraperQueueOutput<ForumScraperQueueJobName>>)(
        job,
      );
    },
    { connection: { ...getRedisConfig(), connectionName: 'ScraperQueue' } },
  );

  worker.on('active', (job: Job) => {
    logger.debug(
      { jobName: job.name, jobId: job.id, data: job.data },
      `[${worker.name}][Worker] Active ${job.name}`,
    );
  });

  worker.on('completed', (job: Job) => {
    if (job.attemptsMade > 1) {
      logger.info(
        { jobName: job.name, jobId: job.id, attemptsMade: job.attemptsMade },
        `[${worker.name}][Worker] Completed after retry`,
      );
    }
    logger.debug(
      { jobName: job.name, jobId: job.id, value: job.returnvalue, data: job.data },
      `[${worker.name}][Worker] Completed ${job.name}`,
    );
  });

  worker.on('failed', (job, error) => {
    logger.warn(
      {
        jobName: job?.name,
        jobId: job?.id,
        postId: job && 'post_id' in job.data ? job.data.post_id : undefined,
        attemptsMade: job?.attemptsMade,
        maxAttempts: job?.opts.attempts || 1,
        error,
      },
      `[${worker.name}][Worker] Job attempt failed`,
    );
  });

  worker.on('error', (error) => {
    logger.error(error, `[${worker.name}][Worker] Error`);
  });

  queueRepeatableFunction(dispatchCaptures, 3000);
  queueRepeatableFunction(scrapeRecentPosts, 1000 * 5);
  queueRepeatableFunction(scrapeRecentMerits, 1000 * 15);
  queueRepeatableFunction(scrapeModLog, 1000 * 60 * 5);
}

void scraper();
