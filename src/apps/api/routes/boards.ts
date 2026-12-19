import type { estypes } from '@elastic/elasticsearch';
import type { Request, Response } from 'express';

import { addMinutes, endOfHour, startOfHour, sub } from 'date-fns';
import { Router } from 'express';
import Joi from 'joi';

import { getBoardsByIdMap, getBoardsList } from '##/domain/posts/boards';
import { getElasticClient } from '##/platform/elastic/client';
import logger from '##/platform/logger';
import { asyncHandler } from '../middlewares/asyncHandler';

const boardsRouter = Router();

boardsRouter.get(
  '/',
  asyncHandler(async (request: Request, response: Response) => {
    const query = request.query as unknown as { raw?: string };

    const schemaValidation = Joi.object({
      raw: Joi.valid('1', '0', 'true', 'false'),
    });

    try {
      await schemaValidation.validateAsync(query);
    } catch (error) {
      return response.status(400).json({
        result: 'fail',
        message: error.details[0].message,
        data: null,
      });
    }

    const raw = query.raw === '1' || String(query.raw).toLowerCase() === 'true';

    try {
      const data = await getBoardsList(raw);
      return response.json({
        result: 'success',
        message: null,
        data,
      });
    } catch (error) {
      logger.error({ error, controller: 'boards' });
      return response
        .status(500)
        .json({ result: 'fail', message: 'Something went wrong', data: null });
    }
  }),
);

boardsRouter.get(
  '/top',
  asyncHandler(async (request: Request, response: Response) => {
    const date = new Date();
    const dateUTC = addMinutes(date, date.getTimezoneOffset());

    const defaultFrom = startOfHour(sub(dateUTC, { days: 1, hours: 1 })).toISOString();
    const defaultTo = endOfHour(sub(dateUTC, { hours: 1 })).toISOString();

    const schemaValidation = Joi.object({
      from: Joi.string().isoDate().allow('', null),
      to: Joi.string().isoDate().allow('', null),
      interval: Joi.string(),
      limit: Joi.number().allow('', null),
    });

    const query = {
      from: (request.query.from || defaultFrom) as string,
      to: (request.query.to || defaultTo) as string,
      interval: (request.query.interval || '1h') as estypes.AggregationsCalendarInterval,
      limit: Number(request.query.limit) || null,
    };

    try {
      await schemaValidation.validateAsync(query);
    } catch (error) {
      return response.status(400).json({
        result: 'fail',
        message: error.details[0].message,
        data: null,
      });
    }

    try {
      const dataRaw = await getElasticClient().search({
        index: 'posts',
        size: 0,
        track_total_hits: true,
        query: {
          bool: {
            must: [
              {
                range: {
                  date: {
                    gte: query.from,
                    lte: query.to,
                  },
                },
              },
            ],
          },
        },
        aggs: {
          boards: {
            terms: {
              field: 'board_id',
              size: Math.min(query.limit || 10, 20),
            },
            aggs: {
              date: {
                date_histogram: {
                  field: 'date',
                  calendar_interval: query.interval,
                  extended_bounds: {
                    min: query.from,
                    max: query.to,
                  },
                },
              },
            },
          },
        },
      });

      const buckets = (
        dataRaw.aggregations.boards as {
          buckets: Array<{ key: number; date: { buckets: unknown[] } }>;
        }
      ).buckets;

      const boards = await getBoardsList(true);
      const data = buckets.map((board) => ({
        board_name: boards.find((b) => b.board_id === board.key)?.name,
        board_id: board.key,
        timestamps: board.date.buckets,
      }));

      return response.json({
        result: 'success',
        message: null,
        data,
      });
    } catch (error) {
      logger.error({ error, controller: 'boards/top' }, 'Error on ');
      return response
        .status(500)
        .json({ result: 'fail', message: 'Something went wrong', data: null });
    }
  }),
);

boardsRouter.get(
  '/total',
  asyncHandler(async (request: Request, response: Response) => {
    const date = new Date();
    const dateUTC = addMinutes(date, date.getTimezoneOffset());

    const defaultFrom = startOfHour(sub(dateUTC, { days: 1, hours: 1 })).toISOString();
    const defaultTo = endOfHour(sub(dateUTC, { hours: 1 })).toISOString();

    const schemaValidation = Joi.object({
      from: Joi.string().isoDate().allow('', null),
      to: Joi.string().isoDate().allow('', null),
      limit: Joi.number().allow('', null),
    });

    const query = {
      from: (request.query.from || defaultFrom) as string,
      to: (request.query.to || defaultTo) as string,
      limit: Number(request.query.limit) || null,
    };

    try {
      await schemaValidation.validateAsync(query);
    } catch (error) {
      return response.status(400).json({
        result: 'fail',
        message: error.details[0].message,
        data: null,
      });
    }

    try {
      const results = await getElasticClient().search({
        index: 'posts',
        size: 0,
        track_total_hits: true,
        query: {
          bool: {
            must: [
              {
                range: {
                  date: {
                    gte: query.from,
                    lte: query.to,
                  },
                },
              },
            ],
          },
        },
        aggs: {
          posts: { value_count: { field: 'post_id' } },
          boards: {
            terms: {
              field: 'board_id',
              size: query.limit || 10,
            },
          },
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

      return response.json({
        result: 'success',
        message: null,
        data: {
          total_results: mappedBoards.reduce((accum, curr) => accum + curr.count, 0),
          boards: mappedBoards,
        },
      });
    } catch (error) {
      logger.error({ error, controller: 'boards/total' }, 'Error on ');
      return response
        .status(500)
        .json({ result: 'fail', message: 'Something went wrong', data: null });
    }
  }),
);

export default boardsRouter;
