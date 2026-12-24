import { QueueEvents } from 'bullmq';

import {
  createLogTailer as defaultCreateLogTailer,
  matchesLogFilter,
  parseMinLogLevel,
} from '##/domain/admin/logs';
import { listAdminNotifications, type AdminNotificationItem } from '##/domain/admin/notifications';
import { getAdminOverview, type AdminOverview } from '##/domain/admin/overview';
import { getRedisConfig } from '##/platform/cache/cache';
import logger from '##/platform/logger';
import { FORUM_SCRAPER_QUEUE_NAME } from '##/platform/queues/forum-scraper';
import { TELEGRAM_QUEUE_NAME } from '##/platform/queues/telegram';

interface RealtimeHubDeps {
  getOverview: () => Promise<AdminOverview>;
  getNewNotifications: (params: {
    afterCursor?: string;
    afterId?: string;
    limit: number;
  }) => Promise<{ items: AdminNotificationItem[] }>;
  createLogTailer: typeof defaultCreateLogTailer;
}

interface CreateRealtimeHubOptions {
  pollIntervalMs?: number;
  heartbeatMs?: number;
  queueEventsEnabled?: boolean;
  logsDir?: string;
  deps?: Partial<RealtimeHubDeps>;
}

export interface RealtimeHub {
  createLiveStreamResponse: (request: Request, server: Bun.Server<undefined>) => Response;
  createLogStreamResponse: (
    request: Request,
    server: Bun.Server<undefined>,
    query: { services?: string; minLevel?: string; query?: string },
  ) => Response;
  getClientCount: () => number;
  close: () => Promise<void>;
}

const encoder = new TextEncoder();
const PING_CHUNK = encoder.encode(': ping\n\n');
const SSE_HEADERS = {
  'Content-Type': 'text/event-stream; charset=utf-8',
  'Cache-Control': 'no-cache, no-transform',
  Connection: 'keep-alive',
  'X-Accel-Buffering': 'no',
} as const;

function encodeSseEvent(event: string, data: unknown): Uint8Array {
  return encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function enqueueSafe(
  controller: ReadableStreamDefaultController<Uint8Array>,
  chunk: Uint8Array,
): boolean {
  try {
    controller.enqueue(chunk);
    return true;
  } catch {
    return false;
  }
}

export function createRealtimeHub(options: CreateRealtimeHubOptions = {}): RealtimeHub {
  const pollIntervalMs = options.pollIntervalMs ?? 2500;
  const heartbeatMs = options.heartbeatMs ?? 15000;
  const queueEventsEnabled = options.queueEventsEnabled ?? true;

  const deps: RealtimeHubDeps = {
    getOverview: options.deps?.getOverview ?? getAdminOverview,
    getNewNotifications: options.deps?.getNewNotifications ?? listAdminNotifications,
    createLogTailer: options.deps?.createLogTailer ?? defaultCreateLogTailer,
  };

  const clients = new Set<ReadableStreamDefaultController<Uint8Array>>();
  const activeLogStreams = new Set<() => void>();
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let queueEvents: QueueEvents[] = [];
  let pollInFlight = false;
  let closing = false;
  let errorTailer: ReturnType<typeof defaultCreateLogTailer> | null = null;

  const MAX_SEEN_IDS = 500;
  let lastCursor: string | undefined;
  let lastId: string | undefined;
  let watermarkReady: Promise<void> | null = null;
  const seenNotificationIds = new Set<string>();

  const markSeen = (id: string) => {
    seenNotificationIds.add(id);
    if (seenNotificationIds.size > MAX_SEEN_IDS) {
      const oldest = seenNotificationIds.values().next().value;
      if (oldest !== undefined) seenNotificationIds.delete(oldest);
    }
  };

  const broadcast = (event: string, data: unknown) => {
    const chunk = encodeSseEvent(event, data);
    for (const controller of clients) {
      if (!enqueueSafe(controller, chunk)) {
        clients.delete(controller);
      }
    }
  };

  const initWatermark = (): Promise<void> => {
    if (watermarkReady) return watermarkReady;
    watermarkReady = (async () => {
      try {
        const latest = await deps.getNewNotifications({ limit: 1 });
        const first = latest.items[0];
        if (first && !lastCursor) {
          lastCursor = first.created_at_cursor ?? first.created_at.replace('Z', '');
          lastId = first.id;
          markSeen(first.id);
        } else if (!lastCursor) {
          lastCursor = new Date().toISOString().replace('Z', '');
        }
      } catch (error) {
        logger.warn({ error }, 'Failed to initialize admin notification watermark');
        if (!lastCursor) lastCursor = new Date().toISOString().replace('Z', '');
      }
    })();
    return watermarkReady;
  };

  const runPollTick = async () => {
    if (closing || pollInFlight || clients.size === 0) return;
    pollInFlight = true;
    try {
      const overview = await deps.getOverview();
      broadcast('overview', overview);

      await initWatermark();
      if (lastCursor) {
        const delta = await deps.getNewNotifications({
          afterCursor: lastCursor,
          afterId: lastId,
          limit: 25,
        });
        for (const item of delta.items) {
          if (seenNotificationIds.has(item.id)) continue;
          markSeen(item.id);
          lastCursor = item.created_at_cursor ?? item.created_at.replace('Z', '');
          lastId = item.id;
          broadcast('notification', item);
        }
      }
    } catch (error) {
      logger.warn({ error }, 'Admin realtime poll tick failed');
    } finally {
      pollInFlight = false;
    }
  };

  const startQueueEvents = () => {
    if (!queueEventsEnabled || queueEvents.length > 0) return;

    const specs: Array<{ key: 'telegram' | 'scraper'; name: string }> = [
      { key: 'telegram', name: TELEGRAM_QUEUE_NAME },
      { key: 'scraper', name: FORUM_SCRAPER_QUEUE_NAME },
    ];

    for (const spec of specs) {
      const qe = new QueueEvents(spec.name, {
        connection: {
          ...getRedisConfig(),
          connectionName: `AdminEvents:${spec.name}`,
        },
      });

      qe.on('error', (error) => {
        logger.warn({ error, queue: spec.name }, 'Admin QueueEvents error');
      });

      const emitQueueEvent = (
        event: string,
        payload: { jobId?: string; name?: string; failedReason?: string },
      ) => {
        if (clients.size === 0) return;
        broadcast('queue_event', {
          queue: spec.key,
          event,
          jobId: payload.jobId ?? null,
          name: payload.name ?? null,
          failedReason: payload.failedReason ?? null,
          timestamp: new Date().toISOString(),
        });
      };

      qe.on('added', (args) => emitQueueEvent('added', args));
      qe.on('active', (args) => emitQueueEvent('active', args));
      qe.on('completed', (args) => emitQueueEvent('completed', args));
      qe.on('failed', (args) => emitQueueEvent('failed', args));
      qe.on('delayed', (args) => emitQueueEvent('delayed', args));
      qe.on('stalled', (args) => emitQueueEvent('stalled', args));

      queueEvents.push(qe);
    }
  };

  const ensureActive = () => {
    if (closing) return;
    if (!pollTimer) {
      pollTimer = setInterval(() => {
        void runPollTick();
      }, pollIntervalMs);
      pollTimer.unref?.();
    }
    if (!heartbeatTimer) {
      heartbeatTimer = setInterval(() => {
        for (const controller of clients) {
          if (!enqueueSafe(controller, PING_CHUNK)) {
            clients.delete(controller);
          }
        }
      }, heartbeatMs);
      heartbeatTimer.unref?.();
    }
    errorTailer ??= deps.createLogTailer({
      logsDir: options.logsDir,
      onEntry: (entry) => {
        if (entry.level >= 50) broadcast('log_error', { time: entry.time });
      },
    });
    startQueueEvents();
  };

  const stopPollingIfIdle = () => {
    if (clients.size > 0) return;
    errorTailer?.close();
    errorTailer = null;
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  };

  const createLiveStreamResponse = (request: Request, server: Bun.Server<undefined>): Response => {
    // Bun closes idle connections after 10s by default; disable for SSE streams.
    server.timeout(request, 0);

    let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        streamController = controller;
        clients.add(controller);
        enqueueSafe(
          controller,
          encodeSseEvent('connected', { timestamp: new Date().toISOString() }),
        );
        ensureActive();

        void (async () => {
          await initWatermark();
          try {
            const overview = await deps.getOverview();
            if (clients.has(controller)) {
              enqueueSafe(controller, encodeSseEvent('overview', overview));
            }
          } catch (error) {
            logger.warn({ error }, 'Failed to send initial overview over SSE');
          }
        })();
      },
      cancel() {
        if (streamController) {
          clients.delete(streamController);
          streamController = null;
        }
        stopPollingIfIdle();
      },
    });

    return new Response(stream, {
      status: 200,
      headers: SSE_HEADERS,
    });
  };

  const createLogStreamResponse = (
    request: Request,
    server: Bun.Server<undefined>,
    query: { services?: string; minLevel?: string; query?: string },
  ): Response => {
    server.timeout(request, 0);
    const minLevel = parseMinLogLevel(query.minLevel);
    const queryLower = (query.query ?? '').toLowerCase();

    let cleanup: (() => void) | null = null;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        let closed = false;
        const tailer = deps.createLogTailer({
          logsDir: options.logsDir,
          services: query.services,
          onEntry: (entry) => {
            if (closed || !matchesLogFilter(entry, minLevel, queryLower)) return;
            if (!enqueueSafe(controller, encodeSseEvent('log', entry))) {
              cleanup?.();
            }
          },
        });

        const heartbeat = setInterval(() => {
          if (closed) return;
          if (!enqueueSafe(controller, PING_CHUNK)) {
            cleanup?.();
          }
        }, heartbeatMs);
        heartbeat.unref?.();

        cleanup = () => {
          if (closed) return;
          closed = true;
          clearInterval(heartbeat);
          tailer.close();
          if (cleanup) activeLogStreams.delete(cleanup);
          try {
            controller.close();
          } catch {
            // already closed
          }
        };
        activeLogStreams.add(cleanup);

        if (
          !enqueueSafe(
            controller,
            encodeSseEvent('connected', { timestamp: new Date().toISOString() }),
          )
        ) {
          cleanup?.();
        }
      },
      cancel() {
        cleanup?.();
      },
    });

    return new Response(stream, {
      status: 200,
      headers: SSE_HEADERS,
    });
  };

  const close = async () => {
    closing = true;
    errorTailer?.close();
    errorTailer = null;
    for (const cleanup of Array.from(activeLogStreams)) {
      cleanup();
    }
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    for (const controller of clients) {
      try {
        controller.close();
      } catch {
        // ignore close errors
      }
    }
    clients.clear();
    const toClose = queueEvents;
    queueEvents = [];
    await Promise.allSettled(toClose.map((qe) => qe.close()));
  };

  return {
    createLiveStreamResponse,
    createLogStreamResponse,
    getClientCount: () => clients.size,
    close,
  };
}
