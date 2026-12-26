import { telegramFresh } from './freshness';
import { retentionLive, type Transaction } from '##/domain/posts/retention';
import { asc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '##/platform/db/client';
import {
  posts,
  postsVersions,
  postMentionInputs,
  topics,
  merits,
  modlog,
  telegramOutbox,
} from '##/platform/db/schema';
import logger from '##/platform/logger';
import { getTelegramQueue } from '##/platform/queues/telegram';
import type { RecipeMetadata, RecipeNames } from '##/platform/queues/types';

export interface PendingNotification {
  job_id: string;
  recipe: RecipeNames;
  payload: RecipeMetadata[RecipeNames];
}

interface CheckedSources {
  postIds?: number[];
  versionIds?: string[];
  topicIds?: number[];
  meritIds?: string[];
  modlogId?: string;
}

// Both consumers need the original snapshot. Retain only the short-lived
// deduplication key once both have finished.
export async function acknowledgeInputs(
  tx: Pick<typeof db, 'update'>,
  ids: string[],
  channel: 'telegram' | 'simplex',
) {
  if (!ids.length) return;
  const t = postMentionInputs;
  const other = channel === 'telegram' ? t.simplex_pending : t.telegram_pending;
  await tx
    .update(t)
    .set({
      [channel + '_pending']: false,
      new_title: sql`CASE WHEN ${other} THEN ${t.new_title} ELSE '' END`,
      new_content: sql`CASE WHEN ${other} THEN ${t.new_content} ELSE '' END`,
    })
    .where(inArray(t.id, ids));
}

// A source may be acknowledged only once all its recipient jobs are durable.
export async function commitNotifications(
  jobs: PendingNotification[],
  sources: CheckedSources,
  connection: Transaction | typeof db = db,
) {
  jobs = jobs.filter((job) => telegramFresh(job.recipe, job.payload));
  await connection.transaction(async (tx) => {
    for (let i = 0; i < jobs.length; i += 250) {
      await tx
        .insert(telegramOutbox)
        .values(jobs.slice(i, i + 250))
        .onConflictDoNothing();
    }
    if (sources.postIds?.length) {
      await tx
        .update(posts)
        .set({ checked: true, updated_at: sql`${posts.updated_at}` })
        .where(inArray(posts.post_id, sources.postIds));
    }
    if (sources.versionIds?.length) {
      if (retentionLive()) await acknowledgeInputs(tx, sources.versionIds, 'telegram');
      else
        await tx
          .update(postsVersions)
          .set({ checked: true, updated_at: sql`${postsVersions.updated_at}` })
          .where(inArray(postsVersions.id, sources.versionIds));
    }
    if (sources.topicIds?.length) {
      await tx
        .update(topics)
        .set({ notification_pending: false, updated_at: sql`${topics.updated_at}` })
        .where(inArray(topics.topic_id, sources.topicIds));
    }
    if (sources.meritIds?.length) {
      await tx
        .update(merits)
        .set({ checked: true, updated_at: sql`${merits.updated_at}` })
        .where(inArray(merits.id, sources.meritIds));
    }
    if (sources.modlogId) {
      await tx
        .update(modlog)
        .set({ checked: true, updated_at: sql`${modlog.updated_at}` })
        .where(eq(modlog.id, sources.modlogId));
    }
  });
}

export async function dispatchNotifications(): Promise<void> {
  const rows = await db
    .select()
    .from(telegramOutbox)
    .orderBy(asc(telegramOutbox.created_at), asc(telegramOutbox.job_id))
    .limit(100);
  if (!rows.length) return;

  // Keep stable BullMQ IDs across a partial add or a crash before DELETE.
  const current = rows.filter((row) => telegramFresh(row.recipe, row.payload));
  if (current.length)
    await getTelegramQueue().addBulk(
      current.map((row) => ({
        name: row.recipe as RecipeNames,
        data: row.payload as RecipeMetadata[RecipeNames],
        opts: { jobId: row.job_id },
      })),
    );
  await db.delete(telegramOutbox).where(
    inArray(
      telegramOutbox.job_id,
      rows.map((row) => row.job_id),
    ),
  );
  logger.info(
    {
      dispatched: current.length,
      expired: rows.length - current.length,
      jobIds: rows.slice(0, 50).map((row) => row.job_id),
    },
    'Dispatched outbox notifications to TelegramQueue',
  );
}
