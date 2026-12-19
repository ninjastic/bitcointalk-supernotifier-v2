import type { Job, JobsOptions } from 'bullmq';

import { Queue, QueueEvents } from 'bullmq';

import { getRedisConfig } from '##/platform/cache/cache';

import type {
  ForumScraperQueueInput,
  ForumScraperQueueJobName,
  ForumScraperQueueOutput,
} from './types';

export type {
  ForumScraperJobRecipes,
  ForumScraperQueueInput,
  ForumScraperQueueJobName,
  ForumScraperQueueOutput,
  ForumScraperQueueRecipes,
} from './types';

export type ForumScraperQueue = Queue<
  ForumScraperQueueInput<ForumScraperQueueJobName>,
  ForumScraperQueueOutput<ForumScraperQueueJobName>,
  ForumScraperQueueJobName
>;

type ForumScraperJob<T extends ForumScraperQueueJobName> = Job<
  ForumScraperQueueInput<T>,
  ForumScraperQueueOutput<T>,
  T
>;

export const FORUM_SCRAPER_QUEUE_NAME = 'ForumScraperQueue';

let forumScraperQueueInstance: ForumScraperQueue | undefined;
let forumScraperQueueEventsInstance: QueueEvents | undefined;

export function getForumScraperQueue(): ForumScraperQueue {
  if (!forumScraperQueueInstance) {
    forumScraperQueueInstance = new Queue(FORUM_SCRAPER_QUEUE_NAME, {
      connection: {
        ...getRedisConfig(),
        connectionName: 'ForumScraperQueue:Producer',
      },
      defaultJobOptions: {
        removeOnComplete: true,
        removeOnFail: { count: 1000, age: 24 * 3600 },
        attempts: 3,
        backoff: {
          type: 'exponential',
          delay: 1000,
        },
      },
    });
  }
  return forumScraperQueueInstance;
}

export function getForumScraperQueueEvents(): QueueEvents {
  if (!forumScraperQueueEventsInstance) {
    forumScraperQueueEventsInstance = new QueueEvents(FORUM_SCRAPER_QUEUE_NAME, {
      connection: {
        ...getRedisConfig(),
        connectionName: 'ForumScraperQueue:Events',
      },
    });
  }
  return forumScraperQueueEventsInstance;
}

export async function addForumScraperJob<T extends ForumScraperQueueJobName>(
  jobName: T,
  data: ForumScraperQueueInput<T>,
  waitUntilFinished: true,
  opts?: JobsOptions,
): Promise<ForumScraperQueueOutput<T>>;

export async function addForumScraperJob<T extends ForumScraperQueueJobName>(
  jobName: T,
  data: ForumScraperQueueInput<T>,
  waitUntilFinished?: false,
  opts?: JobsOptions,
): Promise<ForumScraperJob<T>>;

export async function addForumScraperJob<T extends ForumScraperQueueJobName>(
  jobName: T,
  data: ForumScraperQueueInput<T>,
  waitUntilFinished?: boolean,
  opts: JobsOptions = {},
): Promise<ForumScraperQueueOutput<T> | ForumScraperJob<T>> {
  const queue = getForumScraperQueue();
  const jobOptions: JobsOptions = { ...queue.defaultJobOptions, ...opts };
  if (waitUntilFinished) {
    const events = getForumScraperQueueEvents();
    await events.waitUntilReady();
    // Retain the result for the initial isFinished lookup even if the worker wins the race.
    const job = await queue.add(jobName, data, {
      ...jobOptions,
      removeOnComplete: { age: 300, count: 1000 },
    });
    const result = await job.waitUntilFinished(events, 120_000);
    return result as ForumScraperQueueOutput<T>;
  }

  return (await queue.add(jobName, data, jobOptions)) as ForumScraperJob<T>;
}
