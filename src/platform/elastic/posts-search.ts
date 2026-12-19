import type { estypes } from '@elastic/elasticsearch';
import type { Post } from '##/platform/db/types';

import { getCensorJSON } from '##/platform/forum/censor-cache';

import { getElasticClient } from './client';

export interface PostFromES {
  post_id: number;
  topic_id: number;
  author: string;
  author_uid: number;
  title: string;
  content: string;
  date: string;
  board_id: number;
  board_name?: string;
  archive: boolean;
  created_at: string;
  updated_at: string;
}

export interface FindPostsESConditions {
  author?: string;
  author_uid?: number;
  content?: string;
  title?: string;
  topic_id?: number;
  board?: number;
  child_boards?: string;
  last?: number;
  after?: number;
  after_date?: string;
  before_date?: string;
  limit?: number;
  order?: 'ASC' | 'DESC' | 'asc' | 'desc';
}

export async function findPostsByTopicIdES(
  topicId: number,
): Promise<estypes.SearchResponse<PostFromES>> {
  return getElasticClient().search<PostFromES>({
    index: 'posts',
    track_total_hits: true,
    query: {
      match: {
        topic_id: topicId,
      },
    },
    sort: [{ date: { order: 'desc' } }],
  });
}

export async function findPostsByAuthorES(
  author: string,
  limit: number,
): Promise<estypes.SearchResponse<PostFromES>> {
  const actualLimit = Math.min(limit || 20, 200);
  const censor = getCensorJSON();

  return getElasticClient().search<PostFromES>({
    index: 'posts',
    scroll: '1m',
    size: actualLimit,
    query: {
      bool: {
        must: [
          {
            match: {
              author,
            },
          },
        ],
        must_not: [
          {
            terms: {
              post_id: censor.postIds ?? [],
            },
          },
          {
            terms: {
              topic_id: censor.topicIds ?? [],
            },
          },
        ],
      },
    },
    sort: [{ date: { order: 'desc' } }],
  });
}

export async function findPostsES(
  conditions: FindPostsESConditions,
  resolveChildBoardIds?: (boardId: number) => Promise<number[]>,
): Promise<estypes.SearchResponse<PostFromES>> {
  const {
    author,
    author_uid,
    content,
    title,
    topic_id,
    board,
    child_boards,
    last,
    after,
    after_date,
    before_date,
    limit,
    order,
  } = conditions;

  const must: estypes.QueryDslQueryContainer[] = [];
  const mustNot: estypes.QueryDslQueryContainer[] = [];

  if (author) {
    must.push({
      term: {
        author: {
          value: author,
          case_insensitive: true,
        },
      },
    });
  }

  if (author_uid) {
    must.push({
      match: {
        author_uid,
      },
    });
  }

  if (content) {
    must.push({
      simple_query_string: {
        fields: ['content'],
        query: content,
        default_operator: 'AND',
      },
    });
  }

  if (title) {
    must.push({
      simple_query_string: {
        fields: ['title'],
        query: title,
        default_operator: 'AND',
      },
    });
  }

  if (topic_id) {
    must.push({ match: { topic_id } });
  }

  if (last || after) {
    must.push({
      range: {
        post_id: {
          gt: Number(after) ? after : undefined,
          lt: Number(last) ? last : undefined,
        },
      },
    });
  }

  if (after_date || before_date) {
    must.push({
      range: { date: { gte: after_date || undefined, lte: before_date || undefined } },
    });
  }

  if (board) {
    if (
      child_boards &&
      (child_boards === '1' || child_boards.toLowerCase() === 'true') &&
      resolveChildBoardIds
    ) {
      const boardsIdList = await resolveChildBoardIds(board);
      must.push({ terms: { board_id: boardsIdList } });
    } else {
      must.push({ terms: { board_id: [board] } });
    }
  }

  const censor = getCensorJSON();
  if (censor && censor.postIds) {
    mustNot.push({ terms: { post_id: censor.postIds } });
  }

  if (censor && censor.topicIds) {
    mustNot.push({ terms: { topic_id: censor.topicIds } });
  }

  const normalizedOrder = order?.toLowerCase() === 'asc' ? 'asc' : 'desc';

  return getElasticClient().search<PostFromES>({
    index: 'posts',
    track_total_hits: true,
    size: limit,
    query: {
      bool: {
        must,
        must_not: mustNot,
      },
    },
    sort: [{ date: { order: normalizedOrder } }],
  });
}

export async function findPostsFromListES(ids: number[]): Promise<
  Array<{
    post_id: number;
    topic_id: number;
    author: string;
    author_uid: number;
    title: string;
    content: string;
    date: Date;
    board_id: number | null;
    archive: boolean | null;
    created_at: Date;
    updated_at: Date;
  }>
> {
  const censor = getCensorJSON();

  const results = await getElasticClient().search<Post>({
    index: 'posts',
    track_total_hits: true,
    size: ids.length,
    query: {
      bool: {
        must: [
          {
            terms: {
              post_id: ids,
            },
          },
        ],
        must_not: [
          {
            terms: {
              post_id: censor.postIds ?? [],
            },
          },
          {
            terms: {
              topic_id: censor.topicIds ?? [],
            },
          },
        ],
      },
    },
    sort: [{ date: { order: 'desc' } }],
  });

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
