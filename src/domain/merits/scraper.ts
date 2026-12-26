import type { CheerioAPI } from 'cheerio';
import type { Element } from 'domhandler';
import type { Merit, NewMerit } from '##/platform/db/types';

import { load } from 'cheerio';
import { isValid } from 'date-fns';

import { findOnePostByPostId, savePost } from '##/domain/posts/posts';
import { scrapePost } from '##/domain/posts/scraper/post-scraper';
import { findTopicByTopicId, saveTopic } from '##/domain/posts/topics';
import { db } from '##/platform/db/client';
import { postsLatest } from '##/platform/db/schema';
import { eq } from 'drizzle-orm';
import { retentionLive } from '##/domain/posts/retention';
import { findLatestPostVersionWithTitle } from '##/domain/posts/versions';
import { cache } from '##/platform/cache/cache';
import { getAuthenticatedPage } from '##/platform/forum/login';
import { processScrapeBatch } from '##/platform/forum/batch';
import { extractForumDate, isValidPostgresInt } from '##/platform/forum/utils';
import logger from '##/platform/logger';
import { addForumScraperJob, getForumScraperQueue } from '##/platform/queues/forum-scraper';

import { findMerit, saveMerit } from './merits';

const RECENT_MERITS_URL = 'index.php?action=merit;stats=recent';

type MeritWithScrapedPostTitle = NewMerit & { scrapedPostTitle?: string };

function extractCurrentDate($: CheerioAPI): Date {
  const forumDate = extractForumDate($);
  if (!forumDate) {
    throw new Error('[merit-scraper] Failed to extract forum date from page');
  }
  return forumDate;
}

export function getMeritKey(
  merit: Pick<NewMerit, 'post_id' | 'sender_uid' | 'date' | 'amount'>,
): string {
  return `merit:${merit.post_id}:${merit.sender_uid}:${new Date(merit.date).getTime()}:${merit.amount}`;
}

async function parseRecentMeritElement(
  recentMeritElement: Element,
  currentDate: Date,
): Promise<MeritWithScrapedPostTitle> {
  const $ = load(recentMeritElement);
  const html = $.html();

  const amount = Number(html.match(/: (\d*) from/)?.[1]);
  const sender = html.match(/">(.*)<\/a> for/)?.[1] ?? '';
  const senderUid = Number(html.match(/u=(\d*)"/)?.[1]);

  const meritPostTitle = $('a:last-child').text().trim();

  const today = `${currentDate.getUTCFullYear()}/${currentDate.getUTCMonth() + 1}/${currentDate.getUTCDate()}`;
  const withFixedDate = html.replace('<b>Today</b> at', today);
  const date = new Date(withFixedDate.match(/>(.*): \d* from <a/i)?.[1] ?? '');

  const postId = Number(html.match(/#msg(\d*)/)?.[1]);
  const topicId = Number(html.match(/topic=(\d*)/)?.[1]);

  if (
    !sender ||
    !isValid(date) ||
    ![postId, topicId, amount, senderUid].every((value) => isValidPostgresInt(value) && value > 0)
  ) {
    throw new Error('Invalid recent merit row');
  }
  let post = await findOnePostByPostId(postId);

  if (!post) {
    const result = await addForumScraperJob(
      'scrapePost',
      { post_id: postId, topic_id: topicId },
      true,
      // This row blocks the merit poll. Run it ahead of queued background rescrapes.
      { lifo: true },
    );

    if (result.post) {
      post = retentionLive() ? await findOnePostByPostId(postId) : await savePost(result.post);
    }

    if (result.topic && !retentionLive()) {
      const topicExists = await findTopicByTopicId(result.topic.topic_id);
      if (!topicExists && result.pagePosts.length > 0) {
        const topicPostExists = await findOnePostByPostId(result.topic.post_id);
        if (!topicPostExists) {
          await savePost(result.pagePosts[0]);
        }
        await saveTopic(result.topic);
      }
    }
  }

  if (!post) throw new Error(`Missing merit post ${postId}`);

  const merit: MeritWithScrapedPostTitle = {
    amount,
    sender,
    sender_uid: senderUid,
    receiver: post.author,
    receiver_uid: post.author_uid,
    date,
    post_id: postId,
    topic_id: topicId,
    checked: false,
  };

  const currentTitle = retentionLive()
    ? (await db.query.postsLatest.findFirst({ where: eq(postsLatest.post_id, postId) }))?.title
    : (await findLatestPostVersionWithTitle(postId))?.new_title;
  if ((currentTitle ?? post.title) !== meritPostTitle) {
    const scrapePostForChangesJobId = `scrapePostForChanges-${postId}`;
    const alreadyHasJob = await getForumScraperQueue().getJob(scrapePostForChangesJobId);

    if (!alreadyHasJob) {
      logger.debug(
        { post, meritPostTitle },
        'Merit post title mismatch with archived post title, scheduling version rescrape for post',
      );
      await addForumScraperJob(
        'scrapePostForChanges',
        { post_id: postId, topic_id: topicId },
        false,
        {
          jobId: scrapePostForChangesJobId,
        },
      );
    }

    merit.scrapedPostTitle = meritPostTitle;
  }

  return merit;
}

async function processMerit(merit: MeritWithScrapedPostTitle): Promise<Merit | undefined> {
  const meritKey = getMeritKey(merit);

  const existingMeritOnRedis = await cache.recover<boolean>(meritKey);
  if (existingMeritOnRedis) return undefined;

  const existingMeritOnDb = await findMerit({
    amount: merit.amount,
    sender_uid: merit.sender_uid,
    post_id: merit.post_id,
    date: merit.date,
  });

  if (!existingMeritOnDb) {
    const { scrapedPostTitle, ...meritData } = merit;
    const newMerit = await saveMerit(meritData);

    if (scrapedPostTitle) {
      logger.debug(
        `[merit-scraper] Saved different merit scraped post title ${newMerit.id}: ${scrapedPostTitle}`,
      );
      await cache.save(`meritScrapedPostTitle:${newMerit.id}`, scrapedPostTitle, 'EX', 60 * 60);
    }

    await cache.save(meritKey, true, 'EX', 3600);
    logger.debug(`[merit-scraper] Saved merit ${meritKey}`);
    return newMerit;
  }

  logger.debug(`[merit-scraper] Merit ${meritKey} already exists.`);
  await cache.save(meritKey, true, 'EX', 3600);
  return undefined;
}

export async function scrapeRecentMerits(): Promise<Merit[]> {
  const { $ } = await getAuthenticatedPage(RECENT_MERITS_URL);
  const currentDate = extractCurrentDate($);
  return processScrapeBatch(
    'merits',
    [...$('ul > li')].toReversed(),
    async (element) => {
      return processMerit(await parseRecentMeritElement(element, currentDate));
    },
    process.env.HEARTBEAT_MERITS,
  );
}

export { scrapePost };
