import type { estypes } from '@elastic/elasticsearch';
import type { Post } from '##/platform/db/types';

import { retentionLive } from '##/domain/posts/retention';
import { getCensorJSON } from '##/platform/forum/censor-cache';

import { getElasticClient } from './client';

export interface PostFromES {
  post_id: number;
  topic_id: number;
  author: string;
  author_uid: number;
  latest?: { title: string; content: string };
  deleted_at?: string | null;
  has_latest_override?: boolean;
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
  scope?: 'any' | 'original' | 'latest';
  status?: 'all' | 'active' | 'deleted';
  only_original?: string;
  only_deleted?: string;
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

export function hiddenPosts(): estypes.QueryDslQueryContainer[] {
  const rules = getCensorJSON();
  if (retentionLive() && (!Array.isArray(rules.postIds) || !Array.isArray(rules.topicIds)))
    return [{ match_all: {} }];
  return [
    { terms: { post_id: rules.postIds ?? [] } },
    { terms: { topic_id: rules.topicIds ?? [] } },
  ];
}

export function versionScope(conditions: FindPostsESConditions) {
  return conditions.scope ?? (conditions.only_original === 'true' ? 'original' : 'any');
}

export async function findPostsByTopicIdES(
  topicId: number,
): Promise<estypes.SearchResponse<PostFromES>> {
  return getElasticClient().search<PostFromES>({
    index: 'posts',
    track_total_hits: true,
    query: {
      bool: { must: [{ match: { topic_id: topicId } }], must_not: hiddenPosts() },
    },
    sort: [{ date: { order: 'desc' } }],
  });
}

// Split only at spaces outside phrases and groups. Leave escaped operators intact.
function splitExclusions(text: string) {
  const included: string[] = [];
  const excluded: string[] = [];
  let quoted = false;
  let depth = 0;
  let start = 0;
  for (let i = 0; i <= text.length; i++) {
    const char = text[i];
    if (char === '\\' && i + 1 < text.length) {
      i++;
      continue;
    }
    if (char === '"') quoted = !quoted;
    if (!quoted && char === '(') depth++;
    if (!quoted && char === ')') depth = Math.max(0, depth - 1);
    if (i < text.length && (quoted || depth || !/\s/.test(char))) continue;

    const token = text.slice(start, i);
    if (token.startsWith('-') && token.length > 1) excluded.push(token.slice(1));
    else if (token) included.push(token);
    start = i + 1;
  }
  return { included: included.join(' '), excluded: excluded.join(' ') };
}

export async function postSearchQuery(
  conditions: FindPostsESConditions,
  resolveChildBoardIds?: (boardId: number) => Promise<number[]>,
): Promise<estypes.QueryDslQueryContainer> {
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

  const scope = versionScope(conditions);
  const predicates = (prefix: string) => {
    const parts: estypes.QueryDslQueryContainer[] = [];
    for (const [field, text] of Object.entries({ content, title })) {
      if (!text) continue;
      const { included, excluded } =
        retentionLive() && scope === 'any'
          ? splitExclusions(text)
          : { included: text, excluded: '' };
      if (excluded)
        mustNot.push({
          simple_query_string: {
            fields: [prefix + field],
            query: excluded,
            default_operator: 'OR',
          },
        });
      if (included)
        parts.push({
          simple_query_string: {
            fields: [prefix + field],
            query: included,
            default_operator: 'AND',
          },
        });
    }
    return parts;
  };
  if (retentionLive()) {
    const status = conditions.status ?? (conditions.only_deleted === 'true' ? 'deleted' : 'all');
    const override = { term: { has_latest_override: true } };
    const branches: estypes.QueryDslQueryContainer[] = [
      {
        bool: {
          _name: 'original',
          must: predicates(''),
          must_not: scope === 'latest' ? [override] : [],
        },
      },
    ];
    if (scope !== 'original')
      branches.push({ bool: { _name: 'latest', filter: [override], must: predicates('latest.') } });
    must.push({ bool: { should: branches, minimum_should_match: 1 } });
    if (status === 'deleted') must.push({ exists: { field: 'deleted_at' } });
    if (status === 'active') mustNot.push({ exists: { field: 'deleted_at' } });
  } else must.push(...predicates(''));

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

  mustNot.push(...hiddenPosts());

  return { bool: { must, must_not: mustNot } };
}

export async function findPostsES(
  conditions: FindPostsESConditions,
  resolveChildBoardIds?: (boardId: number) => Promise<number[]>,
): Promise<estypes.SearchResponse<PostFromES>> {
  const { order, limit } = conditions;
  const normalizedOrder = order?.toLowerCase() === 'asc' ? 'asc' : 'desc';

  return getElasticClient().search<PostFromES>({
    index: 'posts',
    track_total_hits: true,
    size: limit,
    query: await postSearchQuery(conditions, resolveChildBoardIds),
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
    deleted_at?: Date | null;
  }>
> {
  const results = await getElasticClient().search<Post & Pick<PostFromES, 'latest'>>({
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
        must_not: hiddenPosts(),
      },
    },
    sort: [{ date: { order: 'desc' } }],
  });

  return results.hits.hits.map((post) => {
    const postData = retentionLive() ? { ...post._source, ...post._source.latest } : post._source;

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
      ...(retentionLive() ? { deleted_at: postData.deleted_at ?? null } : {}),
    };
  });
}
