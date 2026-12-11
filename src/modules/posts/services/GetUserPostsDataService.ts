import { container } from 'tsyringe';

import GetCacheService from '##/platform/cache/providers/services/GetCacheService';
import SaveCacheService from '##/platform/cache/providers/services/SaveCacheService';
import esClient from '##/platform/elasticsearch/client';

import { getBoardsByIdMap } from './boardsCache';

interface Params {
  author_uid: number;
  from: string;
  to: string;
}

interface Board {
  name: string;
  key: number;
  count: number;
}

interface Data {
  total_results: number;
  total_results_with_board: number;
  boards: Board[];
}

export default class GetUserPostsDataService {
  public async execute({ author_uid, from, to }: Params): Promise<Data> {
    const getCache = container.resolve(GetCacheService);
    const saveCache = container.resolve(SaveCacheService);

    const cachedData = await getCache.execute<Data>(`userPostsData:${author_uid}:${from}:${to}`);

    if (cachedData) {
      return cachedData;
    }

    const results = await esClient.search({
      index: 'posts',
      track_total_hits: true,
      _source: ['author', 'author_uid'],
      size: 1,
      query: {
        bool: {
          must: [
            {
              match: {
                author_uid,
              },
            },
            {
              range: {
                date: {
                  from,
                  to,
                },
              },
            },
          ],
        },
      },
      aggs: {
        posts: {
          value_count: {
            field: 'post_id',
          },
        },
        boards: {
          terms: {
            field: 'board_id',
          },
        },
      },
    });

    const boardsData = (results.aggregations.boards as any).buckets;

    const boardsById = await getBoardsByIdMap();
    const boards = boardsData.map((board) => ({
      name: boardsById.get(Number(board.key))?.name ?? null,
      key: board.key,
      count: board.doc_count,
    }));

    const organized = {
      hits: results.hits,
      aggregations: {
        boards: {
          sum_other_doc_count: (results.aggregations.boards as any).sum_other_doc_count,
          buckets: boards,
        },
      },
    };

    const posts_count_with_boards = organized.aggregations.boards.buckets.reduce(
      (accum: number, curr: { count: number }) => accum + curr.count,
      0,
    );

    const data = {
      total_results: (organized.hits.total as { value: number }).value,
      total_results_with_board:
        posts_count_with_boards + organized.aggregations.boards.sum_other_doc_count,
      boards: organized.aggregations.boards.buckets,
    } as unknown as Data;

    await saveCache.execute(`userPostsData:${author_uid}:${from}:${to}`, data, 'EX', 180);

    return data;
  }
}
