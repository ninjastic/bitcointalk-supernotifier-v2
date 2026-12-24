import { asc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '##/platform/db/client';
import {
  posts,
  postsVersions,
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

// A source may be acknowledged only once all its recipient jobs are durable.
export async function commitNotifications(jobs: PendingNotification[], sources: CheckedSources) {
  await db.transaction(async (tx) => {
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
  await getTelegramQueue().addBulk(
    rows.map((row) => ({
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
    { dispatched: rows.length, jobIds: rows.slice(0, 50).map((row) => row.job_id) },
    'Dispatched outbox notifications to TelegramQueue',
  );
}
