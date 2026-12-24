import { afterAll, describe, expect, jest, test } from 'bun:test';

import { parseLogLine, type createLogTailer } from '##/domain/admin/logs';
import { AdminHttpError } from '##/domain/admin/errors';
import type { AdminOverview } from '##/domain/admin/overview';

import { startAdminServer } from './app';
import {
  ADMIN_SESSION_COOKIE,
  type AdminSecurityConfig,
  validateAdminSecurityConfig,
} from './auth';

const MOCK_OVERVIEW: AdminOverview = {
  generatedAt: '2026-12-24T12:00:00.000Z',
  outbox: { pendingCount: 2, oldestCreatedAt: '2026-12-24T11:59:55.000Z', oldestAgeMs: 5000 },
  queues: {
    telegram: {
      name: 'TelegramQueue',
      isPaused: false,
      counts: { waiting: 1, active: 0, delayed: 0, completed: 10, failed: 1 },
    },
    scraper: {
      name: 'ForumScraperQueue',
      isPaused: false,
      counts: { waiting: 0, active: 1, delayed: 0, completed: 20, failed: 0 },
    },
  },
  workers: { telegramWorkers: 1, scraperWorkers: 1 },
  unchecked: {
    recentPosts: { count: 0, oldestDate: null },
    expiredUncheckedPosts24h: 0,
    pendingTopics: 0,
    postVersions: 0,
    merits: 0,
    removeTopicModlogs: 0,
  },
  freshness: { latestPost: null, latestNotification: null },
  activity: {
    notificationsLast1h: { total: 5, byType: { post_mention: 5 } },
    notificationsLast24h: { total: 25, byType: { post_mention: 25 } },
  },
  hourlySeries: [{ hour: '2026-12-24T12:00:00.000Z', total: 5 }],
  deliveryLatency1h: {
    sampleCount: 5,
    p50EndToEndMs: 12000,
    p95EndToEndMs: 25000,
    p50ProcessingMs: 2000,
    p95ProcessingMs: 5000,
  },
  users: { total: 10, active: 9, blocked: 1, groups: 1 },
};

describe('admin security config', () => {
  test('refuses non-loopback bind without password unless explicitly opted out', () => {
    expect(() =>
      validateAdminSecurityConfig({
        host: '0.0.0.0',
        port: 3334,
        username: 'admin',
        password: '',
        allowUnauthenticated: false,
      }),
    ).toThrow(/ADMIN_PASSWORD/);

    expect(() =>
      validateAdminSecurityConfig({
        host: '127.0.0.1',
        port: 3334,
        username: 'admin',
        password: '',
        allowUnauthenticated: false,
      }),
    ).not.toThrow();

    expect(() =>
      validateAdminSecurityConfig({
        host: '0.0.0.0',
        port: 3334,
        username: 'admin',
        password: 'strong-password',
        allowUnauthenticated: false,
      }),
    ).not.toThrow();
  });
});

describe('admin Bun.serve app', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterAll(async () => {
    while (cleanups.length) {
      await cleanups.pop()!();
    }
  });

  function startTestApp(
    config: AdminSecurityConfig,
    overrides?: {
      createLogTailer?: typeof createLogTailer;
    },
  ) {
    const retryJobMock = jest.fn(
      async (_queue: string, _id: string, opts?: { forceResetSending?: boolean }) => {
        if (!opts?.forceResetSending) {
          throw new AdminHttpError(409, 'Unconfirmed delivery', { requiresForce: true });
        }
        return { ok: true as const, jobId: _id, queue: 'telegram' as const };
      },
    );

    const admin = startAdminServer({
      config,
      development: false,
      queueEventsEnabled: false,
      pollIntervalMs: 60_000,
      heartbeatMs: 60_000,
      deps: {
        getOverview: async () => MOCK_OVERVIEW,
        countOutboxRows: async () => 153,
        getOutbox: async (limit, offset) =>
          [
            {
              job_id: `job-${offset}`,
              recipe: 'test',
              created_at: MOCK_OVERVIEW.generatedAt,
              ageMs: 0,
            },
          ].slice(0, limit),
        getNotificationPreview: async (id) => ({ text: `Post ${id}`, merit: null }),
        listNotifications: async () => ({ items: [], hasMore: false, limit: 50, offset: 0 }),
        simulatePost: async (postId) => ({
          postFound: true,
          postId,
          isTopicOp: false,
          durationMs: 4,
          summary: {
            expected: 1,
            delivered: 1,
            inFlight: 0,
            failed: 0,
            missed: 0,
            extraDelivered: 0,
          },
          recipients: [],
        }),
        explainPost: async ({ postId, userQuery }) => ({
          verdict: {
            status: 'not_matched',
            summary: `Explained ${postId} for ${userQuery}`,
            likelyCauses: [],
          },
          logs: [],
        }),
        explainMerit: async ({ postId, meritId, userQuery }) => ({
          verdict: {
            status: 'delivered',
            summary: `Merit ${meritId ?? postId} for ${userQuery}`,
            likelyCauses: [],
          },
          logs: [],
        }),
        getCacheStatus: async () => ({
          checkedAt: '2026-12-24T12:00:00.000Z',
          entries: [{ key: 'apiMeta', redisKey: 'apiMeta', exists: true, ttlSeconds: 30 }],
          redis: { usedMemoryHuman: '1M', connectedClients: 2 },
        }),
        invalidateCache: async (key) => ({ ok: true as const, key, redisKey: `mock:${key}` }),
        getSingleJob: async (_queue, jobId) =>
          jobId === 'missing'
            ? null
            : {
                id: jobId,
                name: 'sendMentionNotification',
                state: 'failed',
                attemptsMade: 1,
                maxAttempts: 5,
                progress: 0,
                isSending: false,
                failedReason: 'err',
                stacktrace: [],
                timestamp: 1,
                processedOn: null,
                finishedOn: null,
                delay: 0,
                dataSummary: {
                  post_id: 1,
                  author: 'a',
                  username: 'u',
                  telegram_id: '1',
                },
                data: {},
              },
        setQueuePaused: async (queue, paused) => ({ ok: true as const, queue, isPaused: paused }),
        cleanQueue: async (queue, status) => ({
          ok: true as const,
          queue,
          status,
          removedCount: 3,
        }),
        retryJob: retryJobMock,
        createLogTailer: overrides?.createLogTailer ?? (() => ({ close: () => undefined })),
      },
    });

    cleanups.push(async () => {
      await admin.close();
    });

    return { baseUrl: admin.url, realtimeHub: admin.realtimeHub, retryJobMock };
  }

  test('enforces Basic Auth, X-Admin-Token, and HttpOnly session cookie auth', async () => {
    const { baseUrl } = startTestApp({
      host: '127.0.0.1',
      port: 0,
      username: 'ops',
      password: 'secret-value',
      allowUnauthenticated: false,
    });

    const unauth = await fetch(`${baseUrl}/api/overview`);
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get('www-authenticate')).toContain('Basic');

    const badBasic = await fetch(`${baseUrl}/api/overview`, {
      headers: { Authorization: `Basic ${Buffer.from('ops:wrong').toString('base64')}` },
    });
    expect(badBasic.status).toBe(401);

    const goodBasic = await fetch(`${baseUrl}/api/overview`, {
      headers: { Authorization: `Basic ${Buffer.from('ops:secret-value').toString('base64')}` },
    });
    expect(goodBasic.status).toBe(200);
    expect(await goodBasic.json()).toEqual(MOCK_OVERVIEW);

    const goodToken = await fetch(`${baseUrl}/api/overview`, {
      headers: { 'X-Admin-Token': 'secret-value' },
    });
    expect(goodToken.status).toBe(200);

    const badLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'ops', password: 'wrong' }),
    });
    expect(badLogin.status).toBe(401);

    const goodLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'ops', password: 'secret-value' }),
    });
    expect(goodLogin.status).toBe(200);
    const setCookie = goodLogin.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain(`${ADMIN_SESSION_COOKIE}=`);
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Strict');

    const cookiePair = setCookie.split(';')[0];
    const cookieRes = await fetch(`${baseUrl}/api/overview`, {
      headers: { Cookie: cookiePair },
    });
    expect(cookieRes.status).toBe(200);
  });

  test('serves Bun fullstack HTML shell and validates API params', async () => {
    const { baseUrl } = startTestApp({
      host: '127.0.0.1',
      port: 0,
      username: 'admin',
      password: '',
      allowUnauthenticated: false,
    });

    const htmlRes = await fetch(`${baseUrl}/`);
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get('content-type')).toContain('text/html');
    const htmlBody = await htmlRes.text();
    expect(htmlBody).toContain('<script');
    expect(htmlBody).toContain('<link');

    expect((await fetch(`${baseUrl}/api/posts/not-a-number`)).status).toBe(400);
    expect((await fetch(`${baseUrl}/api/explain?postId=123`)).status).toBe(400);
    expect((await fetch(`${baseUrl}/api/queues/invalid/jobs`)).status).toBe(400);
    expect((await fetch(`${baseUrl}/api/notifications?type=nope`)).status).toBe(400);
    expect((await fetch(`${baseUrl}/api/does-not-exist`)).status).toBe(404);

    const explainRes = await fetch(`${baseUrl}/api/explain?postId=123&user=Bob`);
    expect(explainRes.status).toBe(200);
    expect(await explainRes.json()).toMatchObject({
      verdict: { status: 'not_matched', summary: 'Explained 123 for Bob' },
    });
  });

  test('validates multi-type notification filters and pages the outbox independently of its total', async () => {
    const { baseUrl } = startTestApp({
      host: '127.0.0.1',
      port: 0,
      username: 'admin',
      password: '',
      allowUnauthenticated: false,
    });
    expect(
      (await fetch(`${baseUrl}/api/notifications?types=merit,tracked_topic&telegramId=-10`)).status,
    ).toBe(200);
    expect((await fetch(`${baseUrl}/api/notifications?types=merit,unknown`)).status).toBe(400);
    expect((await fetch(`${baseUrl}/api/notifications?telegramId=someone`)).status).toBe(400);
    expect(
      await (await fetch(`${baseUrl}/api/queues/outbox?offset=100&limit=50`)).json(),
    ).toMatchObject({ total: 153, items: [{ job_id: 'job-100' }] });
    expect(await (await fetch(`${baseUrl}/api/posts/42/preview`)).json()).toEqual({
      text: 'Post 42',
      merit: null,
    });
    expect((await fetch(`${baseUrl}/api/posts/42/preview?meritId=bad`)).status).toBe(400);
  });

  test('only broadcasts error-level log signals and keeps log contents out of the shared feed', async () => {
    let emit: Parameters<typeof createLogTailer>[0]['onEntry'];
    const close = jest.fn();
    const { baseUrl } = startTestApp(
      { host: '127.0.0.1', port: 0, username: 'admin', password: '', allowUnauthenticated: false },
      {
        createLogTailer: ({ onEntry }) => {
          emit = onEntry;
          return { close };
        },
      },
    );
    const res = await fetch(`${baseUrl}/api/stream/live`, { signal: AbortSignal.timeout(2500) });
    const reader = res.body!.getReader();
    try {
      emit(parseLogLine('checker', JSON.stringify({ level: 40, msg: 'warn', time: 1000 })));
      emit(
        parseLogLine('checker', JSON.stringify({ level: 50, msg: 'private message', time: 2000 })),
      );
      emit(parseLogLine('checker', JSON.stringify({ level: 60, msg: 'fatal', time: 3000 })));
      const decoder = new TextDecoder();
      let buffer = '';
      while (!buffer.includes('1970-01-01T00:00:03.000Z')) {
        const chunk = await reader.read();
        if (chunk.done) break;
        buffer += decoder.decode(chunk.value, { stream: true });
      }
      expect(buffer.match(/event: log_error/g)).toHaveLength(2);
      expect(buffer).not.toContain('private message');
    } finally {
      await reader.cancel();
    }
    await Bun.sleep(80);
    expect(close).toHaveBeenCalledTimes(1);
  });

  test('requires forceResetSending when retrying a job with unconfirmed sending state', async () => {
    const { baseUrl } = startTestApp({
      host: '127.0.0.1',
      port: 0,
      username: 'admin',
      password: '',
      allowUnauthenticated: false,
    });

    const blocked = await fetch(`${baseUrl}/api/queues/telegram/jobs/post-1-2/retry`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(blocked.status).toBe(409);
    expect(await blocked.json()).toMatchObject({ error: true, requiresForce: true });

    const forced = await fetch(`${baseUrl}/api/queues/telegram/jobs/post-1-2/retry`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ forceResetSending: true }),
    });
    expect(forced.status).toBe(200);
    expect(await forced.json()).toEqual({ ok: true, jobId: 'post-1-2', queue: 'telegram' });
  });

  test('streams initial overview over SSE and cleans up on abort', async () => {
    const { baseUrl, realtimeHub } = startTestApp({
      host: '127.0.0.1',
      port: 0,
      username: 'admin',
      password: '',
      allowUnauthenticated: false,
    });

    const controller = new AbortController();
    const res = await fetch(`${baseUrl}/api/stream/live`, { signal: controller.signal });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');

    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    while (!buffer.includes('event: overview')) {
      const chunk = await reader.read();
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
    }
    expect(buffer).toContain('event: connected');
    expect(buffer).toContain('event: overview');
    expect(buffer).toContain('"pendingCount":2');
    expect(realtimeHub.getClientCount()).toBe(1);

    await reader.cancel();
    controller.abort();
    await new Promise((r) => setTimeout(r, 80));
    expect(realtimeHub.getClientCount()).toBe(0);
  });

  test('streams logs over SSE and closes tailer on disconnect', async () => {
    const closeMock = jest.fn();
    const { baseUrl } = startTestApp(
      {
        host: '127.0.0.1',
        port: 0,
        username: 'admin',
        password: '',
        allowUnauthenticated: false,
      },
      {
        createLogTailer: () => ({ close: closeMock }),
      },
    );

    const res = await fetch(`${baseUrl}/api/stream/logs?services=telegram`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');

    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    const firstChunk = await reader.read();
    expect(decoder.decode(firstChunk.value)).toContain('event: connected');

    await reader.cancel();
    await new Promise((r) => setTimeout(r, 80));
    expect(closeMock).toHaveBeenCalledTimes(1);
  });

  test('supports simulate, merit explain, cache status/invalidation, and queue controls', async () => {
    const { baseUrl } = startTestApp({
      host: '127.0.0.1',
      port: 0,
      username: 'admin',
      password: '',
      allowUnauthenticated: false,
    });

    expect((await fetch(`${baseUrl}/api/posts/bad/simulate`)).status).toBe(400);
    const simRes = await fetch(`${baseUrl}/api/posts/1234/simulate`);
    expect(simRes.status).toBe(200);
    expect(await simRes.json()).toMatchObject({ postFound: true, postId: 1234 });

    expect((await fetch(`${baseUrl}/api/explain/merit?user=Bob`)).status).toBe(400);
    expect(
      await (await fetch(`${baseUrl}/api/explain/merit?postId=1234&user=Bob`)).json(),
    ).toMatchObject({ verdict: { status: 'delivered' } });
    expect(
      await (await fetch(`${baseUrl}/api/explain/merit?meritId=m-1&user=Bob`)).json(),
    ).toMatchObject({ verdict: { status: 'delivered', summary: 'Merit m-1 for Bob' } });

    expect((await fetch(`${baseUrl}/api/system/cache`)).status).toBe(200);
    expect(
      (await fetch(`${baseUrl}/api/system/cache/trackedPhrases/invalidate`, { method: 'POST' }))
        .status,
    ).toBe(400);
    expect(
      await (
        await fetch(`${baseUrl}/api/system/cache/apiMeta/invalidate`, { method: 'POST' })
      ).json(),
    ).toEqual({ ok: true, key: 'apiMeta', redisKey: 'mock:apiMeta' });

    expect((await fetch(`${baseUrl}/api/queues/telegram/jobs/missing`)).status).toBe(404);
    expect((await fetch(`${baseUrl}/api/queues/telegram/jobs/post-1-2`)).status).toBe(200);

    expect(
      await (await fetch(`${baseUrl}/api/queues/telegram/pause`, { method: 'POST' })).json(),
    ).toEqual({ ok: true, queue: 'telegram', isPaused: true });
    expect(
      await (await fetch(`${baseUrl}/api/queues/telegram/resume`, { method: 'POST' })).json(),
    ).toEqual({ ok: true, queue: 'telegram', isPaused: false });

    expect(
      (
        await fetch(`${baseUrl}/api/queues/telegram/clean`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{invalid-json',
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await fetch(`${baseUrl}/api/queues/telegram/clean`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: 'waiting' }),
        })
      ).status,
    ).toBe(400);
    expect(
      await (
        await fetch(`${baseUrl}/api/queues/telegram/clean`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: 'completed' }),
        })
      ).json(),
    ).toEqual({ ok: true, queue: 'telegram', status: 'completed', removedCount: 3 });
  });

  test('preserves microsecond cursor and deduplicates SSE notifications across polls', async () => {
    const initialNotif = {
      id: 'notif-initial',
      telegram_id: '100',
      username: 'TryNinja',
      type: 'tracked_phrase',
      dedupe_key: 'post-100-67476746',
      metadata: { post_id: 67476746 },
      created_at: '2026-12-24T17:50:12.456Z',
      created_at_cursor: '2026-12-24T17:50:12.456789',
      post_id: 67476746,
      post: null,
      deliveryLatencyMs: null,
    };
    const nextNotif = {
      ...initialNotif,
      id: 'notif-next',
      dedupe_key: 'post-100-67476747',
      metadata: { post_id: 67476747 },
      post_id: 67476747,
      created_at: '2026-12-24T17:50:15.123Z',
      created_at_cursor: '2026-12-24T17:50:15.123456',
    };

    const calls: Array<{ afterCursor?: string; afterId?: string }> = [];
    let deltaCalls = 0;

    const admin = startAdminServer({
      config: {
        host: '127.0.0.1',
        port: 0,
        username: 'admin',
        password: '',
        allowUnauthenticated: false,
      },
      development: false,
      queueEventsEnabled: false,
      pollIntervalMs: 40,
      heartbeatMs: 60_000,
      deps: {
        getOverview: async () => MOCK_OVERVIEW,
        listNotifications: async (params) => {
          if (params.afterCursor !== undefined) {
            calls.push({
              afterCursor: params.afterCursor,
              afterId: params.afterId,
            });
            deltaCalls += 1;
            if (deltaCalls === 1) {
              return { items: [initialNotif], hasMore: false, limit: 25, offset: 0 };
            }
            return { items: [initialNotif, nextNotif], hasMore: false, limit: 25, offset: 0 };
          }
          return { items: [initialNotif], hasMore: false, limit: 1, offset: 0 };
        },
      },
    });
    cleanups.push(async () => {
      await admin.close();
    });

    const controller = new AbortController();
    const res = await fetch(`${admin.url}/api/stream/live`, {
      signal: controller.signal,
    });
    expect(res.status).toBe(200);

    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const deadline = Date.now() + 500;
    while (Date.now() < deadline) {
      if (deltaCalls >= 3) break;
      const chunk = await Promise.race([
        reader.read(),
        new Promise<{ done: true; value: undefined }>((resolve) =>
          setTimeout(() => resolve({ done: true, value: undefined }), 120),
        ),
      ]);
      if (chunk.value) buffer += decoder.decode(chunk.value, { stream: true });
      if (chunk.done) break;
    }

    await reader.cancel();
    controller.abort();
    await new Promise((r) => setTimeout(r, 40));

    expect(calls[0]).toEqual({
      afterCursor: '2026-12-24T17:50:12.456789',
      afterId: 'notif-initial',
    });
    expect(calls.some((c) => c.afterCursor === '2026-12-24T17:50:15.123456')).toBe(true);

    const notificationIds = Array.from(
      buffer.matchAll(/event: notification\ndata: (\{[^\n]+\})/g),
      (m) => (JSON.parse(m[1]) as { id: string }).id,
    );
    expect(notificationIds).toEqual(['notif-next']);
  });
});
