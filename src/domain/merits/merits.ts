import type { estypes } from '@elastic/elasticsearch';
import type { Merit, MeritWithPost, NewMerit } from '##/platform/db/types';

import { load } from 'cheerio';
import { windows } from '##/domain/notifications/freshness';
import { and, desc, eq, gt, lte, sql } from 'drizzle-orm';

import { cache } from '##/platform/cache/cache';
import { db } from '##/platform/db/client';
import { merits } from '##/platform/db/schema';
import { getElasticClient } from '##/platform/elastic/client';
import api from '##/platform/forum/http';

export interface FindMeritConditions {
  amount: number;
  date: Date | string;
  post_id: number;
  sender_uid: number;
}

export interface UserMeritCountPeriodParams {
  author_uid: number;
  from: string;
  to: string;
  type: string;
  interval: estypes.AggregationsCalendarInterval;
}

export interface UserMeritCountPeriodResult {
  total_transactions: number;
  total_sum_merits: number;
  dates: Array<{
    key: number;
    transactions: number;
    total_sum: number;
  }>;
}

export async function findMerit(data: FindMeritConditions): Promise<Merit | undefined> {
  const rows = await db
    .select()
    .from(merits)
    .where(
      and(
        eq(merits.date, new Date(data.date)),
        eq(merits.amount, data.amount),
        eq(merits.post_id, data.post_id),
        eq(merits.sender_uid, data.sender_uid),
      ),
    )
    .limit(1);
  return rows[0];
}

function toDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

export async function saveMerit(data: NewMerit): Promise<Merit> {
  const [saved] = await db
    .insert(merits)
    .values({ ...data, date: toDate(data.date) })
    .returning();
  return saved;
}

export async function insertMeritsIgnoreConflicts(rows: NewMerit[]): Promise<Merit[]> {
  if (!rows.length) return [];
  const normalized = rows.map((row) => ({ ...row, date: toDate(row.date) }));
  return db
    .insert(merits)
    .values(normalized)
    .onConflictDoNothing({
      target: [merits.date, merits.amount, merits.post_id, merits.sender_uid],
    })
    .returning();
}

export async function getLatestUncheckedMerits(limit?: number): Promise<MeritWithPost[]> {
  const cutoff = new Date(Date.now() - windows.merit);
  await db.execute(sql`UPDATE merits SET checked=true WHERE id IN(
    SELECT id FROM merits WHERE NOT checked AND date<=${cutoff} ORDER BY date LIMIT 500)`);
  const rows = await db.query.merits.findMany({
    where: and(
      eq(merits.imported, false),
      eq(merits.checked, false),
      gt(merits.date, cutoff),
      lte(merits.date, new Date()),
    ),
    with: { post: true },
    orderBy: [desc(merits.created_at)],
    limit,
  });
  return rows as MeritWithPost[];
}

export async function getUserMeritCountOnPeriod({
  author_uid,
  from,
  to,
  type,
  interval,
}: UserMeritCountPeriodParams): Promise<UserMeritCountPeriodResult> {
  const cacheKey = `meritsCountPeriod:${author_uid}:${from}-${to}-${type}-${interval}`;
  const cachedData = await cache.recover<UserMeritCountPeriodResult>(cacheKey);
  if (cachedData) {
    return cachedData;
  }

  const results = await getElasticClient().search({
    index: 'merits',
    track_total_hits: true,
    query: {
      bool: {
        must: [
          {
            match: {
              [type === 'receiver' ? 'receiver_uid' : 'sender_uid']: author_uid,
            },
          },
          {
            range: {
              date: {
                from,
                to,
              },
            },
          },
        ],
      },
    },
    aggs: {
      merits: {
        value_count: {
          field: 'post_id',
        },
      },
      date: {
        date_histogram: {
          field: 'date',
          calendar_interval: interval,
          extended_bounds: {
            min: from,
            max: to,
          },
        },
        aggs: {
          count: {
            sum: {
              field: 'amount',
            },
          },
        },
      },
      total_sum_merits: {
        sum_bucket: {
          buckets_path: 'date.count',
        },
      },
    },
  });

  const buckets = (
    results.aggregations.date as {
      buckets: Array<{ key: number; doc_count: number; count: { value: number } }>;
    }
  ).buckets;

  const data: UserMeritCountPeriodResult = {
    total_transactions: (results.aggregations.merits as { value: number }).value,
    total_sum_merits: (results.aggregations.total_sum_merits as { value: number }).value,
    dates: buckets.map((b) => ({
      key: b.key,
      transactions: b.doc_count,
      total_sum: b.count.value,
    })),
  };

  await cache.save(cacheKey, data, 'EX', 180);
  return data;
}

export async function scrapeUserMeritCount(uid: number): Promise<number> {
  const response = await api.get(`index.php?action=profile;u=${uid}`);
  const $ = load(response.data);

  return Number(
    $("b > a[href*='/index.php?action=merit;u=']")
      .parent()
      .parent()
      .parent()
      .find('td:nth-child(2)')
      .text(),
  );
}
