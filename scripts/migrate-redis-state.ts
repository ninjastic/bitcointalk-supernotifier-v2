// Run after db:migrate with the old writers and scraper workers stopped.
// Repeat with --cleanup before restarting services to retire migrated keys.
import 'dotenv/config';
import { eq } from 'drizzle-orm';
import { enqueuePostRescrape, RESCRAPE_DELAY_MINUTES } from '##/domain/posts/versions';
import { closeCache, getRedisClient, cache } from '##/platform/cache/cache';
import { db, closeDatabase } from '##/platform/db/client';
import { users, posts } from '##/platform/db/schema';
import { addForumScraperJob, getForumScraperQueue } from '##/platform/queues/forum-scraper';

const cleanup = process.argv.includes('--cleanup');
const redis = getRedisClient();

async function readLegacyValue<T>(key: string) {
  try {
    return await cache.recover<T>(key);
  } catch (error) {
    // Malformed legacy values stay in Redis for inspection. Connection failures must stop cleanup.
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

async function* scanBatches(pattern: string) {
  let cursor = '0';
  do {
    const [next, keys] = await redis.scan(cursor, 'MATCH', pattern, 'COUNT', 500);
    cursor = next;
    if (keys.length) yield keys;
  } while (cursor !== '0');
}

async function* scan(pattern: string) {
  for await (const batch of scanBatches(pattern)) yield* batch;
}

async function migratePreference(key: string) {
  const match = /^(-?\d+):(postLength|minTrackedBoardAuthorPostCount)$/.exec(key);
  if (!match || !Number.isSafeInteger(Number(match[1]))) return false;
  const value = await readLegacyValue<number>(key);
  const length = match[2] === 'postLength';
  if (
    !Number.isInteger(value) ||
    value === null ||
    value < 0 ||
    value > (length ? 1000 : 2147483647)
  )
    return false;
  const rows = await db
    .update(users)
    .set({
      ...(length ? { post_length: value } : { min_tracked_board_posts: value }),
      updated_at: users.updated_at,
    })
    .where(eq(users.telegram_id, match[1]))
    .returning({ id: users.id });
  return rows.length === 1;
}

async function migrateSchedule(key: string) {
  const schedule = await readLegacyValue<{ post_id: number; time: number; topic_id?: number }>(key);
  if (
    !schedule ||
    !Number.isSafeInteger(schedule.post_id) ||
    schedule.post_id <= 0 ||
    schedule.post_id > 2147483647 ||
    !Number.isSafeInteger(schedule.time) ||
    key !== `rescrapePost:${schedule.post_id}:${schedule.time}`
  )
    return false;
  const [post] = await db
    .select({ date: posts.date, created: posts.created_at, topic: posts.topic_id })
    .from(posts)
    .where(eq(posts.post_id, schedule.post_id));
  if (!post) return false;
  // Older writers scheduled from scrape time and omitted topic_id. Keep the exact due time.
  const origin = schedule.topic_id == null ? post.created : post.date;
  const elapsed = (schedule.time - origin.getTime()) / 60000;
  const minutes = RESCRAPE_DELAY_MINUTES.reduce((best, delay) =>
    Math.abs(delay - elapsed) < Math.abs(best - elapsed) ? delay : best,
  );
  if (elapsed > 0 && Math.abs(minutes - elapsed) <= 10) {
    await enqueuePostRescrape(schedule.post_id, post.topic, minutes, schedule.time);
  } else {
    // Preserve ambiguous schedules separately rather than collapsing two into one bucket.
    await addForumScraperJob(
      'scrapePostForChanges',
      { post_id: schedule.post_id, topic_id: post.topic },
      false,
      {
        jobId: `rescrape-${schedule.post_id}-legacy-${schedule.time}`,
        delay: Math.max(0, schedule.time - Date.now()),
      },
    );
  }
  return true;
}

async function main() {
  try {
    let migrated = 0,
      skipped = 0;
    for (const pattern of ['*:postLength', '*:minTrackedBoardAuthorPostCount', 'rescrapePost:*']) {
      for await (const key of scan(pattern)) {
        const ok = key.startsWith('rescrapePost:')
          ? await migrateSchedule(key)
          : await migratePreference(key);
        if (!ok) {
          skipped++;
          continue;
        }
        migrated++;
        if (cleanup) await redis.del(key);
      }
    }
    if (cleanup) {
      for (const pattern of [
        'trackedPhrases:v3*',
        'advancedMatches:*',
        'trackedTopics:*',
        'ignoredTopics:*',
        'ignoredUsers:*',
        'lastPostRescrapedDate:*',
      ]) {
        for await (const batch of scanBatches(pattern)) {
          for (let i = 0; i < batch.length; i += 500) {
            await redis.unlink(...batch.slice(i, i + 500));
          }
        }
      }
    }
    console.log({ migrated, skipped, cleanup });
  } finally {
    await Promise.all([closeDatabase(), closeCache(), getForumScraperQueue().close()]);
  }
}
void main();
