import { afterAll, afterEach, describe, expect, jest, test } from 'bun:test';
import type { NextFunction, Request, Response } from 'express';

import bodyParser from 'body-parser';
import express from 'express';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

import { createConcurrencyLimiter } from './concurrencyLimiter';
import { createNotificationRateLimiter, createPublicRateLimiters } from './rateLimiter';
import {
  isHeavyPublicRoute,
  isNotificationRoute,
  parseNonNegativeInt,
  parsePositiveInt,
  parseTrustProxy,
} from './routeTier';

describe('env parsers', () => {
  test('parseTrustProxy', () => {
    expect(parseTrustProxy(undefined)).toBe(1);
    expect(parseTrustProxy('')).toBe(1);
    expect(parseTrustProxy('false')).toBe(false);
    expect(parseTrustProxy('0')).toBe(false);
    expect(parseTrustProxy('TRUE')).toBe(true);
    expect(parseTrustProxy('2')).toBe(2);
    expect(parseTrustProxy('loopback')).toBe('loopback');
  });

  test('parsePositiveInt / parseNonNegativeInt', () => {
    expect(parsePositiveInt(undefined, 5)).toBe(5);
    expect(parsePositiveInt('abc', 5)).toBe(5);
    expect(parsePositiveInt('0', 5)).toBe(5);
    expect(parsePositiveInt('7.9', 5)).toBe(7);
    expect(parseNonNegativeInt('0', 5)).toBe(0);
    expect(parseNonNegativeInt('-1', 5)).toBe(5);
    expect(parseNonNegativeInt('', 5)).toBe(5);
  });
});

describe('route tiers', () => {
  const req = (path: string) => ({ path }) as Pick<Request, 'path'>;

  test('notification routes', () => {
    expect(isNotificationRoute(req('/notification'))).toBe(true);
    expect(isNotificationRoute(req('/notification/'))).toBe(true);
    expect(isNotificationRoute(req('/notifications'))).toBe(false);
    expect(isHeavyPublicRoute(req('/notification'))).toBe(false);
  });

  test.each([
    '/posts',
    '/posts/',
    '/posts/history',
    '/posts/1,2,3',
    '/posts/123/history/extra',
    '/addresses/unique/top',
    '/merits/users',
    '/bpip/users',
    '/meta',
    '/boards/top',
    '/boards/total',
    '/users/satoshi/boards',
    '/users/id/123/posts',
    '/users/id/123/topics/unique',
  ])('%s is heavy', (path) => {
    expect(isHeavyPublicRoute(req(path))).toBe(true);
  });

  test.each([
    '/',
    '/boards',
    '/alerts',
    '/users/satoshi',
    '/users/id/123',
    '/posts/123/history',
    '/posts/123/history/',
    '/unknown',
  ])('%s is light', (path) => {
    expect(isHeavyPublicRoute(req(path))).toBe(false);
  });
});

describe('createConcurrencyLimiter', () => {
  interface MockRes extends EventEmitter {
    headersSent: boolean;
    writableEnded: boolean;
    set: ReturnType<typeof jest.fn>;
    status: ReturnType<typeof jest.fn>;
    json: ReturnType<typeof jest.fn>;
  }

  function makeRes(): MockRes {
    const res = new EventEmitter() as MockRes;
    res.headersSent = false;
    res.writableEnded = false;
    res.set = jest.fn().mockReturnValue(res);
    res.status = jest.fn().mockReturnValue(res);
    res.json = jest.fn().mockReturnValue(res);
    return res;
  }

  const run = (
    limiter: ReturnType<typeof createConcurrencyLimiter>,
    res: MockRes,
    next: NextFunction = jest.fn(),
  ) => {
    limiter({ path: '/posts' } as Request, res as unknown as Response, next);
    return next as ReturnType<typeof jest.fn>;
  };

  afterEach(() => {
    jest.useRealTimers();
  });

  test('runs up to maxConcurrent, queues FIFO and rejects when the queue is full', () => {
    const limiter = createConcurrencyLimiter({
      maxConcurrent: 1,
      maxQueue: 1,
      queueTimeoutMs: 1000,
    });
    const [r1, r2, r3] = [makeRes(), makeRes(), makeRes()];

    const n1 = run(limiter, r1);
    const n2 = run(limiter, r2);
    const n3 = run(limiter, r3);

    expect(n1).toHaveBeenCalledTimes(1);
    expect(n2).not.toHaveBeenCalled();
    expect(n3).not.toHaveBeenCalled();
    expect(r3.status).toHaveBeenCalledWith(503);
    expect(r3.set).toHaveBeenCalledWith('Retry-After', '5');

    r1.emit('finish');

    expect(n2).toHaveBeenCalledTimes(1);
    expect(r2.status).not.toHaveBeenCalled();
  });

  test('rejects with 503 when the queue timeout elapses', () => {
    jest.useFakeTimers();
    const limiter = createConcurrencyLimiter({
      maxConcurrent: 1,
      maxQueue: 5,
      queueTimeoutMs: 1000,
    });
    const [r1, r2] = [makeRes(), makeRes()];

    run(limiter, r1);
    const n2 = run(limiter, r2);

    jest.advanceTimersByTime(1001);

    expect(n2).not.toHaveBeenCalled();
    expect(r2.status).toHaveBeenCalledWith(503);

    r1.emit('finish');
    expect(n2).not.toHaveBeenCalled();
  });

  test('drops queued requests whose client disconnects without leaking a slot', () => {
    const limiter = createConcurrencyLimiter({
      maxConcurrent: 1,
      maxQueue: 5,
      queueTimeoutMs: 1000,
    });
    const [r1, r2, r3] = [makeRes(), makeRes(), makeRes()];

    run(limiter, r1);
    const n2 = run(limiter, r2);
    const n3 = run(limiter, r3);

    r2.emit('close');
    r1.emit('finish');

    expect(n2).not.toHaveBeenCalled();
    expect(n3).toHaveBeenCalledTimes(1);
  });

  test('releases a slot only once even if finish and close both fire', () => {
    const limiter = createConcurrencyLimiter({
      maxConcurrent: 2,
      maxQueue: 0,
      queueTimeoutMs: 1000,
    });
    const [r1, r2, r3, r4] = [makeRes(), makeRes(), makeRes(), makeRes()];

    run(limiter, r1);
    run(limiter, r2);

    r1.emit('finish');
    r1.emit('close');

    const n3 = run(limiter, r3);
    const n4 = run(limiter, r4);

    expect(n3).toHaveBeenCalledTimes(1);
    expect(n4).not.toHaveBeenCalled();
    expect(r4.status).toHaveBeenCalledWith(503);
  });

  test('releases the slot if next() throws synchronously', () => {
    const limiter = createConcurrencyLimiter({
      maxConcurrent: 1,
      maxQueue: 0,
      queueTimeoutMs: 1000,
    });

    const throwing = jest.fn(() => {
      throw new Error('boom');
    });

    expect(() => run(limiter, makeRes(), throwing)).toThrow('boom');

    const n2 = run(limiter, makeRes());
    expect(n2).toHaveBeenCalledTimes(1);
  });

  test('honors skip', () => {
    const limiter = createConcurrencyLimiter({
      maxConcurrent: 1,
      maxQueue: 0,
      queueTimeoutMs: 1000,
      skip: () => true,
    });

    const nexts = [run(limiter, makeRes()), run(limiter, makeRes()), run(limiter, makeRes())];

    nexts.forEach((n) => expect(n).toHaveBeenCalledTimes(1));
  });
});

describe('rate limiters over HTTP', () => {
  const servers: http.Server[] = [];

  afterAll(async () => {
    await Promise.all(
      servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
    );
  });

  async function startApp(overrides: Parameters<typeof createPublicRateLimiters>[0]) {
    const { publicPerIpRateLimiter, heavyPerIpRateLimiter, publicGlobalRateLimiter } =
      createPublicRateLimiters({ windowMs: 60_000, ...overrides });
    const notificationRateLimiter = createNotificationRateLimiter({
      windowMs: 60_000,
      ...overrides,
    });

    const app = express();
    app.set('trust proxy', 1);
    app.use(bodyParser.json());
    app.use(publicPerIpRateLimiter);
    app.use(heavyPerIpRateLimiter);
    app.use(publicGlobalRateLimiter);
    app.post('/notification', notificationRateLimiter, (_req, res) => res.json({ ok: true }));
    app.all('*', (_req, res) => res.json({ ok: true }));

    const server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    servers.push(server);

    const { port } = server.address() as AddressInfo;

    return (
      method: string,
      path: string,
      ip: string,
      body?: unknown,
    ): Promise<{ status: number; retryAfter?: string }> =>
      new Promise((resolve, reject) => {
        const payload = body === undefined ? undefined : JSON.stringify(body);
        const req = http.request(
          {
            host: '127.0.0.1',
            port,
            method,
            path,
            agent: false,
            headers: {
              'X-Forwarded-For': ip,
              Connection: 'close',
              ...(payload
                ? {
                    'Content-Type': 'application/json',
                    'Content-Length': Buffer.byteLength(payload),
                  }
                : {}),
            },
          },
          (res) => {
            res.resume();
            res.on('end', () =>
              resolve({
                status: res.statusCode ?? 0,
                retryAfter: res.headers['retry-after'] as string | undefined,
              }),
            );
          },
        );
        req.on('error', reject);
        if (payload) req.write(payload);
        req.end();
      });
  }

  test('per-IP limit returns 429 + Retry-After without exhausting the global bucket', async () => {
    const request = await startApp({ perIpMax: 3, heavyPerIpMax: 100, globalMax: 5 });

    for (let i = 0; i < 3; i += 1) {
      expect((await request('GET', '/boards', '10.0.0.1')).status).toBe(200);
    }

    const blocked = await request('GET', '/boards', '10.0.0.1');
    expect(blocked.status).toBe(429);
    expect(blocked.retryAfter).toBeDefined();

    // 3 global hits so far (the 429 never reached the global limiter): another IP still passes.
    expect((await request('GET', '/boards', '10.0.0.2')).status).toBe(200);
    expect((await request('GET', '/boards', '10.0.0.2')).status).toBe(200);
  });

  test('heavy routes hit the stricter limit while light routes keep working', async () => {
    const request = await startApp({ perIpMax: 5, heavyPerIpMax: 2, globalMax: 100 });

    expect((await request('GET', '/posts', '10.0.1.1')).status).toBe(200);
    expect((await request('GET', '/posts', '10.0.1.1')).status).toBe(200);
    expect((await request('GET', '/posts', '10.0.1.1')).status).toBe(429);
    expect((await request('GET', '/boards', '10.0.1.1')).status).toBe(200);
  });

  test('global limit applies across distinct IPs', async () => {
    const request = await startApp({ perIpMax: 100, heavyPerIpMax: 100, globalMax: 3 });

    expect((await request('GET', '/boards', '10.0.2.1')).status).toBe(200);
    expect((await request('GET', '/boards', '10.0.2.2')).status).toBe(200);
    expect((await request('GET', '/boards', '10.0.2.3')).status).toBe(200);
    expect((await request('GET', '/boards', '10.0.2.4')).status).toBe(429);
  });

  test('notification route bypasses public limiters and is limited per api_key', async () => {
    const request = await startApp({
      perIpMax: 1,
      heavyPerIpMax: 1,
      globalMax: 1,
      notificationMax: 2,
    });

    const ip = '10.0.3.1';

    expect((await request('POST', '/notification', ip, { api_key: 'k1' })).status).toBe(200);
    expect((await request('POST', '/notification', ip, { api_key: 'k1' })).status).toBe(200);
    expect((await request('POST', '/notification', ip, { api_key: 'k1' })).status).toBe(429);
    expect((await request('POST', '/notification', ip, { api_key: 'k2' })).status).toBe(200);
  });
});
