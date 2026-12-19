import type { NewPost, NewTopic } from '##/platform/db/types';

import { load } from 'cheerio';

export interface ParsedTopicPost {
  success: boolean;
  post: NewPost | null;
  failedReason: string | null;
  topic?: NewTopic;
}

export function parseTopicPostOpHtml(html: string): ParsedTopicPost {
  const $ = load(html);
  const postTables = $('#quickModForm > table.bordercolor');

  const postElements = [
    ...$(postTables).find(
      "tbody > tr > td > table > tbody > tr > td > table > tbody > tr:has(td.td_headerandpost td > div[id*='subject'])",
    ),
  ];

  const postElement = postElements.find((candidatePostElement) => {
    const postHeader = $(candidatePostElement).find(
      "td.td_headerandpost td > div[id*='subject'] > a",
    );
    return Boolean(postHeader && postHeader.attr('href'));
  });

  if (!postElement) {
    return { success: false, post: null, failedReason: 'No topic found' };
  }

  const postHeader = $(postElement).find("td.td_headerandpost td > div[id*='subject'] > a");
  const href = postHeader.attr('href') ?? '';

  const postId = Number(href.match(/\d\.msg(\d+)#msg/i)?.[1]);
  const topicId = Number(href.match(/topic=(\d+)/i)?.[1]);

  const authorElement = $(postElement).find('td.poster_info > b > a');
  const title = postHeader.text().trim();
  const author = authorElement.html() ?? 'Guest';
  const authorUrl = authorElement.attr('href');
  const authorUid = authorUrl
    ? Number(authorUrl.replace('https://bitcointalk.org/index.php?action=profile;u=', ''))
    : -1;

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

  const content = $(postElement).find('td.td_headerandpost div.post').html();
  if (content === null || !title || !Number.isInteger(postId) || !Number.isInteger(topicId)) {
    return { success: false, post: null, failedReason: 'Malformed topic opening post' };
  }

  const d = new Date();
  const today = `${d.getUTCFullYear()}/${d.getUTCMonth() + 1}/${d.getUTCDate()}`;

  const date = new Date(
    $(postElement)
      .find('td.td_headerandpost > table:nth-child(1) div:nth-child(2)')
      .text()
      .replace('Today at', today)
      .replace(/Last edit:.*/, ''),
  );

  const post: NewPost = {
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
  };

  const topic: NewTopic = {
    post_id: post.post_id,
    topic_id: post.topic_id,
  };

  return { success: true, post, topic, failedReason: null };
}

export default parseTopicPostOpHtml;
