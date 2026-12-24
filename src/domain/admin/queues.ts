import type { Job } from 'bullmq';
import { asc, count } from 'drizzle-orm';

import { db } from '##/platform/db/client';
import { telegramOutbox } from '##/platform/db/schema';
import { FORUM_SCRAPER_QUEUE_NAME, getForumScraperQueue } from '##/platform/queues/forum-scraper';
import { getTelegramQueue, TELEGRAM_QUEUE_NAME } from '##/platform/queues/telegram';

import { AdminHttpError } from './errors';

type AdminQueueKey = 'telegram' | 'scraper';
type AdminQueueJobState = 'failed' | 'waiting' | 'active' | 'delayed' | 'completed';

const QUEUE_NAMES: Record<AdminQueueKey, string> = {
  telegram: TELEGRAM_QUEUE_NAME,
  scraper: FORUM_SCRAPER_QUEUE_NAME,
};

export interface SerializedQueueJob {
  id: string;
  name: string;
  state: string;
  attemptsMade: number;
  maxAttempts: number;
  progress: unknown;
  isSending: boolean;
  failedReason: string | null;
  stacktrace: string[];
  timestamp: number;
  processedOn: number | null;
  finishedOn: number | null;
  delay: number;
  dataSummary: {
    post_id: number | null;
    author: string | null;
    username: string | null;
    telegram_id: string | null;
  };
  data: unknown;
}

function getQueueByKey(queueKey: AdminQueueKey) {
  return queueKey === 'telegram' ? getTelegramQueue() : getForumScraperQueue();
}

export async function fetchQueueOverviewAndWorkers(queueKey: AdminQueueKey) {
  const queue = getQueueByKey(queueKey);
  const [counts, isPaused, workers] = await Promise.all([
    queue.getJobCounts('waiting', 'active', 'delayed', 'completed', 'failed'),
    queue.isPaused(),
    queue.getWorkers().catch(() => null),
  ]);
  return {
    overview: {
      name: QUEUE_NAMES[queueKey],
      isPaused,
      counts: {
        waiting: counts.waiting ?? 0,
        active: counts.active ?? 0,
        delayed: counts.delayed ?? 0,
        completed: counts.completed ?? 0,
        failed: counts.failed ?? 0,
      },
    },
    workerCount: workers ? workers.length : null,
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function sanitizeJobData(data: unknown): unknown {
  const obj = asRecord(data);
  if (!obj) return data;
  const copy: Record<string, unknown> = { ...obj };
  const post = asRecord(copy.post);
  if (post && typeof post.content === 'string' && post.content.length > 500) {
    copy.post = { ...post, content: `${post.content.slice(0, 500)}...[truncated]` };
  }
  return copy;
}

function buildDataSummary(data: unknown): SerializedQueueJob['dataSummary'] {
  const obj = asRecord(data);
  if (!obj) {
    return { post_id: null, author: null, username: null, telegram_id: null };
  }
  const post = asRecord(obj.post);
  const merit = asRecord(obj.merit);
  const topic = asRecord(obj.topic);
  const topicPost = asRecord(topic?.post);
  const user = asRecord(obj.user);

  return {
    post_id:
      (typeof post?.post_id === 'number' ? post.post_id : null) ??
      (typeof merit?.post_id === 'number' ? merit.post_id : null) ??
      (typeof topicPost?.post_id === 'number' ? topicPost.post_id : null) ??
      (typeof obj.post_id === 'number' ? obj.post_id : null),
    author:
      (typeof post?.author === 'string' ? post.author : null) ??
      (typeof topicPost?.author === 'string' ? topicPost.author : null) ??
      (typeof merit?.sender === 'string' ? merit.sender : null),
    username: typeof user?.username === 'string' ? user.username : null,
    telegram_id:
      (typeof user?.telegram_id === 'string' ? user.telegram_id : null) ??
      (typeof obj.telegram_id === 'string' ? obj.telegram_id : null),
  };
}

function serializeJob(job: Job, state: string): SerializedQueueJob {
  const progress = job.progress ?? 0;
  return {
    id: String(job.id ?? ''),
    name: job.name,
    state,
    attemptsMade: job.attemptsMade ?? 0,
    maxAttempts: job.opts?.attempts ?? 1,
    progress,
    isSending: isSendingProgress(progress),
    failedReason: job.failedReason ?? null,
    stacktrace: Array.isArray(job.stacktrace) ? job.stacktrace : [],
    timestamp: job.timestamp ?? 0,
    processedOn: job.processedOn ?? null,
    finishedOn: job.finishedOn ?? null,
    delay: job.delay ?? 0,
    dataSummary: buildDataSummary(job.data),
    data: sanitizeJobData(job.data),
  };
}

export function isSendingProgress(progress: unknown): boolean {
  return Boolean(
    progress &&
    typeof progress === 'object' &&
    !Array.isArray(progress) &&
    (progress as { state?: unknown }).state === 'sending',
  );
}

export async function findTelegramQueueJobsForPost(postId: number): Promise<SerializedQueueJob[]> {
  const queue = getTelegramQueue();
  const suffix = `-${postId}`;
  const states = ['waiting', 'active', 'delayed', 'failed'] as const;
  const stateJobLists = await Promise.all(
    states.map(async (state) => {
      const jobs = await queue.getJobs([state], 0, 499, false);
      return jobs
        .filter((job) => {
          if (!job) return false;
          if (job.id && String(job.id).endsWith(suffix)) return true;
          const data = job.data as { post?: { post_id?: number } } | undefined;
          return data?.post?.post_id === postId;
        })
        .map((job) => serializeJob(job, state));
    }),
  );
  return stateJobLists.flat();
}

export async function getQueueJobsSnapshot(
  queueKey: AdminQueueKey,
  state: AdminQueueJobState,
  options: { start?: number; scan?: number; limit?: number; search?: string } = {},
) {
  const queue = getQueueByKey(queueKey);
  const start = Math.max(0, Math.floor(options.start ?? 0));
  const limit = Math.max(1, Math.min(100, Math.floor(options.limit ?? 50)));
  const scan = Math.max(0, Math.floor(options.scan ?? 0));
  const searchLower = (options.search ?? '').trim().toLowerCase();

  const [counts, isPaused, rawJobs] = await Promise.all([
    queue.getJobCounts('waiting', 'active', 'delayed', 'completed', 'failed'),
    queue.isPaused(),
    queue.getJobs(
      [state],
      searchLower ? scan : start,
      searchLower ? scan + 499 : start + limit - 1,
      false,
    ),
  ]);

  let jobs = rawJobs.filter(Boolean).map((job) => serializeJob(job, state));

  let matchedCount = counts[state] ?? 0;
  if (searchLower) {
    jobs = jobs.filter((job) => {
      if (job.id.toLowerCase().includes(searchLower)) return true;
      if (job.name.toLowerCase().includes(searchLower)) return true;
      if (job.failedReason?.toLowerCase().includes(searchLower)) return true;
      if (
        job.dataSummary.post_id !== null &&
        String(job.dataSummary.post_id).includes(searchLower)
      ) {
        return true;
      }
      if (job.dataSummary.username?.toLowerCase().includes(searchLower)) return true;
      if (job.dataSummary.telegram_id?.toLowerCase().includes(searchLower)) return true;
      if (job.dataSummary.author?.toLowerCase().includes(searchLower)) return true;
      return false;
    });
    matchedCount = jobs.length;
    jobs = jobs.slice(start, start + limit);
  }

  return {
    queue: queueKey,
    queueName: QUEUE_NAMES[queueKey],
    counts: {
      waiting: counts.waiting ?? 0,
      active: counts.active ?? 0,
      delayed: counts.delayed ?? 0,
      completed: counts.completed ?? 0,
      failed: counts.failed ?? 0,
    },
    isPaused,
    state,
    start,
    limit,
    jobs,
    matchedCount,
    searchLimited: Boolean(searchLower && (counts[state] ?? 0) > scan + 500),
  };
}

export async function countOutboxRows() {
  const [row] = await db.select({ total: count() }).from(telegramOutbox);
  return row.total;
}

export async function getOutboxRows(limit = 100, offset = 0) {
  const safeLimit = Math.max(1, Math.min(500, Math.floor(limit)));
  const rows = await db
    .select({
      job_id: telegramOutbox.job_id,
      recipe: telegramOutbox.recipe,
      created_at: telegramOutbox.created_at,
    })
    .from(telegramOutbox)
    .orderBy(asc(telegramOutbox.created_at), asc(telegramOutbox.job_id))
    .offset(Math.max(0, offset))
    .limit(safeLimit);

  return rows.map((row) => ({
    job_id: row.job_id,
    recipe: row.recipe,
    created_at: row.created_at.toISOString(),
    ageMs: Math.max(0, Date.now() - row.created_at.getTime()),
  }));
}

export async function retryQueueJob(
  queueKey: AdminQueueKey,
  jobId: string,
  options: { forceResetSending?: boolean } = {},
): Promise<{ ok: true; jobId: string; queue: AdminQueueKey }> {
  const queue = getQueueByKey(queueKey);
  const job = await queue.getJob(jobId);
  if (!job) {
    throw new AdminHttpError(404, `Job ${jobId} not found in ${queueKey} queue`);
  }

  const state = await job.getState();
  if (state !== 'failed') {
    throw new AdminHttpError(
      409,
      `Job ${jobId} is in state "${state}" and cannot be retried (only failed jobs)`,
    );
  }

  if (isSendingProgress(job.progress) && !options.forceResetSending) {
    throw new AdminHttpError(
      409,
      'Job has unconfirmed delivery progress ("sending"). Verify Telegram delivery before forcing a resend.',
      { requiresForce: true },
    );
  }

  if (isSendingProgress(job.progress) && options.forceResetSending) {
    await job.updateProgress(0);
  }

  await job.retry('failed');
  return { ok: true, jobId, queue: queueKey };
}

export async function retryAllFailedJobs(
  queueKey: AdminQueueKey,
  limit = 100,
): Promise<{
  retried: number;
  skippedSending: number;
  errors: Array<{ jobId: string; error: string }>;
}> {
  const safeLimit = Math.max(1, Math.min(500, Math.floor(limit)));
  const queue = getQueueByKey(queueKey);
  const failedJobs = await queue.getJobs(['failed'], 0, safeLimit - 1, false);

  let retried = 0;
  let skippedSending = 0;
  const errors: Array<{ jobId: string; error: string }> = [];

  for (const job of failedJobs) {
    const id = String(job?.id ?? '');
    if (!job || !id) continue;
    if (isSendingProgress(job.progress)) {
      skippedSending += 1;
      continue;
    }
    try {
      await job.retry('failed');
      retried += 1;
    } catch (error) {
      errors.push({
        jobId: id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return { retried, skippedSending, errors };
}

export async function removeQueueJob(
  queueKey: AdminQueueKey,
  jobId: string,
): Promise<{ ok: true; jobId: string; queue: AdminQueueKey }> {
  const queue = getQueueByKey(queueKey);
  const job = await queue.getJob(jobId);
  if (!job) {
    throw new AdminHttpError(404, `Job ${jobId} not found in ${queueKey} queue`);
  }

  const state = await job.getState();
  if (state === 'active') {
    throw new AdminHttpError(409, `Job ${jobId} is currently active and cannot be removed`);
  }

  await job.remove();
  return { ok: true, jobId, queue: queueKey };
}

export async function getSingleQueueJob(
  queueKey: AdminQueueKey,
  jobId: string,
): Promise<SerializedQueueJob | null> {
  const queue = getQueueByKey(queueKey);
  const job = await queue.getJob(jobId);
  if (!job) return null;
  const state = await job.getState();
  return {
    ...serializeJob(job, state),
    data: job.data,
  };
}

export async function setQueuePaused(
  queueKey: AdminQueueKey,
  paused: boolean,
): Promise<{ ok: true; queue: AdminQueueKey; isPaused: boolean }> {
  const queue = getQueueByKey(queueKey);
  if (paused) {
    await queue.pause();
  } else {
    await queue.resume();
  }
  return { ok: true, queue: queueKey, isPaused: await queue.isPaused() };
}

export async function cleanQueueJobs(
  queueKey: AdminQueueKey,
  status: 'completed' | 'failed',
  graceMs = 3_600_000,
  limit = 1000,
): Promise<{
  ok: true;
  queue: AdminQueueKey;
  status: 'completed' | 'failed';
  removedCount: number;
}> {
  const safeGrace = Math.max(0, Math.floor(graceMs));
  const safeLimit = Math.max(1, Math.min(5000, Math.floor(limit)));
  const queue = getQueueByKey(queueKey);
  const removed = await queue.clean(safeGrace, safeLimit, status);
  return { ok: true, queue: queueKey, status, removedCount: removed.length };
}
