import type { Request, Response } from 'express';

import { timingSafeEqual } from 'node:crypto';
import rateLimit from 'express-rate-limit';

import { isHeavyPublicRoute, isNotificationRoute, parsePositiveInt } from './routeTier';

export interface RateLimiterOverrides {
  windowMs?: number;
  perIpMax?: number;
  heavyPerIpMax?: number;
  globalMax?: number;
  notificationMax?: number;
}

const rateLimitHandler = (_req: Request, res: Response): void => {
  res.status(429).json({
    result: 'fail',
    error: 'Too many requests',
    data: null,
  });
};

export function validArchiveToken(req: Request) {
  const secret = process.env.POST_ARCHIVE_TOKEN;
  if (!secret) return false;
  const token = Buffer.from(req.get('authorization') ?? '');
  const expected = Buffer.from('Bearer ' + secret);
  return token.length === expected.length && timingSafeEqual(token, expected);
}
function archiveService(req: Request) {
  return /^\/posts\/\d+\/(?:timeline|captures)\/?$/.test(req.path) && validArchiveToken(req);
}
export const archiveLimiter = rateLimit({
  windowMs: 60_000,
  max: 120,
  headers: true,
  keyGenerator: () => 'bitlist',
  handler: rateLimitHandler,
});

export function createPublicRateLimiters(overrides: RateLimiterOverrides = {}) {
  const windowMs =
    overrides.windowMs ?? parsePositiveInt(process.env.API_RATE_LIMIT_WINDOW_MS, 60 * 1000);

  const publicPerIpRateLimiter = rateLimit({
    windowMs,
    max: overrides.perIpMax ?? parsePositiveInt(process.env.API_PER_IP_RATE_LIMIT_MAX, 20),
    headers: true,
    skip: (req) => isNotificationRoute(req) || archiveService(req),
    handler: rateLimitHandler,
  });

  const heavyPerIpRateLimiter = rateLimit({
    windowMs,
    max:
      overrides.heavyPerIpMax ?? parsePositiveInt(process.env.API_HEAVY_PER_IP_RATE_LIMIT_MAX, 10),
    headers: true,
    skip: (req) => !isHeavyPublicRoute(req) || archiveService(req),
    handler: rateLimitHandler,
  });

  const publicGlobalRateLimiter = rateLimit({
    windowMs,
    max: overrides.globalMax ?? parsePositiveInt(process.env.API_GLOBAL_RATE_LIMIT_MAX, 60),
    headers: true,
    keyGenerator: () => 'global',
    skip: (req) => isNotificationRoute(req) || archiveService(req),
    handler: rateLimitHandler,
  });

  return { publicPerIpRateLimiter, heavyPerIpRateLimiter, publicGlobalRateLimiter };
}

export function createNotificationRateLimiter(overrides: RateLimiterOverrides = {}) {
  return rateLimit({
    windowMs:
      overrides.windowMs ??
      parsePositiveInt(process.env.API_NOTIFICATION_RATE_LIMIT_WINDOW_MS, 60 * 1000),
    max:
      overrides.notificationMax ??
      parsePositiveInt(process.env.API_NOTIFICATION_RATE_LIMIT_MAX, 30),
    headers: true,
    keyGenerator: (req) => {
      const apiKey = (req.body as { api_key?: unknown } | undefined)?.api_key;

      if (typeof apiKey === 'string' && apiKey.trim()) {
        return `key:${apiKey.trim()}`;
      }

      return `ip:${req.ip}`;
    },
    handler: rateLimitHandler,
  });
}

const { publicPerIpRateLimiter, heavyPerIpRateLimiter, publicGlobalRateLimiter } =
  createPublicRateLimiters();
const notificationRateLimiter = createNotificationRateLimiter();

export {
  heavyPerIpRateLimiter,
  notificationRateLimiter,
  publicGlobalRateLimiter,
  publicPerIpRateLimiter,
};

export default publicPerIpRateLimiter;
