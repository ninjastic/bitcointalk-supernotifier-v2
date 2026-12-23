import { Queue, QueueEvents } from 'bullmq';

import { getRedisConfig } from '##/platform/cache/cache';

import type { RecipeMetadata, RecipeNames, TelegramJobMetadata } from './types';

export const TELEGRAM_QUEUE_NAME = 'TelegramQueue';

export type TelegramQueue = Queue<
  TelegramJobMetadata[keyof TelegramJobMetadata],
  unknown,
  keyof TelegramJobMetadata
>;

let telegramQueueInstance: TelegramQueue | undefined;
let telegramQueueEventsInstance: QueueEvents | undefined;

export function getTelegramQueue(): TelegramQueue {
  if (!telegramQueueInstance) {
    telegramQueueInstance = new Queue<
      TelegramJobMetadata[keyof TelegramJobMetadata],
      unknown,
      keyof TelegramJobMetadata
    >(TELEGRAM_QUEUE_NAME, {
      connection: { ...getRedisConfig(), connectionName: 'TelegramQueue' },
      defaultJobOptions: {
        attempts: 5,
        backoff: { type: 'telegram' },
        removeOnComplete: { age: 86400, count: 50000 },
        removeOnFail: { age: 604800, count: 10000 },
      },
    });
  }
  return telegramQueueInstance;
}

export function getTelegramQueueEvents(): QueueEvents {
  if (!telegramQueueEventsInstance) {
    telegramQueueEventsInstance = new QueueEvents(TELEGRAM_QUEUE_NAME, {
      connection: { ...getRedisConfig(), connectionName: 'TelegramQueueEvents' },
    });
  }
  return telegramQueueEventsInstance;
}

export async function addTelegramJob<T extends RecipeNames>(recipe: T, data: RecipeMetadata[T]) {
  return getTelegramQueue().add(recipe, data);
}

export function telegramBackoff(attemptsMade: number, _type?: string, error?: Error): number {
  const err = error as
    | {
        parameters?: { retry_after?: number };
        response?: { parameters?: { retry_after?: number } };
      }
    | undefined;
  const retryAfter = err?.parameters?.retry_after ?? err?.response?.parameters?.retry_after ?? 0;
  return Math.max(1000 * 2 ** (attemptsMade - 1), retryAfter * 1000);
}
