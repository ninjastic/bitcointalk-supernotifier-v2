import type { NewTopic } from '##/platform/db/types';

import { load } from 'cheerio';
import { isValid } from 'date-fns';

import { extractForumDate } from '##/platform/forum/utils';
import logger from '##/platform/logger';

import type { ScrapedPostInput } from '../versions';

export interface ParsedPost {
  success: boolean;
  failedReason: string | null;
  scrapedForumDate?: Date;
  post: ScrapedPostInput | null;
  topic?: NewTopic;
  pagePosts: ScrapedPostInput[];
}

export function parsePostHtml(html: string, postId: number): ParsedPost {
  const $ = load(html);

  const topicNotFound =
    $('#bodyarea > div:nth-child(1) > table > tbody > tr.windowbg > td')?.text()?.trim() ===
    'The topic or board you are looking for appears to be either missing or off limits to you.';

  const topicOffLimit =
    $('#frmLogin > table > tbody > tr.catbg > td')?.text()?.trim() === 'Warning!' &&
    $('form table tr td.windowbg')
      ?.text()
      ?.trim()
      .includes(
        'The topic or board you are looking for appears to be either missing or off limits to you.',
      );

  if (topicNotFound || topicOffLimit) {
    logger.info(`[parsePostHtml] Topic of post ${postId} was not found or is off limit`);
    return {
      success: false,
      post: null,
      pagePosts: [],
      failedReason: 'Topic not found',
    };
  }

  const scrapeDate = extractForumDate($);

  const titleBoard = $('#bodyarea > div > div > b').parent();
  const boardElements = $(titleBoard).find('b');
  const boardsArray: number[] = [];

  $(boardElements).each((boardIndex, board) => {
    const { length } = boardElements;
    const boardUrl = $(board).find('a').attr('href');
    if (!boardUrl?.startsWith('https://bitcointalk.org/index.php?board=')) return;

    if (boardIndex < length - 1 && boardIndex !== 0) {
      const boardId = boardUrl.match(/board=(\d+)/)?.[1];
      if (boardId) boardsArray.push(Number(boardId));
    }
  });

  const isTopicFirstPage =
    $('#bodyarea > table:not(.tborder)')
      .filter((_, el) => $(el).text().includes('Pages'))
      .first()
      .find('tbody > tr > td.middletext > b')
      .first()
      .text() === '1';

  const postsContainer = $('#quickModForm > table.bordercolor');
  const postsElements = $(postsContainer)
    .find(
      "tbody > tr > td > table > tbody > tr > td > table > tbody > tr:has(td.td_headerandpost td > div[id*='subject'])",
    )
    .toArray();

  const pagePosts: ScrapedPostInput[] = postsElements.map((postElement) => {
    const postHeader = $(postElement).find("td.td_headerandpost td > div[id*='subject'] > a");
    const title = postHeader.text().trim();
    const href = postHeader.attr('href') ?? '';
    const pagePostId = Number(href.match(/msg(\d+)/)?.at(1));
    const topicId = Number(href.match(/topic=(\d+)/)?.at(1));

    const authorElement = $(postElement).find('td.poster_info > b > a');
    const author = authorElement.html() ?? 'Guest';
    const authorUrl = authorElement.attr('href');
    const authorUid = authorUrl
      ? Number(authorUrl.replace('https://bitcointalk.org/index.php?action=profile;u=', ''))
      : -1;

    const content = $(postElement).find('td.td_headerandpost div.post').html();
    if (content === null || !Number.isInteger(pagePostId) || !Number.isInteger(topicId) || !title) {
      throw new Error('Malformed post on topic page');
    }

    const d = scrapeDate ?? new Date();
    const today = `${d.getUTCFullYear()}/${d.getUTCMonth() + 1}/${d.getUTCDate()}`;

    const date = new Date(
      $(postElement)
        .find('td.td_headerandpost > table:nth-child(1) div:nth-child(2)')
        .text()
        .replace('Today at', today)
        .replace(/Last edit:.*/, ''),
    );

    const editedDateTitle = $(postElement).find('span.edited').attr('title');
    const editedDate = editedDateTitle
      ? new Date(
          editedDateTitle
            .replace('Today at', today)
            .replace(/Last edit:.*/, '')
            .trim(),
        )
      : null;

    return {
      post_id: pagePostId,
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
      edited: editedDate && isValid(editedDate) ? editedDate : null,
    };
  });

  let topic: NewTopic | undefined;
  if (isTopicFirstPage && pagePosts[0]) {
    topic = {
      post_id: pagePosts[0].post_id,
      topic_id: pagePosts[0].topic_id,
    };
  }

  const targetPost = pagePosts.find((post) => post.post_id === postId) ?? null;

  return {
    success: true,
    post: targetPost,
    pagePosts,
    topic,
    failedReason: null,
    scrapedForumDate: scrapeDate,
  };
}

export default parsePostHtml;
