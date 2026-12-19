import type { CheerioAPI } from 'cheerio';
import type { Element } from 'domhandler';
import type { NewPost, Post, PostVersion, Topic } from '##/platform/db/types';

import { load } from 'cheerio';
import { isValid } from 'date-fns';

import { cache } from '##/platform/cache/cache';
import { getAuthenticatedPage } from '##/platform/forum/login';
import { processScrapeBatch } from '##/platform/forum/batch';
import { db } from '##/platform/db/client';
import { posts, topics } from '##/platform/db/schema';
import { extractForumDate, isValidPostgresInt } from '##/platform/forum/utils';
import logger from '##/platform/logger';
import { addForumScraperJob } from '##/platform/queues/forum-scraper';

import { findOnePostByPostId, findPostTopic } from '../posts';
import { findTopicByTopicId } from '../topics';
import {
  findDeletedPostVersion,
  generatePostNewEditedVersion,
  markTopicPostsDeleted,
  savePostVersion,
  schedulePostRescrape,
} from '../versions';
import type { ParsedPost } from './parse-post-html';
import { parsePostHtml } from './parse-post-html';
import { resolvePostVersion } from './resolve-post-version';
import { parseTopicPostOpHtml } from './parse-topic-post-op-html';

const RECENT_POSTS_URL = 'index.php?action=recent';

interface RecentPostWithFooter {
  postElement: Element;
  footerElement: Element;
}

interface ScrapedRecentPost extends NewPost {
  topicAuthor: string;
  topicReplies: number;
}

export interface ScrapedTopicOpResult {
  success: boolean;
  post: Post | null;
  failedReason: string | null;
  topic?: Topic;
}

function extractCurrentDate($: CheerioAPI): Date {
  const forumDate = extractForumDate($);
  if (!forumDate) {
    throw new Error('[post-scraper] Failed to extract forum date from page');
  }
  return forumDate;
}

function extractPostsWithFooters($: CheerioAPI): RecentPostWithFooter[] {
  const tableBodies = Array.from($('div#bodyarea > table > tbody'));

  return tableBodies.reduce<RecentPostWithFooter[]>((acc, element, index) => {
    const isPostContent = index % 2 === 0;
    const recentPostIndex = Math.floor(index / 2);

    if (!acc[recentPostIndex]) {
      acc[recentPostIndex] = {} as RecentPostWithFooter;
    }

    if (isPostContent) {
      acc[recentPostIndex] = { ...acc[recentPostIndex], postElement: element };
    } else {
      acc[recentPostIndex] = { ...acc[recentPostIndex], footerElement: element };
    }

    return acc;
  }, []);
}

function parseRecentPostElement(
  recentPost: RecentPostWithFooter,
  currentDate: Date,
): ScrapedRecentPost {
  const { postElement, footerElement } = recentPost;
  let $ = load(postElement);

  const postTableBody = $('tbody').first();
  const postCreatorDetails = postTableBody.children('tr:nth-child(2)').first();
  const fullTitleWithBoards = postTableBody.find('td > div:nth-child(2)').first();

  const href = fullTitleWithBoards.find('b > a').attr('href') ?? '';
  const postId = Number(href.match(/#msg(\d*)/)?.[1]);
  const topicId = Number(href.match(/topic=(\d*)/)?.[1]);

  const title = fullTitleWithBoards.find('b > a').text().trim();
  const author = postCreatorDetails
    .find('td.catbg > span.middletext > a:last-child')
    .first()
    .text();
  const topicAuthor = postCreatorDetails
    .find('td.catbg > span.middletext > a:nth-child(1)')
    .first()
    .text();

  if (!topicAuthor) {
    logger.error(
      {
        elementHtml: postCreatorDetails
          .find('td.catbg > span.middletext > a:nth-child(1)')
          .first()
          .html(),
        author,
        postId,
        topicId,
      },
      '[post-scraper] topicAuthor missing in recent post',
    );
  }

  const authorUid = Number(
    postCreatorDetails
      .find('td.catbg > span.middletext > a:last-child')
      .first()
      .attr('href')
      ?.match(/u=(\d*)/)?.[1],
  );

  const content = $('.post').html();
  if (content === null || !title) throw new Error('Missing recent post content or title');

  const today = `${currentDate.getUTCFullYear()}/${currentDate.getUTCMonth() + 1}/${currentDate.getUTCDate()}`;
  const date = new Date(
    $(postElement)
      .find('td.middletext > div:nth-child(3)')
      .text()
      .replace('on: Today at', today)
      .trim(),
  );

  const boardLinks = $(fullTitleWithBoards).find('a');
  const boardsArray: number[] = [];

  for (const [index, board] of Array.from(boardLinks).entries()) {
    const boardUrl = $(board).attr('href');
    if (boardUrl?.startsWith('https://bitcointalk.org/index.php?board=')) {
      if (index < boardLinks.length - 1) {
        const boardId = boardUrl.match(/board=(\d+)/)?.[1];
        if (boardId) boardsArray.push(Number(boardId));
      }
    }
  }

  $ = load(footerElement);

  const topicReplies = Number(
    $('td.maintab_back > a:nth-child(1)')
      .attr('href')
      ?.match(/topic=\d+\.(\d+)/)
      ?.at(1),
  );

  return {
    post_id: postId,
    topic_id: topicId,
    title,
    author,
    author_uid: authorUid,
    content,
    date,
    boards: [],
    board_id: boardsArray[boardsArray.length - 1] ?? null,
    checked: false,
    notified: false,
    notified_to: [],
    topicAuthor,
    topicReplies,
  };
}

async function processRecentPost(scraped: ScrapedRecentPost): Promise<Post | undefined> {
  const scrapedPostKey = `scrapedRecentPost:${scraped.post_id}`;

  if (
    !isValid(scraped.date) ||
    !scraped.author ||
    ![scraped.post_id, scraped.topic_id].every((id) => isValidPostgresInt(id) && id > 0) ||
    !isValidPostgresInt(scraped.author_uid)
  ) {
    throw new Error('Invalid recent post row');
  }
  if (await cache.recover<boolean>(scrapedPostKey)) return;

  const { topicAuthor, topicReplies, ...postData } = scraped;
  const opening = topicAuthor === postData.author && topicReplies === 0;
  const savedPost = await db.transaction(async (tx) => {
    const [inserted] = await tx.insert(posts).values(postData).onConflictDoNothing().returning();
    if (opening) {
      await tx
        .insert(topics)
        .values({ post_id: postData.post_id, topic_id: postData.topic_id })
        .onConflictDoNothing();
    }
    return inserted;
  });

  if (!opening && !(await findTopicByTopicId(postData.topic_id))) {
    await addForumScraperJob('scrapeTopic', { topic_id: postData.topic_id }, false);
  }
  // A retry after a Redis failure must also finish scheduling for an existing row.
  for (const minutes of [5, 30, 60 * 24 * 7]) {
    await schedulePostRescrape(postData.post_id, postData.topic_id, minutes, postData.date);
  }
  await cache.save(scrapedPostKey, true, 'EX', 1800);
  return savedPost;
}

export async function scrapeRecentPosts(): Promise<Post[]> {
  const { $ } = await getAuthenticatedPage(RECENT_POSTS_URL);
  const currentDate = extractCurrentDate($);
  return processScrapeBatch(
    'posts',
    extractPostsWithFooters($),
    async (row) => processRecentPost(parseRecentPostElement(row, currentDate)),
    process.env.HEARTBEAT_POSTS,
  );
}

export async function scrapePost(postId: number, topicId?: number): Promise<ParsedPost> {
  const { html } = await getAuthenticatedPage(`index.php?topic=${topicId ?? '*'}.msg${postId}`, {
    validateStatus: (status) => (status >= 200 && status < 300) || status === 404,
  });

  return parsePostHtml(html, postId);
}

export async function scrapePostVersion(postId: number, topicId?: number): Promise<PostVersion[]> {
  const newPostVersions: PostVersion[] = [];

  const {
    inaccessibleTopicId,
    post: currentPostLiveVersion,
    pagePosts,
    scrapedForumDate,
  } = await resolvePostVersion(postId, scrapePost, findPostTopic, topicId);

  if (inaccessibleTopicId !== undefined) {
    const deleted = await markTopicPostsDeleted(inaccessibleTopicId);
    logger.info(
      { topicId: inaccessibleTopicId, postId, deletedCount: deleted.length },
      '[post-scraper] Marked posts in inaccessible topic as deleted',
    );
    return deleted;
  }

  if (currentPostLiveVersion) {
    const newVersion = await generatePostNewEditedVersion(postId, currentPostLiveVersion);
    if (newVersion) {
      logger.debug(`Post version check id ${postId} - new version created`);
      newPostVersions.push(await savePostVersion(newVersion));
    }
    if (scrapedForumDate && isValid(scrapedForumDate)) {
      await cache.save(`lastPostRescrapedDate:${postId}`, scrapedForumDate.toISOString());
    }
  } else {
    const deletedExists = await findDeletedPostVersion(postId);
    if (deletedExists) {
      logger.debug(`Post version check id ${postId} - post was already deleted`);
      return [];
    }

    newPostVersions.push(
      await savePostVersion({
        post_id: postId,
        deleted: true,
      }),
    );
  }

  const otherLivePosts = pagePosts.filter((post) => post.post_id !== postId);

  for (const post of otherLivePosts) {
    const newVersion = await generatePostNewEditedVersion(post.post_id, post);
    if (newVersion) {
      logger.debug(`Post version check id ${post.post_id} - new version created`);
      newPostVersions.push(await savePostVersion(newVersion));
    }
    if (scrapedForumDate && isValid(scrapedForumDate)) {
      await cache.save(`lastPostRescrapedDate:${post.post_id}`, scrapedForumDate.toISOString());
    }
  }

  return newPostVersions;
}

export async function getLastPostScrapeDate(postId: number): Promise<Date | null> {
  const lastDateString = await cache.recover<string>(`lastPostRescrapedDate:${postId}`);
  return lastDateString ? new Date(lastDateString) : null;
}

export async function scrapeTopicOp(topicId: number): Promise<ScrapedTopicOpResult> {
  const { html } = await getAuthenticatedPage(`index.php?topic=${topicId}`, {
    validateStatus: (status) => (status >= 200 && status < 300) || status === 404,
  });
  const topicPost = parseTopicPostOpHtml(html);

  if (!topicPost.success || !topicPost.post || !topicPost.topic) {
    return { success: false, post: null, failedReason: topicPost.failedReason };
  }

  const { post: opening, topic: discovered } = topicPost;
  if (discovered.topic_id !== topicId) throw new Error(`Unexpected topic for ${topicId}`);
  await db.transaction(async (tx) => {
    await tx.insert(posts).values(opening).onConflictDoNothing();
    await tx.insert(topics).values(discovered).onConflictDoNothing();
  });
  const [post, topic] = await Promise.all([
    findOnePostByPostId(opening.post_id),
    findTopicByTopicId(topicId),
  ]);
  if (!post || !topic) throw new Error(`Could not persist topic ${topicId}`);
  return { success: true, post, topic, failedReason: null };
}
