import type { NextFunction, Request, RequestHandler, Response } from 'express';

import {
  isHeavyPublicRoute,
  isNotificationRoute,
  parseNonNegativeInt,
  parsePositiveInt,
} from './routeTier';

export interface ConcurrencyLimiterOptions {
  maxConcurrent: number;
  maxQueue: number;
  queueTimeoutMs: number;
  retryAfterSec?: number;
  skip?: (req: Request) => boolean;
}

interface QueueEntry {
  req: Request;
  res: Response;
  next: NextFunction;
  timer: NodeJS.Timeout;
  onClientClose: () => void;
}

function sendBusy(res: Response, retryAfterSec: number): void {
  if (res.headersSent || res.writableEnded) {
    return;
  }

  res.set('Retry-After', String(retryAfterSec));
  res.status(503).json({
    result: 'fail',
    error: 'API is busy, please try again later',
    data: null,
  });
}

export function createConcurrencyLimiter(options: ConcurrencyLimiterOptions): RequestHandler {
  const { maxConcurrent, maxQueue, queueTimeoutMs, retryAfterSec = 5, skip } = options;

  let active = 0;
  const queue: QueueEntry[] = [];

  function acquire(res: Response, next: NextFunction): void {
    active += 1;

    let released = false;

    const release = (): void => {
      if (released) {
        return;
      }
      released = true;
      active -= 1;
      res.off('finish', release);
      res.off('close', release);
      drainQueue();
    };

    res.once('finish', release);
    res.once('close', release);

    try {
      next();
    } catch (error) {
      release();
      throw error;
    }
  }

  function drainQueue(): void {
    while (active < maxConcurrent && queue.length > 0) {
      const entry = queue.shift();

      if (!entry) {
        return;
      }

      clearTimeout(entry.timer);
      entry.res.off('close', entry.onClientClose);
      acquire(entry.res, entry.next);
    }
  }

  return (req, res, next) => {
    if (skip?.(req)) {
      next();
      return;
    }

    if (active < maxConcurrent) {
      acquire(res, next);
      return;
    }

    if (queue.length >= maxQueue) {
      sendBusy(res, retryAfterSec);
      return;
    }

    const entry: QueueEntry = {
      req,
      res,
      next,
      timer: setTimeout(() => {
        const index = queue.indexOf(entry);
        if (index !== -1) {
          queue.splice(index, 1);
        }
        res.off('close', entry.onClientClose);
        sendBusy(res, retryAfterSec);
      }, queueTimeoutMs),
      onClientClose: () => {
        clearTimeout(entry.timer);
        const index = queue.indexOf(entry);
        if (index !== -1) {
          queue.splice(index, 1);
        }
      },
    };

    // Listen on `res`, not `req`: `req` emits 'close' as soon as the body has been read.
    res.once('close', entry.onClientClose);
    queue.push(entry);
  };
}

export const heavyConcurrencyLimiter = createConcurrencyLimiter({
  maxConcurrent: parsePositiveInt(process.env.API_HEAVY_MAX_CONCURRENT, 2),
  maxQueue: parseNonNegativeInt(process.env.API_HEAVY_MAX_QUEUE, 6),
  queueTimeoutMs: parsePositiveInt(process.env.API_HEAVY_QUEUE_TIMEOUT_MS, 3000),
  skip: (req) => !isHeavyPublicRoute(req),
});

export const lightConcurrencyLimiter = createConcurrencyLimiter({
  maxConcurrent: parsePositiveInt(process.env.API_LIGHT_MAX_CONCURRENT, 4),
  maxQueue: parseNonNegativeInt(process.env.API_LIGHT_MAX_QUEUE, 10),
  queueTimeoutMs: parsePositiveInt(process.env.API_LIGHT_QUEUE_TIMEOUT_MS, 2000),
  skip: (req) => isNotificationRoute(req) || isHeavyPublicRoute(req),
});
