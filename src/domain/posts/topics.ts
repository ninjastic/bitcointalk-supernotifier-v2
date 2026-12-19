import type { NewPost, NewTopic, Post, Topic } from '##/platform/db/types';

import { load } from 'cheerio';
import { eq } from 'drizzle-orm';

import { db } from '##/platform/db/client';
import { posts, topics } from '##/platform/db/schema';

export type TopicWithPost = Topic & { post: Post };

export async function saveTopic(data: NewTopic): Promise<Topic> {
  const [saved] = await db.insert(topics).values(data).returning();
  return saved;
}

export async function findTopicByTopicId(topicId: number): Promise<Topic | undefined> {
  const rows = await db.select().from(topics).where(eq(topics.topic_id, topicId)).limit(1);
  return rows[0];
}

export async function findPendingTopics(): Promise<TopicWithPost[]> {
  const rows = await db
    .select({
      topic: topics,
      post: posts,
    })
    .from(topics)
    .innerJoin(posts, eq(topics.post_id, posts.post_id))
    .where(eq(topics.notification_pending, true))
    .orderBy(topics.topic_id)
    .limit(500);

  return rows.map((row) => ({ ...row.topic, post: row.post }));
}

export function parseTopicHtml(html: string, topicId: number): NewPost | null {
  const $ = load(html);
  const postTables = $('#quickModForm > table.bordercolor');

  let parsed: NewPost | null = null;

  $(postTables)
    .find(
      "tbody > tr > td > table > tbody > tr > td > table > tbody > tr:has(td.td_headerandpost td > div[id*='subject'])",
    )
    .toArray()
    .forEach((e) => {
      if (parsed) return;
      const postHeader = $(e).find("td.td_headerandpost td > div[id*='subject'] > a");
      const href = postHeader.attr('href');
      if (!href) return;

      const receiver = $(e).find('td.poster_info > b > a');
      const postIdMatch = href.match(/\d\.msg(\d+)#msg/i);
      if (!postIdMatch) return;

      const post_id = Number(postIdMatch[1]);
      const title = postHeader.text().trim();
      const author = receiver.html() ?? 'Guest';
      const authorUrl = receiver.attr('href');
      const author_uid = authorUrl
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

      const content = $(e).find('td.td_headerandpost div.post').html() ?? '';

      const d = new Date();
      const today = `${d.getUTCFullYear()}/${d.getUTCMonth() + 1}/${d.getUTCDate()}`;

      const date = new Date(
        $(e)
          .find('td.td_headerandpost > table:nth-child(1) div:nth-child(2)')
          .text()
          .replace('Today at', today)
          .replace(/Last edit:.*/, ''),
      );

      parsed = {
        post_id,
        topic_id: topicId,
        title,
        author,
        author_uid,
        content,
        date,
        boards: [],
        board_id: boardsArray[boardsArray.length - 1] ?? null,
        checked: false,
        notified: false,
        notified_to: [],
      };
    });

  return parsed;
}
