import { retentionLive } from '##/domain/posts/retention';
import { count, desc, eq, gte, isNotNull, lt, min, and, sql } from 'drizzle-orm';

import { db } from '##/platform/db/client';
import {
  merits,
  modlog,
  notifications,
  posts,
  postsVersions,
  postMentionInputs,
  telegramOutbox,
  topics,
  users,
} from '##/platform/db/schema';

import { fetchQueueOverviewAndWorkers } from './queues';

type QueueOverview = Awaited<ReturnType<typeof fetchQueueOverviewAndWorkers>>['overview'];

interface ActivityWindow {
  total: number;
  byType: Record<string, number>;
}

interface HourlyBucket {
  hour: string;
  total: number;
}

interface DeliveryLatencyStats {
  sampleCount: number;
  p50EndToEndMs: number | null;
  p95EndToEndMs: number | null;
  p50ProcessingMs: number | null;
  p95ProcessingMs: number | null;
}

export interface AdminOverview {
  generatedAt: string;
  outbox: {
    pendingCount: number;
    oldestCreatedAt: string | null;
    oldestAgeMs: number | null;
  };
  queues: {
    telegram: QueueOverview;
    scraper: QueueOverview;
  };
  workers: {
    telegramWorkers: number | null;
    scraperWorkers: number | null;
  };
  unchecked: {
    recentPosts: {
      count: number;
      oldestDate: string | null;
    };
    expiredUncheckedPosts24h: number;
    pendingTopics: number;
    postVersions: number;
    merits: number;
    removeTopicModlogs: number;
  };
  freshness: {
    latestPost: {
      post_id: number;
      topic_id: number;
      author: string;
      title: string;
      date: string;
      created_at: string;
      checked: boolean;
    } | null;
    latestNotification: {
      id: string;
      type: string;
      telegram_id: string;
      created_at: string;
    } | null;
  };
  activity: {
    notificationsLast1h: ActivityWindow;
    notificationsLast24h: ActivityWindow;
  };
  hourlySeries: HourlyBucket[];
  deliveryLatency1h: DeliveryLatencyStats;
  users: {
    total: number;
    active: number;
    blocked: number;
    groups: number;
  };
}

function toIso(value: Date | string): string | null {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function toNullableMs(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const num = Number(value);
  return Number.isFinite(num) ? Math.round(num) : null;
}

function aggregateByType(rows: Array<{ type: string; total: number }>): ActivityWindow {
  const byType: Record<string, number> = {};
  let total = 0;
  for (const row of rows) {
    byType[row.type] = row.total;
    total += row.total;
  }
  return { total, byType };
}

function buildHourlySeries(
  now: Date,
  rows: Array<{ hour: Date | string; total: number | string }>,
): HourlyBucket[] {
  const countsByHour = new Map<string, number>();
  for (const row of rows) {
    const iso = toIso(row.hour);
    if (!iso) continue;
    countsByHour.set(iso.slice(0, 13), Number(row.total ?? 0));
  }

  const endHour = new Date(now.getTime());
  endHour.setUTCMinutes(0, 0, 0);

  const series: HourlyBucket[] = [];
  for (let i = 23; i >= 0; i -= 1) {
    const bucketDate = new Date(endHour.getTime() - i * 60 * 60 * 1000);
    const iso = bucketDate.toISOString();
    series.push({
      hour: iso,
      total: countsByHour.get(iso.slice(0, 13)) ?? 0,
    });
  }
  return series;
}

export async function getAdminOverview(): Promise<AdminOverview> {
  const now = new Date();
  const oneHourAgo = new Date(now.getTime() - 60 * 60 * 1000);
  const threeHoursAgo = new Date(now.getTime() - 3 * 60 * 60 * 1000);
  const twentyFourHoursAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000);

  const [
    outboxRows,
    telegramInfo,
    scraperInfo,
    recentPostsRows,
    expiredPostsRows,
    pendingTopicsRows,
    postVersionsRows,
    meritsRows,
    removeTopicRows,
    latestPostRows,
    latestNotificationRows,
    activity1hRows,
    activity24hRows,
    hourlyResult,
    latencyResult,
    usersRows,
  ] = await Promise.all([
    db
      .select({
        pendingCount: count(),
        oldestCreatedAt: min(telegramOutbox.created_at),
      })
      .from(telegramOutbox),
    fetchQueueOverviewAndWorkers('telegram'),
    fetchQueueOverviewAndWorkers('scraper'),
    db
      .select({
        total: count(),
        oldestDate: min(posts.date),
      })
      .from(posts)
      .where(
        and(eq(posts.checked, false), eq(posts.archive, false), gte(posts.date, threeHoursAgo)),
      ),
    db
      .select({ total: count() })
      .from(posts)
      .where(
        and(
          eq(posts.checked, false),
          eq(posts.archive, false),
          lt(posts.date, threeHoursAgo),
          gte(posts.date, twentyFourHoursAgo),
        ),
      ),
    db.select({ total: count() }).from(topics).where(eq(topics.notification_pending, true)),
    retentionLive()
      ? db
          .select({ total: count() })
          .from(postMentionInputs)
          .where(eq(postMentionInputs.telegram_pending, true))
      : db
          .select({ total: count() })
          .from(postsVersions)
          .where(
            and(
              eq(postsVersions.checked, false),
              eq(postsVersions.deleted, false),
              isNotNull(postsVersions.new_content),
            ),
          ),
    db
      .select({ total: count() })
      .from(merits)
      .where(and(eq(merits.checked, false), gte(merits.date, twentyFourHoursAgo))),
    db
      .select({ total: count() })
      .from(modlog)
      .where(
        and(
          eq(modlog.type, 'remove_topic'),
          eq(modlog.checked, false),
          gte(modlog.created_at, oneHourAgo),
        ),
      ),
    db
      .select({
        post_id: posts.post_id,
        topic_id: posts.topic_id,
        author: posts.author,
        title: posts.title,
        date: posts.date,
        created_at: posts.created_at,
        checked: posts.checked,
      })
      .from(posts)
      .orderBy(desc(posts.date))
      .limit(1),
    db
      .select({
        id: notifications.id,
        type: notifications.type,
        telegram_id: notifications.telegram_id,
        created_at: notifications.created_at,
      })
      .from(notifications)
      .orderBy(desc(notifications.created_at))
      .limit(1),
    db
      .select({
        type: notifications.type,
        total: sql<number>`count(*)::int`,
      })
      .from(notifications)
      .where(gte(notifications.created_at, oneHourAgo))
      .groupBy(notifications.type),
    db
      .select({
        type: notifications.type,
        total: sql<number>`count(*)::int`,
      })
      .from(notifications)
      .where(gte(notifications.created_at, twentyFourHoursAgo))
      .groupBy(notifications.type),
    db.execute<{ hour: string | Date; total: number | string }>(sql`
      SELECT date_trunc('hour', ${notifications.created_at}) AS hour, count(*)::int AS total
      FROM ${notifications}
      WHERE ${notifications.created_at} >= ${twentyFourHoursAgo}
      GROUP BY 1
      ORDER BY 1 ASC
    `),
    db.execute<{
      sample_count: number | string;
      p50_e2e_ms: number | string | null;
      p95_e2e_ms: number | string | null;
      p50_proc_ms: number | string | null;
      p95_proc_ms: number | string | null;
    }>(sql`
      SELECT
        count(*)::int AS sample_count,
        percentile_cont(0.5) WITHIN GROUP (
          ORDER BY GREATEST(0, EXTRACT(EPOCH FROM (n.created_at - p.date)) * 1000)
        ) AS p50_e2e_ms,
        percentile_cont(0.95) WITHIN GROUP (
          ORDER BY GREATEST(0, EXTRACT(EPOCH FROM (n.created_at - p.date)) * 1000)
        ) AS p95_e2e_ms,
        percentile_cont(0.5) WITHIN GROUP (
          ORDER BY GREATEST(0, EXTRACT(EPOCH FROM (n.created_at - p.created_at)) * 1000)
        ) AS p50_proc_ms,
        percentile_cont(0.95) WITHIN GROUP (
          ORDER BY GREATEST(0, EXTRACT(EPOCH FROM (n.created_at - p.created_at)) * 1000)
        ) AS p95_proc_ms
      FROM notifications n
      INNER JOIN posts p
        ON n.metadata ? 'post_id'
       AND (n.metadata->>'post_id') ~ '^[0-9]+$'
       AND p.post_id = (n.metadata->>'post_id')::int
      WHERE n.created_at >= ${oneHourAgo}
    `),
    db
      .select({
        total: sql<number>`count(*)::int`,
        active: sql<number>`count(*) filter (where ${users.blocked} = false)::int`,
        blocked: sql<number>`count(*) filter (where ${users.blocked} = true)::int`,
        groups: sql<number>`count(*) filter (where ${users.is_group} = true)::int`,
      })
      .from(users),
  ]);

  const outboxRow = outboxRows[0];
  const oldestOutboxDate = outboxRow?.oldestCreatedAt ?? null;
  const oldestOutboxIso = oldestOutboxDate ? oldestOutboxDate.toISOString() : null;
  const oldestAgeMs = oldestOutboxDate
    ? Math.max(0, now.getTime() - oldestOutboxDate.getTime())
    : null;

  const latestPost = latestPostRows[0];
  const latestNotification = latestNotificationRows[0];
  const usersRow = usersRows[0];
  const uncheckedOldestDate = recentPostsRows[0]?.oldestDate?.toISOString() ?? null;
  const latencyRow = latencyResult.rows[0];

  return {
    generatedAt: now.toISOString(),
    outbox: {
      pendingCount: Number(outboxRow?.pendingCount ?? 0),
      oldestCreatedAt: oldestOutboxIso,
      oldestAgeMs,
    },
    queues: {
      telegram: telegramInfo.overview,
      scraper: scraperInfo.overview,
    },
    workers: {
      telegramWorkers: telegramInfo.workerCount,
      scraperWorkers: scraperInfo.workerCount,
    },
    unchecked: {
      recentPosts: {
        count: Number(recentPostsRows[0]?.total ?? 0),
        oldestDate: uncheckedOldestDate,
      },
      expiredUncheckedPosts24h: Number(expiredPostsRows[0]?.total ?? 0),
      pendingTopics: Number(pendingTopicsRows[0]?.total ?? 0),
      postVersions: Number(postVersionsRows[0]?.total ?? 0),
      merits: Number(meritsRows[0]?.total ?? 0),
      removeTopicModlogs: Number(removeTopicRows[0]?.total ?? 0),
    },
    freshness: {
      latestPost: latestPost
        ? {
            post_id: latestPost.post_id,
            topic_id: latestPost.topic_id,
            author: latestPost.author,
            title: latestPost.title,
            date: latestPost.date.toISOString(),
            created_at: latestPost.created_at.toISOString(),
            checked: latestPost.checked,
          }
        : null,
      latestNotification: latestNotification
        ? {
            id: latestNotification.id,
            type: latestNotification.type,
            telegram_id: latestNotification.telegram_id,
            created_at: latestNotification.created_at.toISOString(),
          }
        : null,
    },
    activity: {
      notificationsLast1h: aggregateByType(activity1hRows),
      notificationsLast24h: aggregateByType(activity24hRows),
    },
    hourlySeries: buildHourlySeries(now, hourlyResult.rows ?? []),
    deliveryLatency1h: {
      sampleCount: Number(latencyRow?.sample_count ?? 0),
      p50EndToEndMs: toNullableMs(latencyRow?.p50_e2e_ms),
      p95EndToEndMs: toNullableMs(latencyRow?.p95_e2e_ms),
      p50ProcessingMs: toNullableMs(latencyRow?.p50_proc_ms),
      p95ProcessingMs: toNullableMs(latencyRow?.p95_proc_ms),
    },
    users: {
      total: Number(usersRow?.total ?? 0),
      active: Number(usersRow?.active ?? 0),
      blocked: Number(usersRow?.blocked ?? 0),
      groups: Number(usersRow?.groups ?? 0),
    },
  };
}
