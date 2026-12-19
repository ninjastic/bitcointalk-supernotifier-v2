import { appendRecipient } from '##/platform/db/recipients';
import type { estypes } from '@elastic/elasticsearch';
import type { NewPost, Post } from '##/platform/db/types';
import type { FindPostsESConditions, PostFromES } from '##/platform/elastic/posts-search';

import { sub } from 'date-fns';
import { and, asc, desc, eq, gt, gte, inArray, lt, lte, sql } from 'drizzle-orm';

import { cache } from '##/platform/cache/cache';
import { db } from '##/platform/db/client';
import { posts, topics } from '##/platform/db/schema';
import { getElasticClient } from '##/platform/elastic/client';
import {
  findPostsByTopicIdES,
  findPostsES,
  findPostsFromListES,
} from '##/platform/elastic/posts-search';
import { addForumScraperJob } from '##/platform/queues/forum-scraper';

import { getBoardChildIds, getBoardsByIdMap, getBoardsRaw } from './boards';

export type FindPostsConditions = FindPostsESConditions;

export type PostSummary = Pick<
  Post,
  | 'post_id'
  | 'topic_id'
  | 'title'
  | 'author'
  | 'author_uid'
  | 'content'
  | 'date'
  | 'board_id'
  | 'archive'
>;

function toDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

export async function savePost(data: NewPost): Promise<Post> {
  const [saved] = await db
    .insert(posts)
    .values({ ...data, date: toDate(data.date) })
    .returning();
  return saved;
}

export async function savePostCached(data: NewPost): Promise<Post> {
  const cachedPost = await cache.recover<Post>(`post:${data.post_id}`);
  if (cachedPost) return cachedPost;

  const existing = await findOnePostByPostId(data.post_id);
  if (existing) return existing;

  const saved = await savePost(data);
  await cache.save(`post:${saved.post_id}`, saved, 'EX', 300);
  return saved;
}

export async function updatePost(data: NewPost): Promise<Post | undefined> {
  const normalized: NewPost = { ...data, date: toDate(data.date) };
  const existing = await findOnePostByPostId(normalized.post_id);
  if (existing) {
    const [updated] = await db
      .update(posts)
      .set(normalized)
      .where(eq(posts.post_id, normalized.post_id))
      .returning();
    await cache.save(`post:${normalized.post_id}`, updated, 'EX', 300);
  } else {
    const saved = await savePost(normalized);
    await cache.save(`post:${normalized.post_id}`, saved, 'EX', 300);
  }
  return existing;
}

export async function markPostsChecked(postIds: number[]): Promise<void> {
  if (!postIds.length) return;
  await db.update(posts).set({ checked: true }).where(inArray(posts.post_id, postIds));
}

export async function setPostChecked(postId: number): Promise<void> {
  await db.update(posts).set({ checked: true }).where(eq(posts.post_id, postId));
}

export async function setPostNotified(postId: number, telegramId: string): Promise<void> {
  const [updated] = await db
    .update(posts)
    .set({
      notified: true,
      notified_to: appendRecipient(posts.notified_to, telegramId),
    })
    .where(eq(posts.post_id, postId))
    .returning({ id: posts.id });
  if (!updated) throw new Error(`Post ${postId} not found`);
}

export async function findPostTopic(postId: number) {
  const [row] = await db
    .select({ topic_id: posts.topic_id })
    .from(posts)
    .where(eq(posts.post_id, postId))
    .limit(1);
  return row;
}

export async function findOnePostByPostId(postId: number): Promise<Post | undefined> {
  const rows = await db.select().from(posts).where(eq(posts.post_id, postId)).limit(1);
  return rows[0];
}

export async function findLatestUncheckedPosts(limit?: number): Promise<Post[]> {
  const baseQuery = db
    .select()
    .from(posts)
    .where(
      and(
        eq(posts.checked, false),
        eq(posts.archive, false),
        gte(posts.date, sub(new Date(), { hours: 3 })),
      ),
    )
    .orderBy(desc(posts.post_id));

  return limit !== undefined ? baseQuery.limit(limit) : baseQuery;
}

export async function findPosts(conditions: FindPostsConditions): Promise<PostSummary[]> {
  const {
    author,
    author_uid,
    topic_id,
    last,
    after,
    after_date,
    before_date,
    board,
    limit,
    order,
  } = conditions;

  const predicates = [];
  if (author) {
    predicates.push(eq(sql`lower(${posts.author})`, author.toLowerCase()));
  }
  if (author_uid !== undefined) predicates.push(eq(posts.author_uid, author_uid));
  if (last) predicates.push(lt(posts.post_id, last));
  if (after) predicates.push(gt(posts.post_id, after));
  if (board) predicates.push(eq(posts.board_id, board));
  if (topic_id) predicates.push(eq(posts.topic_id, topic_id));
  if (after_date) predicates.push(gte(posts.date, new Date(after_date)));
  if (before_date) predicates.push(lte(posts.date, new Date(before_date)));

  const orderDir = order?.toUpperCase() === 'ASC' ? asc(posts.post_id) : desc(posts.post_id);

  const query = db
    .select({
      post_id: posts.post_id,
      topic_id: posts.topic_id,
      title: posts.title,
      author: posts.author,
      author_uid: posts.author_uid,
      content: posts.content,
      date: posts.date,
      board_id: posts.board_id,
      archive: posts.archive,
    })
    .from(posts);

  const filtered = predicates.length ? query.where(and(...predicates)) : query;
  const ordered = filtered.orderBy(orderDir);
  return limit !== undefined ? ordered.limit(limit) : ordered;
}

export async function findPostsFromList(postIds: number[]): Promise<Post[]> {
  if (!postIds.length) return [];
  return db.select().from(posts).where(inArray(posts.post_id, postIds));
}

export async function getPost(params: {
  postId: number;
  shouldScrape: boolean;
  shouldCache: boolean;
}): Promise<Post | undefined> {
  const cacheKey = `post:${params.postId}`;

  if (params.shouldCache) {
    const cachedPost = await cache.recover<Post>(cacheKey);
    if (cachedPost) return cachedPost;
  }

  let post = await findOnePostByPostId(params.postId);
  if (post) return post;

  if (params.shouldScrape) {
    const { post: scrapedPost, topic: scrapedTopic } = await addForumScraperJob(
      'scrapePost',
      { post_id: params.postId },
      true,
    );
    if (scrapedPost) {
      post = await savePost(scrapedPost);
    }
    if (scrapedTopic) {
      await db.insert(topics).values(scrapedTopic);
    }
  }

  return post;
}

export async function searchPostsES(
  conditions: FindPostsESConditions,
): Promise<estypes.SearchResponse<PostFromES>> {
  return findPostsES(conditions, getBoardChildIds);
}

export async function getPostsFromListES(idList: number[]) {
  const results = await findPostsFromListES(idList);
  const boardList = await getBoardsRaw();

  return results.map((post) => {
    const boardName = boardList.find((board) => board.board_id === post.board_id)?.name || null;
    return {
      post_id: post.post_id,
      topic_id: post.topic_id,
      author: post.author,
      author_uid: post.author_uid,
      title: post.title,
      content: post.content,
      date: post.date,
      board_id: post.board_id,
      board_name: boardName,
      archive: post.archive,
      created_at: post.created_at,
      updated_at: post.updated_at,
    };
  });
}

export async function getPostsFromTopicIdES(topicId: number) {
  const results = await findPostsByTopicIdES(topicId);

  return results.hits.hits.map((post) => {
    const postData = post._source;
    return {
      post_id: postData.post_id,
      topic_id: postData.topic_id,
      author: postData.author,
      author_uid: postData.author_uid,
      title: postData.title,
      content: postData.content,
      date: postData.date,
      board_id: postData.board_id,
      archive: postData.archive,
      created_at: postData.created_at,
      updated_at: postData.updated_at,
    };
  });
}

export interface BoardCountData {
  total_results: number;
  total_results_with_board?: number;
  boards: Array<{ name: string | null; key: number; count: number }>;
}

export async function getPostsBoards({
  from,
  to,
}: {
  author_uid?: number;
  from: string;
  to: string;
}): Promise<BoardCountData> {
  const cacheKey = `postsBoardsData:${from}:${to}`;
  const cachedData = await cache.recover<BoardCountData>(cacheKey);
  if (cachedData) return cachedData;

  const results = await getElasticClient().search({
    index: 'posts',
    track_total_hits: true,
    size: 1,
    query: {
      bool: {
        must: [{ range: { date: { from, to } } }],
      },
    },
    aggs: {
      posts: { value_count: { field: 'post_id' } },
      boards: { terms: { field: 'board_id', size: 300 } },
    },
  });

  const boardsAgg = results.aggregations.boards as {
    sum_other_doc_count: number;
    buckets: Array<{ key: number; doc_count: number }>;
  };

  const boardsById = await getBoardsByIdMap();
  const mappedBoards = boardsAgg.buckets.map((board) => ({
    name: boardsById.get(Number(board.key))?.name ?? null,
    key: board.key,
    count: board.doc_count,
  }));

  const postsCountWithBoards = mappedBoards.reduce((accum, curr) => accum + curr.count, 0);

  const data: BoardCountData = {
    total_results: (results.hits.total as { value: number }).value,
    total_results_with_board: postsCountWithBoards + boardsAgg.sum_other_doc_count,
    boards: mappedBoards,
  };

  await cache.save(cacheKey, data, 'EX', 180);
  return data;
}

export async function getPostsBoardsPeriodTotal({
  from,
  to,
  limit,
}: {
  from?: string;
  to?: string;
  limit?: number;
}): Promise<BoardCountData> {
  const results = await getElasticClient().search({
    index: 'posts',
    size: 0,
    track_total_hits: true,
    query: {
      bool: {
        must: [{ range: { date: { gte: from, lte: to } } }],
      },
    },
    aggs: {
      posts: { value_count: { field: 'post_id' } },
      boards: { terms: { field: 'board_id', size: limit || 10 } },
    },
  });

  const boardsAgg = results.aggregations.boards as {
    buckets: Array<{ key: number; doc_count: number }>;
  };

  const boardsById = await getBoardsByIdMap();
  const mappedBoards = boardsAgg.buckets.map((board) => ({
    name: boardsById.get(Number(board.key))?.name ?? null,
    key: board.key,
    count: board.doc_count,
  }));

  return {
    total_results: mappedBoards.reduce((accum, curr) => accum + curr.count, 0),
    boards: mappedBoards,
  };
}

export async function getUserPostsData({
  author_uid,
  from,
  to,
}: {
  author_uid: number;
  from: string;
  to: string;
}): Promise<BoardCountData> {
  const cacheKey = `userPostsData:${author_uid}:${from}:${to}`;
  const cachedData = await cache.recover<BoardCountData>(cacheKey);
  if (cachedData) return cachedData;

  const results = await getElasticClient().search({
    index: 'posts',
    track_total_hits: true,
    _source: ['author', 'author_uid'],
    size: 1,
    query: {
      bool: {
        must: [{ match: { author_uid } }, { range: { date: { from, to } } }],
      },
    },
    aggs: {
      posts: { value_count: { field: 'post_id' } },
      boards: { terms: { field: 'board_id' } },
    },
  });

  const boardsAgg = results.aggregations.boards as {
    sum_other_doc_count: number;
    buckets: Array<{ key: number; doc_count: number }>;
  };

  const boardsById = await getBoardsByIdMap();
  const mappedBoards = boardsAgg.buckets.map((board) => ({
    name: boardsById.get(Number(board.key))?.name ?? null,
    key: board.key,
    count: board.doc_count,
  }));

  const postsCountWithBoards = mappedBoards.reduce((accum, curr) => accum + curr.count, 0);

  const data: BoardCountData = {
    total_results: (results.hits.total as { value: number }).value,
    total_results_with_board: postsCountWithBoards + boardsAgg.sum_other_doc_count,
    boards: mappedBoards,
  };

  await cache.save(cacheKey, data, 'EX', 180);
  return data;
}

export async function getUserPostsOnPeriod({
  author_uid,
  from,
  to,
  interval,
}: {
  author_uid: number;
  from: string;
  to: string;
  interval: estypes.AggregationsCalendarInterval;
}): Promise<Array<{ key_as_string: string; key: number; doc_count: number }>> {
  const cacheKey = `userPostsOnPeriod:${author_uid}:${from}-${to}-${interval}`;
  const cachedData =
    await cache.recover<Array<{ key_as_string: string; key: number; doc_count: number }>>(cacheKey);
  if (cachedData) return cachedData;

  const results = await getElasticClient().search({
    index: 'posts',
    _source: ['author', 'author_uid'],
    track_total_hits: true,
    size: 1,
    query: {
      bool: {
        must: [{ match: { author_uid } }, { range: { date: { from, to } } }],
      },
    },
    aggs: {
      posts: { value_count: { field: 'post_id' } },
      date: {
        date_histogram: {
          field: 'date',
          calendar_interval: interval,
          extended_bounds: { min: from, max: to },
        },
      },
    },
  });

  const data = (
    results.aggregations.date as {
      buckets: Array<{ key_as_string: string; key: number; doc_count: number }>;
    }
  ).buckets;

  await cache.save(cacheKey, data, 'EX', 180);
  return data;
}
