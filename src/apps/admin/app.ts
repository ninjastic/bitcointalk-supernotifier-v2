import { getAdminCacheStatus, invalidateAdminCache } from '##/domain/admin/cache';
import { AdminHttpError } from '##/domain/admin/errors';
import { explainMeritNotification } from '##/domain/admin/explain-merit';
import { explainPostNotification } from '##/domain/admin/explain-post';
import { createLogTailer, readRecentLogs } from '##/domain/admin/logs';
import {
  getAdminPostInspection,
  getNotificationPreview,
  listAdminNotifications,
  listRecentPosts,
} from '##/domain/admin/notifications';
import { getAdminOverview } from '##/domain/admin/overview';
import {
  cleanQueueJobs,
  countOutboxRows,
  getOutboxRows,
  getQueueJobsSnapshot,
  getSingleQueueJob,
  removeQueueJob,
  retryAllFailedJobs,
  retryQueueJob,
  setQueuePaused,
} from '##/domain/admin/queues';
import { simulatePostRecipients } from '##/domain/admin/simulate';
import { getAdminUserDetail, searchAdminUsers } from '##/domain/admin/users';
import logger from '##/platform/logger';

import {
  type AdminSecurityConfig,
  applySecurityHeaders,
  buildSessionCookie,
  checkAdminAuth,
  loadAdminSecurityConfig,
  verifyAdminCredentials,
} from './auth';
import indexHtml from './client/index.html';
import { createRealtimeHub, type RealtimeHub } from './realtime';
import {
  cacheKeySchema,
  cleanQueueBodySchema,
  explainMeritQuerySchema,
  explainPostQuerySchema,
  loginBodySchema,
  logsQuerySchema,
  notificationsQuerySchema,
  previewQuerySchema,
  outboxQuerySchema,
  parseJsonBody,
  parseQuery,
  parseWithSchema,
  positivePgIntSchema,
  queueJobsQuerySchema,
  queueKeySchema,
  recentPostsQuerySchema,
  retryFailedBodySchema,
  retryJobBodySchema,
  telegramIdSchema,
  usersQuerySchema,
} from './validation';

const DEFAULT_ADMIN_DEPS = {
  getOverview: getAdminOverview,
  listNotifications: listAdminNotifications,
  listRecentPosts,
  getPostInspection: getAdminPostInspection,
  getNotificationPreview,
  simulatePost: simulatePostRecipients,
  explainPost: explainPostNotification,
  explainMerit: explainMeritNotification,
  getCacheStatus: getAdminCacheStatus,
  invalidateCache: invalidateAdminCache,
  countOutboxRows,
  getOutbox: getOutboxRows,
  getQueueJobs: getQueueJobsSnapshot,
  getSingleJob: getSingleQueueJob,
  setQueuePaused,
  cleanQueue: cleanQueueJobs,
  retryJob: retryQueueJob,
  retryAllFailed: retryAllFailedJobs,
  removeJob: removeQueueJob,
  searchUsers: searchAdminUsers,
  getUserDetail: getAdminUserDetail,
  readLogs: readRecentLogs,
  createLogTailer,
};

type AdminAppDeps = typeof DEFAULT_ADMIN_DEPS;

interface CreateAdminServerOptions {
  config?: AdminSecurityConfig;
  logsDir?: string;
  queueEventsEnabled?: boolean;
  pollIntervalMs?: number;
  heartbeatMs?: number;
  development?: boolean;
  deps?: Partial<AdminAppDeps>;
}

interface AdminServerHandle {
  server: Bun.Server<undefined>;
  url: string;
  realtimeHub: RealtimeHub;
  close: () => Promise<void>;
}

function jsonError(status: number, message: string, extra?: Record<string, unknown>): Response {
  return applySecurityHeaders(Response.json({ error: true, message, ...extra }, { status }));
}

export function startAdminServer(options: CreateAdminServerOptions = {}): AdminServerHandle {
  const config = options.config ?? loadAdminSecurityConfig();
  const deps: AdminAppDeps = { ...DEFAULT_ADMIN_DEPS, ...options.deps };

  const realtimeHub = createRealtimeHub({
    pollIntervalMs: options.pollIntervalMs,
    heartbeatMs: options.heartbeatMs,
    queueEventsEnabled: options.queueEventsEnabled,
    logsDir: options.logsDir,
    deps: {
      getOverview: deps.getOverview,
      getNewNotifications: deps.listNotifications,
      createLogTailer: deps.createLogTailer,
    },
  });

  const withAdmin =
    <P extends string>(
      handler: (
        request: Bun.BunRequest<P>,
        server: Bun.Server<undefined>,
      ) => Response | Promise<Response>,
    ) =>
    async (request: Bun.BunRequest<P>, server: Bun.Server<undefined>): Promise<Response> => {
      const authError = checkAdminAuth(request, config);
      if (authError) return authError;

      try {
        return applySecurityHeaders(await handler(request, server));
      } catch (error) {
        if (error instanceof AdminHttpError) {
          return jsonError(error.status, error.message, error.extra);
        }
        logger.error({ error, path: new URL(request.url).pathname }, 'Admin request failed');
        return jsonError(500, 'Internal admin server error');
      }
    };

  const server = Bun.serve({
    hostname: config.host,
    port: config.port,
    development: options.development ?? process.env.NODE_ENV === 'development',
    routes: {
      '/': indexHtml,

      '/api/auth/login': {
        POST: async (request) => {
          if (!config.password) {
            return applySecurityHeaders(Response.json({ ok: true, authEnabled: false }));
          }
          try {
            const body = await parseJsonBody(request, loginBodySchema);
            if (!verifyAdminCredentials(body.username, body.password, config)) {
              return jsonError(401, 'Invalid username or password');
            }
            return applySecurityHeaders(
              Response.json(
                { ok: true, authEnabled: true },
                { headers: { 'Set-Cookie': buildSessionCookie(config, request) } },
              ),
            );
          } catch (error) {
            if (error instanceof AdminHttpError) return jsonError(error.status, error.message);
            return jsonError(400, 'Invalid login payload');
          }
        },
      },

      '/api/overview': {
        GET: withAdmin(async () => Response.json(await deps.getOverview())),
      },

      '/api/notifications': {
        GET: withAdmin(async (request) => {
          const query = parseQuery(request, notificationsQuerySchema);
          return Response.json(await deps.listNotifications(query));
        }),
      },

      '/api/posts/recent': {
        GET: withAdmin(async (request) => {
          const query = parseQuery(request, recentPostsQuerySchema);
          return Response.json({ items: await deps.listRecentPosts(query) });
        }),
      },

      '/api/posts/:postId': {
        GET: withAdmin(async (request) => {
          const postId = parseWithSchema(positivePgIntSchema, request.params.postId);
          return Response.json(await deps.getPostInspection(postId));
        }),
      },

      '/api/posts/:postId/preview': {
        GET: withAdmin(async (request) => {
          const postId = parseWithSchema(positivePgIntSchema, request.params.postId);
          const { meritId } = parseQuery(request, previewQuerySchema);
          return Response.json(await deps.getNotificationPreview(postId, meritId));
        }),
      },

      '/api/posts/:postId/simulate': {
        GET: withAdmin(async (request) => {
          const postId = parseWithSchema(positivePgIntSchema, request.params.postId);
          return Response.json(await deps.simulatePost(postId));
        }),
      },

      '/api/explain': {
        GET: withAdmin(async (request) => {
          const { postId, user } = parseQuery(request, explainPostQuerySchema);
          return Response.json(
            await deps.explainPost({ postId, userQuery: user, logsDir: options.logsDir }),
          );
        }),
      },

      '/api/explain/merit': {
        GET: withAdmin(async (request) => {
          const { postId, meritId, user } = parseQuery(request, explainMeritQuerySchema);
          return Response.json(
            await deps.explainMerit({
              postId,
              meritId,
              userQuery: user,
              logsDir: options.logsDir,
            }),
          );
        }),
      },

      '/api/system/cache': {
        GET: withAdmin(async () => Response.json(await deps.getCacheStatus())),
      },

      '/api/system/cache/:key/invalidate': {
        POST: withAdmin(async (request) => {
          const key = parseWithSchema(cacheKeySchema, request.params.key);
          return Response.json(await deps.invalidateCache(key));
        }),
      },

      '/api/queues/outbox': {
        GET: withAdmin(async (request) => {
          const { limit, offset } = parseQuery(request, outboxQuerySchema);
          const [items, total] = await Promise.all([
            deps.getOutbox(limit, offset),
            deps.countOutboxRows(),
          ]);
          return Response.json({ items, total });
        }),
      },

      '/api/queues/:queue/jobs': {
        GET: withAdmin(async (request) => {
          const queueKey = parseWithSchema(queueKeySchema, request.params.queue);
          const { state, start, limit, search, scan } = parseQuery(request, queueJobsQuerySchema);
          return Response.json(
            await deps.getQueueJobs(queueKey, state, { start, limit, search, scan }),
          );
        }),
      },

      '/api/queues/:queue/jobs/:jobId': {
        GET: withAdmin(async (request) => {
          const queueKey = parseWithSchema(queueKeySchema, request.params.queue);
          const job = await deps.getSingleJob(queueKey, request.params.jobId);
          if (!job) return jsonError(404, 'Job not found');
          return Response.json(job);
        }),
        DELETE: withAdmin(async (request) => {
          const queueKey = parseWithSchema(queueKeySchema, request.params.queue);
          return Response.json(await deps.removeJob(queueKey, request.params.jobId));
        }),
      },

      '/api/queues/:queue/jobs/:jobId/retry': {
        POST: withAdmin(async (request) => {
          const queueKey = parseWithSchema(queueKeySchema, request.params.queue);
          const { forceResetSending } = await parseJsonBody(request, retryJobBodySchema);
          return Response.json(
            await deps.retryJob(queueKey, request.params.jobId, { forceResetSending }),
          );
        }),
      },

      '/api/queues/:queue/retry-failed': {
        POST: withAdmin(async (request) => {
          const queueKey = parseWithSchema(queueKeySchema, request.params.queue);
          const { limit } = await parseJsonBody(request, retryFailedBodySchema);
          return Response.json(await deps.retryAllFailed(queueKey, limit));
        }),
      },

      '/api/queues/:queue/pause': {
        POST: withAdmin(async (request) => {
          const queueKey = parseWithSchema(queueKeySchema, request.params.queue);
          return Response.json(await deps.setQueuePaused(queueKey, true));
        }),
      },

      '/api/queues/:queue/resume': {
        POST: withAdmin(async (request) => {
          const queueKey = parseWithSchema(queueKeySchema, request.params.queue);
          return Response.json(await deps.setQueuePaused(queueKey, false));
        }),
      },

      '/api/queues/:queue/clean': {
        POST: withAdmin(async (request) => {
          const queueKey = parseWithSchema(queueKeySchema, request.params.queue);
          const { status, graceMs, limit } = await parseJsonBody(request, cleanQueueBodySchema);
          return Response.json(await deps.cleanQueue(queueKey, status, graceMs, limit));
        }),
      },

      '/api/users': {
        GET: withAdmin(async (request) => {
          const query = parseQuery(request, usersQuerySchema);
          return Response.json(await deps.searchUsers(query));
        }),
      },

      '/api/users/:telegramId': {
        GET: withAdmin(async (request) => {
          const telegramId = parseWithSchema(telegramIdSchema, request.params.telegramId);
          const detail = await deps.getUserDetail(telegramId);
          if (!detail) return jsonError(404, 'User not found');
          return Response.json(detail);
        }),
      },

      '/api/logs': {
        GET: withAdmin((request) => {
          const query = parseQuery(request, logsQuerySchema);
          return Response.json(deps.readLogs({ logsDir: options.logsDir, ...query }));
        }),
      },

      '/api/stream/live': {
        GET: withAdmin((request, srv) => realtimeHub.createLiveStreamResponse(request, srv)),
      },

      '/api/stream/logs': {
        GET: withAdmin((request, srv) =>
          realtimeHub.createLogStreamResponse(request, srv, parseQuery(request, logsQuerySchema)),
        ),
      },
    },
    fetch() {
      return jsonError(404, 'Not found');
    },
  });

  const url = server.url.origin;

  const close = async (): Promise<void> => {
    await realtimeHub.close();
    await server.stop(true);
  };

  return { server, url, realtimeHub, close };
}
