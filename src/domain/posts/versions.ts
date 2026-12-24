import type { NewPost, NewPostVersion, PostVersion } from '##/platform/db/types';

import { load } from 'cheerio';
import { addMinutes, format, subDays } from 'date-fns';
import { and, desc, eq, gte, isNotNull, sql } from 'drizzle-orm';

import { db } from '##/platform/db/client';
import { posts, postsVersions } from '##/platform/db/schema';
import logger from '##/platform/logger';
import { addForumScraperJob, getForumScraperQueue } from '##/platform/queues/forum-scraper';

import { getPost } from './posts';

export const RESCRAPE_DELAY_MINUTES = [5, 30, 60 * 24 * 7] as const;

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
      .where(and(eq(posts.topic_id, topicId), gte(posts.date, subDays(new Date(), 8))));
    const result = await tx.execute<PostVersion>(sql`
      INSERT INTO posts_versions (post_id, deleted, checked)
      SELECT p.post_id, true, true FROM posts p
      WHERE p.topic_id = ${topicId}
        AND NOT EXISTS (
          SELECT 1 FROM posts_versions v WHERE v.post_id = p.post_id AND v.deleted
        )
      RETURNING *
    `);
    return { ids: rows.map((row) => row.post_id), inserted: result.rows };
  });

  await cancelScheduledPostRescrapes(ids);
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

function rescrapeJobId(postId: number, minutes: number) {
  return `rescrape-${postId}-${minutes}m`;
}

export async function enqueuePostRescrape(
  postId: number,
  topicId: number,
  minutes: number,
  dueAt: number,
) {
  await addForumScraperJob('scrapePostForChanges', { post_id: postId, topic_id: topicId }, false, {
    jobId: rescrapeJobId(postId, minutes),
    delay: Math.max(0, dueAt - Date.now()),
  });
}

export async function schedulePostRescrapes(postId: number, topicId: number, from = new Date()) {
  await Promise.all(
    RESCRAPE_DELAY_MINUTES.map((minutes) =>
      enqueuePostRescrape(postId, topicId, minutes, addMinutes(from, minutes).getTime()),
    ),
  );
}

export async function cancelScheduledPostRescrapes(postIds: number[]) {
  if (!postIds.length) return;
  const queue = getForumScraperQueue();
  for (const postId of postIds) {
    await Promise.all(
      RESCRAPE_DELAY_MINUTES.map(async (minutes) => {
        const jobId = rescrapeJobId(postId, minutes);
        try {
          const job = await queue.getJob(jobId);
          if (!job) return;
          const state = await job.getState();
          if (state === 'delayed' || state === 'waiting') await job.remove();
        } catch (error) {
          // A worker can claim the job after getState. Deletion is already durable.
          logger.warn({ error, jobId }, 'Could not cancel scheduled post rescrape');
        }
      }),
    );
  }
}
