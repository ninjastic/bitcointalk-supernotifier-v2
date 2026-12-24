import type { NewPost, NewPostVersion, PostVersion } from '##/platform/db/types';

import { load } from 'cheerio';
import { addMinutes, format, isBefore } from 'date-fns';
import { and, desc, eq, isNotNull, sql } from 'drizzle-orm';

import { cache } from '##/platform/cache/cache';
import { db } from '##/platform/db/client';
import { posts, postsVersions } from '##/platform/db/schema';
import logger from '##/platform/logger';
import { addForumScraperJob } from '##/platform/queues/forum-scraper';

import { getPost } from './posts';

export interface RescrapeSchedule {
  time: number;
  post_id: number;
  topic_id?: number;
}

export type ScrapedPostInput = NewPost & { edited?: Date | null };

export function extractImageUrl(url: string): string {
  try {
    const urlObj = new URL(url);
    const imageUrl = urlObj.searchParams.get('u');
    return imageUrl ? decodeURIComponent(imageUrl) : url;
  } catch {
    return url;
  }
}

function normalizePostContent(content: string, date: Date): string {
  const $ = load(content);

  $('.quoteheader').each((_, quoteHeader) => {
    const html = $(quoteHeader).html() ?? '';
    if (html.match(/<b>Today<\/b>/)) {
      const fixedHtml = html.replace(/<b>Today<\/b> at/, format(date, 'LLLL dd, yyyy,'));
      $(quoteHeader).html(fixedHtml);
    }
  });

  $('img.userimg').each((_, el) => {
    const src = $(el).attr('src');
    if (src && src.includes('bitcointalk.org')) {
      const fixedSrc = extractImageUrl(src);
      const proxyBaseUrl = '/api/img?url=';
      if (fixedSrc.startsWith('https://talkimg.com/images/')) {
        $(el).attr('src', fixedSrc);
      } else {
        $(el).attr('src', proxyBaseUrl + fixedSrc);
      }
    }
  });

  return $('body').html() ?? '';
}

export async function savePostVersion(data: NewPostVersion): Promise<PostVersion> {
  const normalized: NewPostVersion = {
    ...data,
    checked: data.checked ?? Boolean(data.deleted || !data.new_content),
    edit_date:
      data.edit_date === null || data.edit_date === undefined
        ? data.edit_date
        : data.edit_date instanceof Date
          ? data.edit_date
          : new Date(data.edit_date),
  };
  const [saved] = await db.insert(postsVersions).values(normalized).returning();
  return saved;
}

export async function markTopicPostsDeleted(topicId: number): Promise<PostVersion[]> {
  const { ids, inserted } = await db.transaction(async (tx) => {
    // Serialize simultaneous rescrapes and moderation events for the same topic.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(1, ${topicId})`);
    const rows = await tx
      .select({ post_id: posts.post_id })
      .from(posts)
      .where(eq(posts.topic_id, topicId));
    const result = await tx.execute<PostVersion>(sql`
      INSERT INTO posts_versions (post_id, deleted, checked)
      SELECT p.post_id, true, true FROM posts p
      WHERE p.topic_id = ${topicId}
        AND NOT EXISTS (
          SELECT 1 FROM posts_versions v WHERE v.post_id = p.post_id AND v.deleted
        )
      RETURNING *
    `);
    return { ids: new Set(rows.map((row) => row.post_id)), inserted: result.rows };
  });

  // Scan once for the whole topic, including legacy schedules without a topic ID.
  if (ids.size) {
    const schedules = await cache.recoverByPrefix<RescrapeSchedule>('rescrapePost:*');
    for (const schedule of schedules) {
      if (ids.has(schedule.post_id)) await deleteScheduledPostRescrape(schedule);
    }
  }
  return inserted;
}

export async function findDeletedPostVersion(postId: number): Promise<PostVersion | undefined> {
  const rows = await db
    .select()
    .from(postsVersions)
    .where(and(eq(postsVersions.post_id, postId), eq(postsVersions.deleted, true)))
    .orderBy(desc(postsVersions.created_at))
    .limit(1);
  return rows[0];
}

export async function findLatestPostVersionWithTitle(
  postId: number,
): Promise<PostVersion | undefined> {
  const rows = await db
    .select()
    .from(postsVersions)
    .where(and(eq(postsVersions.post_id, postId), isNotNull(postsVersions.new_title)))
    .orderBy(desc(postsVersions.created_at))
    .limit(1);
  return rows[0];
}

export async function getLatestPostVersion(postId: number): Promise<{
  lastTitle: string | null | undefined;
  lastContent: string | null | undefined;
  deleted: boolean;
}> {
  const rows = await db
    .select({
      new_title: postsVersions.new_title,
      new_content: postsVersions.new_content,
      deleted: postsVersions.deleted,
    })
    .from(postsVersions)
    .where(eq(postsVersions.post_id, postId))
    .orderBy(desc(postsVersions.created_at));

  let lastTitle: string | null | undefined;
  let lastContent: string | null | undefined;
  let deleted = false;

  for (const row of rows) {
    if (row.deleted) deleted = true;
    if (lastTitle === undefined && row.new_title !== null) lastTitle = row.new_title;
    if (lastContent === undefined && row.new_content !== null) lastContent = row.new_content;
    if (deleted && lastTitle !== undefined && lastContent !== undefined) break;
  }

  return { lastTitle, lastContent, deleted };
}

export async function generatePostNewEditedVersion(
  postId: number,
  currentLivePost: ScrapedPostInput,
): Promise<NewPostVersion | null> {
  const latestPostVersionChanges = await getLatestPostVersion(postId);

  if (latestPostVersionChanges.deleted) {
    logger.debug(
      `Skipping scrape post version id ${postId} because post was previously detected as deleted`,
    );
    return null;
  }

  const savedPost = await getPost({ postId, shouldCache: true, shouldScrape: false });

  if (!savedPost) {
    return null;
  }

  const previousTitle = latestPostVersionChanges.lastTitle || savedPost.title;
  const previousContent = latestPostVersionChanges.lastContent || savedPost.content;

  const hasTitleChanged = previousTitle !== currentLivePost.title;
  const hasContentChanged =
    previousContent !== currentLivePost.content &&
    normalizePostContent(previousContent, new Date(savedPost.date)) !==
      normalizePostContent(currentLivePost.content, new Date(savedPost.date));

  if (!hasTitleChanged && !hasContentChanged) {
    return null;
  }

  const newPostVersion: NewPostVersion = {
    post_id: postId,
    edit_date: currentLivePost.edited ?? null,
  };

  if (hasTitleChanged) {
    newPostVersion.new_title = currentLivePost.title;
  }

  if (hasContentChanged) {
    newPostVersion.new_content = currentLivePost.content;
  }

  return newPostVersion;
}

export async function schedulePostRescrape(
  postId: number,
  topicId: number,
  minutes: number,
  from = new Date(),
): Promise<void> {
  const dateUnix = addMinutes(from, minutes).getTime();
  const rescrapeKey = `rescrapePost:${postId}:${dateUnix}`;
  await cache.save(rescrapeKey, {
    time: dateUnix,
    topic_id: topicId,
    post_id: postId,
  });
}

export async function getScheduledPostRescrapes(): Promise<RescrapeSchedule[]> {
  const schedules = await cache.recoverByPrefix<RescrapeSchedule>('rescrapePost:*');
  return schedules.toSorted((a, b) => a.time - b.time);
}

export async function deleteScheduledPostRescrape(schedule: RescrapeSchedule): Promise<void> {
  await cache.invalidate(`rescrapePost:${schedule.post_id}:${schedule.time}`);
}

export async function checkPostRescrapeSchedules(): Promise<void> {
  const schedules = await getScheduledPostRescrapes();

  const dueSchedules = schedules.filter((job) => isBefore(job.time, Date.now()));

  for (const schedule of dueSchedules) {
    const newJob = await addForumScraperJob('scrapePostForChanges', {
      post_id: schedule.post_id,
      topic_id: schedule.topic_id,
    });

    if (newJob) {
      await deleteScheduledPostRescrape(schedule);
    }
  }
}
