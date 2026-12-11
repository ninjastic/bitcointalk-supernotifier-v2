import esClient from '##/platform/elasticsearch/client';

import { getBoardsByIdMap } from './boardsCache';

interface Params {
  from?: string;
  to?: string;
  limit?: number;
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

export default class GetPostsBoardsPeriodTotalService {
  public async execute({ from, to, limit }: Params): Promise<Data> {
    const results = await esClient.search({
      index: 'posts',
      size: 0,
      track_total_hits: true,
      query: {
        bool: {
          must: [
            {
              range: {
                date: {
                  gte: from,
                  lte: to,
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
            size: limit || 10,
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
          buckets: boards,
        },
      },
    };

    const posts_count = organized.aggregations.boards.buckets.reduce(
      (accum: number, curr: { count: number }) => accum + curr.count,
      0,
    );

    const data = {
      total_results: posts_count,
      boards: organized.aggregations.boards.buckets,
    } as unknown as Data;

    return data;
  }
}
