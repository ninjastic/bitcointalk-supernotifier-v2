import type { CheerioAPI } from 'cheerio';
import type { Element } from 'domhandler';
import type { NewPost, Post, PostVersion, Topic } from '##/platform/db/types';

import { load } from 'cheerio';
import { isValid } from 'date-fns';

import { eq } from 'drizzle-orm';
import { confirmDeletion, observePage, retentionLive } from '../retention';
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
  savePostVersion,
  schedulePostRescrapes,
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
    board_id: boardsArray[boardsArray.length - 1] ?? null,
    checked: false,
    topicAuthor,
    topicReplies,
  };
}

async function processRecentPost(scraped: ScrapedRecentPost, at: Date): Promise<Post | undefined> {
  const scrapedPostKey = `scrapedRecentPost:${scraped.post_id}`;

  if (
    !isValid(scraped.date) ||
    !scraped.author ||
    ![scraped.post_id, scraped.topic_id].every((id) => isValidPostgresInt(id) && id > 0) ||
    !isValidPostgresInt(scraped.author_uid)
  ) {
    throw new Error('Invalid recent post row');
  }
  const cached = await cache.recover<boolean>(scrapedPostKey);
  if (cached && !retentionLive()) return;

  const { topicAuthor, topicReplies, ...postData } = scraped;
  const opening = topicAuthor === postData.author && topicReplies === 0;
  const savedPost = retentionLive()
    ? (
        await observePage([postData], {
          at,
          trigger: 'recent',
          target: postData.post_id,
          opening: opening ? { topic_id: postData.topic_id, post_id: postData.post_id } : undefined,
        })
      )?.discovered[0]
    : await db.transaction(async (tx) => {
        const [inserted] = await tx
          .insert(posts)
          .values(postData)
          .onConflictDoNothing()
          .returning();
        if (opening) {
          await tx
            .insert(topics)
            .values({ post_id: postData.post_id, topic_id: postData.topic_id })
            .onConflictDoNothing();
        }
        return inserted;
      });

  if (cached && !savedPost) return;
  if (!opening && !(await findTopicByTopicId(postData.topic_id))) {
    await addForumScraperJob('scrapeTopic', { topic_id: postData.topic_id }, false);
  }
  // A retry after a Redis failure must also finish scheduling for an existing row.
  await schedulePostRescrapes(postData.post_id, postData.topic_id, postData.date);
  await cache.save(scrapedPostKey, true, 'EX', 1800);
  return savedPost;
}

export async function scrapeRecentPosts(): Promise<Post[]> {
  const { $, observedAt: at } = await getAuthenticatedPage(RECENT_POSTS_URL, {
    postFetch: { trigger: 'recent' },
  });
  const currentDate = extractCurrentDate($);
  return processScrapeBatch(
    'posts',
    extractPostsWithFooters($),
    async (row) => processRecentPost(parseRecentPostElement(row, currentDate), at),
    process.env.HEARTBEAT_POSTS,
  );
}

export async function scrapePost(
  postId: number,
  topicId?: number,
  postFetch: { trigger: string; dueAt?: number; verification?: boolean } = { trigger: 'discovery' },
): Promise<ParsedPost> {
  const { html, observedAt } = await getAuthenticatedPage(
    `index.php?topic=${topicId ?? '*'}.msg${postId}`,
    {
      postFetch,
      validateStatus: (status) => (status >= 200 && status < 300) || status === 404,
    },
  );

  const page = parsePostHtml(html, postId);
  page.observedAt = observedAt;
  if (topicId && page.pagePosts.some((p) => p.topic_id !== topicId))
    throw new Error('Inconclusive rescrape: wrong topic');
  return page;
}

// Used only after the caller has accepted the fetched page for writing.
// In particular a CLI preview or failed archive request must stay read-only.
export async function saveImportedPage(
  page: ParsedPost,
  options: { knownTopic?: number; originals?: ReadonlyMap<number, string> } = {},
) {
  if (
    !page.success ||
    !page.pagePosts.length ||
    !page.observedAt ||
    (!page.post && !options.knownTopic) ||
    (options.knownTopic && page.pagePosts.some((p) => p.topic_id !== options.knownTopic))
  )
    throw new Error('Invalid import page');
  const result = await observePage(page.pagePosts, {
    at: page.observedAt,
    trigger: 'import',
    target: page.post?.post_id,
    originals: options.originals,
    opening: page.topic,
  });
  return result!.discovered;
}

export async function discoverPost(postId: number, topicId?: number) {
  const at = new Date();
  const page = await scrapePost(postId, topicId);
  // A known topic can still yield valid neighbours if the merited reply is gone.
  // A wildcard redirect without the target cannot establish the correct topic.
  if (retentionLive() && page.success && page.pagePosts.length && (page.post || topicId)) {
    await observePage(page.pagePosts, {
      at: page.observedAt ?? at,
      trigger: 'discovery',
      target: page.post?.post_id,
      opening: page.post ? page.topic : undefined,
    });
  }
  return page;
}

export async function scrapePostVersion(
  postId: number,
  topicId?: number,
  dueAt?: number,
  minutes?: number,
): Promise<PostVersion[]> {
  const trigger = minutes ? `deadline-${minutes}` : 'merit';
  if (retentionLive()) {
    const parent = await findOnePostByPostId(postId);
    if (!parent) return [];
    // Manual and imported observations can advance Last seen without
    // checking mentions. A timestamp alone cannot cover an early deadline.
    if (dueAt && parent.deleted_at) return [];
    if (
      minutes === 10080 &&
      dueAt &&
      parent.last_seen_at &&
      parent.last_seen_at.getTime() >= dueAt
    ) {
      logger.info({ trigger, covered: 1 }, 'Deadline already covered');
      return [];
    }
    topicId = parent.topic_id;
  }
  const at = new Date();
  const newPostVersions: PostVersion[] = [];

  const {
    inaccessibleTopicId,
    observedAt,
    post: currentPostLiveVersion,
    pagePosts,
  } = await resolvePostVersion(
    postId,
    (id, topic) => scrapePost(id, topic, { trigger, dueAt }),
    findPostTopic,
    topicId,
  );

  if (inaccessibleTopicId !== undefined)
    throw new Error('Inconclusive rescrape: topic inaccessible');
  if (retentionLive()) {
    await observePage(pagePosts, {
      at: observedAt ?? at,
      trigger,
      target: currentPostLiveVersion ? postId : undefined,
    });
    if (!currentPostLiveVersion) {
      // Independently resolve the message without supplying the topic. An error,
      // inaccessible topic or unrelated redirect is never evidence of deletion.

      const check = await scrapePost(postId, undefined, { trigger, verification: true });
      const verifiedAt = check.observedAt ?? new Date();
      if (
        !check.success ||
        !check.pagePosts.length ||
        check.pagePosts.some((p) => p.topic_id !== topicId)
      )
        throw new Error('Inconclusive rescrape');
      await observePage(check.pagePosts, {
        at: verifiedAt,
        trigger,
        target: check.post ? postId : undefined,
      });
      if (!check.post) await confirmDeletion(eq(posts.post_id, postId), verifiedAt, trigger);
    }
    return [];
  }

  if (currentPostLiveVersion) {
    const newVersion = await generatePostNewEditedVersion(postId, currentPostLiveVersion);
    if (newVersion) {
      logger.debug(`Post version check id ${postId} - new version created`);
      newPostVersions.push(await savePostVersion(newVersion));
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
  }

  return newPostVersions;
}

export async function scrapeTopicOp(
  topicId: number,
  historicalBody?: (id: number) => Promise<string | undefined>,
): Promise<ScrapedTopicOpResult> {
  const { html, observedAt } = await getAuthenticatedPage(`index.php?topic=${topicId}`, {
    postFetch: { trigger: 'topic' },
    validateStatus: (status) => (status >= 200 && status < 300) || status === 404,
  });
  const topicPost = parseTopicPostOpHtml(html);

  if (!topicPost.success || !topicPost.post || !topicPost.topic) {
    return { success: false, post: null, failedReason: topicPost.failedReason };
  }

  const { post: opening, topic: discovered } = topicPost;
  if (discovered.topic_id !== topicId) throw new Error(`Unexpected topic for ${topicId}`);
  if (retentionLive()) {
    const page = parsePostHtml(html, opening.post_id);
    const original = await historicalBody?.(opening.post_id);
    await observePage(page.post ? page.pagePosts : [opening, ...page.pagePosts], {
      originals: original === undefined ? undefined : new Map([[opening.post_id, original]]),
      at: observedAt,
      trigger: historicalBody ? 'import' : 'topic',
      target: opening.post_id,
      opening: discovered,
    });
  } else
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
