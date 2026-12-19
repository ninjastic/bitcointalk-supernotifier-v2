import { appendRecipient } from '##/platform/db/recipients';
import type { estypes } from '@elastic/elasticsearch';
import type { NewPostHistory, Post, PostHistory } from '##/platform/db/types';

import { sub } from 'date-fns';
import { and, desc, eq, gte } from 'drizzle-orm';

import { db } from '##/platform/db/client';
import { postsHistory } from '##/platform/db/schema';
import { getElasticClient } from '##/platform/elastic/client';

import { getBoardChildIds } from './boards';

export type PostHistoryWithPost = PostHistory & { post: Post };

export interface FindAllPostsHistoryConditions {
  author?: string;
  topic_id?: number;
  deleted?: boolean;
  board?: number;
  after_date?: string;
  before_date?: string;
  last?: string;
  limit?: number;
}

export async function savePostHistory(data: NewPostHistory): Promise<PostHistory> {
  const [saved] = await db
    .insert(postsHistory)
    .values({ ...data, date: data.date instanceof Date ? data.date : new Date(data.date) })
    .returning();
  return saved;
}

export async function findOnePostHistory({
  post_id,
  version,
}: {
  post_id: number;
  version: number;
}): Promise<PostHistory | undefined> {
  const rows = await db
    .select()
    .from(postsHistory)
    .where(and(eq(postsHistory.post_id, post_id), eq(postsHistory.version, version)))
    .limit(1);
  return rows[0];
}

export async function findLatestUncheckedPostsHistory(
  limit?: number,
): Promise<PostHistoryWithPost[]> {
  const rows = await db.query.postsHistory.findMany({
    where: and(
      eq(postsHistory.checked, false),
      eq(postsHistory.deleted, false),
      gte(postsHistory.date, sub(new Date(), { hours: 3 })),
    ),
    orderBy: [desc(postsHistory.post_id)],
    with: { post: true },
    limit,
  });
  return rows as PostHistoryWithPost[];
}

export async function setPostHistoryChecked(postId: number, version: number): Promise<void> {
  await db
    .update(postsHistory)
    .set({ checked: true })
    .where(and(eq(postsHistory.post_id, postId), eq(postsHistory.version, version)));
}

export async function setPostHistoryNotified(postId: number, telegramId: string): Promise<void> {
  const existing = await findOnePostHistory({ post_id: postId, version: 1 });
  if (!existing) {
    throw new Error(`Post history for post ${postId} v1 not found`);
  }

  await db
    .update(postsHistory)
    .set({
      notified: true,
      notified_to: appendRecipient(postsHistory.notified_to, telegramId),
    })
    .where(eq(postsHistory.id, existing.id));
}

export async function findAllPostsHistoryES(conditions: FindAllPostsHistoryConditions): Promise<{
  total_results: number;
  posts_history: Array<{
    post_id: number;
    title: string;
    content: string;
    date: Date;
    board_id: number | null;
    deleted: boolean;
    created_at: Date;
    updated_at: Date;
  }>;
}> {
  const { author, topic_id, deleted, board, after_date, before_date, last, limit } = conditions;
  const must: estypes.QueryDslQueryContainer[] = [];

  if (author) {
    must.push({
      term: {
        'author.keyword': {
          value: author,
          case_insensitive: true,
        },
      },
    });
  }

  if (deleted) {
    must.push({ match: { deleted } });
  }

  if (topic_id) {
    must.push({ match: { topic_id } });
  }

  if (last) {
    must.push({ range: { created_at: { lt: last } } });
  }

  if (after_date || before_date) {
    must.push({ range: { date: { gte: after_date || undefined, lte: before_date || undefined } } });
  }

  if (board) {
    const boardsIdList = await getBoardChildIds(board);
    must.push({ terms: { board_id: boardsIdList } });
  }

  const results = await getElasticClient().search<PostHistory>({
    index: 'posts_history',
    track_total_hits: true,
    size: Math.min(limit || 20, 200),
    query: { bool: { must } },
    sort: [{ date: { order: 'desc' } }],
  });

  return {
    total_results: (results.hits.total as { value: number }).value,
    posts_history: results.hits.hits.map((post) => {
      const postData = post._source;
      return {
        post_id: postData.post_id,
        title: postData.title,
        content: postData.content,
        date: postData.date,
        board_id: postData.board_id,
        deleted: postData.deleted,
        created_at: postData.created_at,
        updated_at: postData.updated_at,
      };
    }),
  };
}
