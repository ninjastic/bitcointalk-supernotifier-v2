import type { estypes } from '@elastic/elasticsearch';
import type { Request, Response } from 'express';

import bodybuilder from 'bodybuilder';
import { addMinutes, endOfHour, startOfHour, sub } from 'date-fns';
import { Router } from 'express';
import Joi from 'joi';

import { getBoardChildIds, getBoardsList } from '##/domain/posts/boards';
import { cache } from '##/platform/cache/cache';
import { getElasticClient } from '##/platform/elastic/client';
import logger from '##/platform/logger';
import { asyncHandler } from '../middlewares/asyncHandler';

interface MeritDoc {
  post_id: number;
  topic_id: number;
  receiver: string;
  receiver_uid: number;
  sender: string;
  sender_uid: number;
  amount: number;
  title: string;
  date: string;
  board_id: number;
  board_name?: string;
  created_at: string;
  updated_at: string;
  '@timestamp'?: unknown;
  '@version'?: unknown;
}

const meritsRouter = Router();

function applySimpleMeritFilters(
  queryBuilder: bodybuilder.Bodybuilder,
  query: Record<string, unknown>,
) {
  Object.keys(query).forEach((key) => {
    switch (key) {
      case 'receiver':
      case 'sender':
        queryBuilder.addQuery('match_phrase', key, query[key]);
        break;
      case 'after_date':
        queryBuilder.query('range', { date: { gte: query[key] } });
        break;
      case 'before_date':
        queryBuilder.query('range', { date: { lte: query[key] } });
        break;
      case 'board_id':
        queryBuilder.query('terms', key, query[key]);
        break;
      case 'limit':
        break;
      default:
        queryBuilder.addQuery('match', key, query[key]);
        break;
    }
  });
}

meritsRouter.get(
  '/',
  asyncHandler(async (request: Request, response: Response) => {
    const schemaValidation = Joi.object({
      post_id: Joi.number(),
      topic_id: Joi.number(),
      receiver: Joi.string(),
      receiver_uid: Joi.number(),
      sender: Joi.string(),
      sender_uid: Joi.number(),
      amount: Joi.number(),
      board: Joi.number(),
      child_boards: Joi.string().allow('1', '0', 'true', 'false').insensitive(),
      after_date: Joi.string().isoDate(),
      before_date: Joi.string().isoDate(),
      order: Joi.string().allow('asc', 'desc').insensitive(),
      limit: Joi.number(),
    });

    try {
      await schemaValidation.validateAsync(request.query);
    } catch (error) {
      return response.status(400).json({
        result: 'fail',
        message: error.details[0].message,
        data: null,
      });
    }

    try {
      const query = request.query as Record<string, unknown>;
      const queryBuilder = bodybuilder();

      if (query.receiver) {
        queryBuilder.addQuery('match_phrase', 'receiver', query.receiver);
      }
      if (query.sender) {
        queryBuilder.addQuery('match_phrase', 'sender', query.sender);
      }
      if (query.after_date) {
        queryBuilder.query('range', { date: { gte: query.after_date } });
      }
      if (query.before_date) {
        queryBuilder.query('range', { date: { lte: query.before_date } });
      }
      if (query.board) {
        if (query.child_boards === '1' || String(query.child_boards).toLowerCase() === 'true') {
          const boardsIdList = await getBoardChildIds(Number(query.board));
          queryBuilder.query('terms', 'board_id', boardsIdList);
        } else {
          queryBuilder.query('terms', 'board_id', [query.board]);
        }
      }

      ['post_id', 'topic_id', 'receiver_uid', 'sender_uid', 'amount'].forEach((param) => {
        if (query[param]) {
          queryBuilder.addQuery('match', param, query[param]);
        }
      });

      if (query.limit) {
        queryBuilder.size(Math.min(Number(query.limit), 1000));
      }

      queryBuilder.sort('date', (query.order as string) || 'DESC');

      const results = await getElasticClient().search<MeritDoc>({
        index: 'merits',
        track_total_hits: true,
        body: queryBuilder.build(),
      });

      const boards = await getBoardsList(true);
      const merits = results.hits.hits.map((merit) => {
        const boardName = boards.find((board) => board.board_id === merit._source.board_id)?.name;
        const { '@timestamp': _timestamp, '@version': _version, ...source } = merit._source;
        void _timestamp;
        void _version;
        return { ...source, board_name: boardName };
      });

      return response.json({
        result: 'success',
        message: null,
        data: {
          total_results: (results.hits.total as { value: number }).value,
          merits,
        },
      });
    } catch (error) {
      logger.error({ error, controller: 'merits' });
      return response
        .status(500)
        .json({ result: 'fail', message: 'Something went wrong', data: null });
    }
  }),
);

meritsRouter.get(
  '/count',
  asyncHandler(async (request: Request, response: Response) => {
    const date = new Date();
    const dateUTC = addMinutes(date, date.getTimezoneOffset());

    const { from, to, interval } = request.query as {
      from?: string;
      to?: string;
      interval?: string;
    };

    const query = {
      from: from || startOfHour(sub(dateUTC, { days: 1 })).toISOString(),
      to: to || endOfHour(sub(dateUTC, { hours: 1 })).toISOString(),
      interval: (interval || '1h') as estypes.AggregationsCalendarInterval,
    };

    const schemaValidation = Joi.object({
      from: Joi.string().isoDate().allow('', null),
      to: Joi.string().isoDate().allow('', null),
      interval: Joi.string()
        .regex(/^\d{0,3}([mhdwM])$/)
        .allow('', null),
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

    try {
      const cacheKey = `meritsCountPeriod:${query.from}-${query.to}-${query.interval}`;
      const cachedData = await cache.recover(cacheKey);
      if (cachedData) {
        return response.json({
          result: 'success',
          message: null,
          data: cachedData,
        });
      }

      const results = await getElasticClient().search({
        index: 'merits',
        track_total_hits: true,
        size: 0,
        query: { range: { date: { from: query.from, to: query.to } } },
        aggs: {
          merits: { value_count: { field: 'post_id' } },
          date: {
            date_histogram: {
              field: 'date',
              calendar_interval: query.interval,
              extended_bounds: { min: query.from, max: query.to },
            },
            aggs: { count: { sum: { field: 'amount' } } },
          },
          total_sum_merits: { sum_bucket: { buckets_path: 'date.count' } },
        },
      });

      const buckets = (
        results.aggregations.date as {
          buckets: Array<{ key: number; doc_count: number; count: { value: number } }>;
        }
      ).buckets;

      const data = {
        total_transactions: (results.aggregations.merits as { value: number }).value,
        total_sum_merits: (results.aggregations.total_sum_merits as { value: number }).value,
        dates: buckets.map((b) => ({
          key: b.key,
          transactions: b.doc_count,
          total_sum: b.count.value,
        })),
      };

      await cache.save(cacheKey, data, 'EX', 180);

      return response.json({
        result: 'success',
        message: null,
        data,
      });
    } catch (error) {
      logger.error({ error, controller: 'merits/count' });
      return response
        .status(500)
        .json({ result: 'fail', message: 'Something went wrong', data: null });
    }
  }),
);

meritsRouter.get(
  '/fans',
  asyncHandler(async (request: Request, response: Response) => {
    const schemaValidation = Joi.object({
      post_id: Joi.number(),
      topic_id: Joi.number(),
      receiver: Joi.string(),
      receiver_uid: Joi.number(),
      sender: Joi.string(),
      sender_uid: Joi.number(),
      amount: Joi.number(),
      board_id: Joi.number(),
      after_date: Joi.string().isoDate(),
      before_date: Joi.string().isoDate(),
      order: Joi.string().allow('asc', 'desc').insensitive(),
      limit: Joi.number(),
    });

    try {
      await schemaValidation.validateAsync(request.query);
    } catch (error) {
      return response.status(400).json({
        result: 'fail',
        message: error.details[0].message,
        data: null,
      });
    }

    try {
      const query = request.query as Record<string, unknown>;
      const queryBuilder = bodybuilder();
      applySimpleMeritFilters(queryBuilder, query);
      queryBuilder.size(0);
      queryBuilder.aggregation(
        'terms',
        query.receiver ? 'sender' : 'receiver',
        { order: { count: 'desc' }, size: Number(query.limit) || 10 },
        'friends',
        (a) => a.aggregation('sum', 'amount', 'count'),
      );

      const results = await getElasticClient().search({
        index: 'merits',
        track_total_hits: true,
        body: queryBuilder.build(),
      });

      const buckets = (
        results.aggregations.friends as {
          buckets: Array<{ key: string; count: { value: number } }>;
        }
      ).buckets;

      return response.json({
        result: 'success',
        message: null,
        data: buckets.map((b) => ({ key: b.key, count: b.count.value })),
      });
    } catch (error) {
      logger.error({ error, controller: 'merits/fans' });
      return response
        .status(500)
        .json({ result: 'fail', message: 'Something went wrong', data: null });
    }
  }),
);

meritsRouter.get(
  '/boards',
  asyncHandler(async (request: Request, response: Response) => {
    const schemaValidation = Joi.object({
      post_id: Joi.number(),
      topic_id: Joi.number(),
      receiver: Joi.string(),
      receiver_uid: Joi.number(),
      sender: Joi.string(),
      sender_uid: Joi.number(),
      amount: Joi.number(),
      board_id: Joi.number(),
      after_date: Joi.string().isoDate(),
      before_date: Joi.string().isoDate(),
      order: Joi.string().allow('asc', 'desc').insensitive(),
      limit: Joi.number(),
    });

    try {
      await schemaValidation.validateAsync(request.query);
    } catch (error) {
      return response.status(400).json({
        result: 'fail',
        message: error.details[0].message,
        data: null,
      });
    }

    try {
      const query = request.query as Record<string, unknown>;
      const queryBuilder = bodybuilder();
      applySimpleMeritFilters(queryBuilder, query);
      queryBuilder.size(0);
      queryBuilder.aggregation(
        'terms',
        'board_id',
        { order: { count: 'desc' }, size: Number(query.limit) || 10 },
        'boards',
        (a) => a.aggregation('sum', 'amount', 'count'),
      );

      const body = queryBuilder.build();
      const results = await getElasticClient().search({
        index: 'merits',
        track_total_hits: true,
        ...body,
      });

      const buckets = (
        results.aggregations.boards as {
          buckets: Array<{ key: string; count: { value: number } }>;
        }
      ).buckets;
      const boards = await getBoardsList(true);

      const data = buckets.map((b) => ({
        board_name: boards.find((board) => board.board_id === Number(b.key))?.name,
        board_id: b.key,
        count: b.count.value,
      }));

      return response.json({
        result: 'success',
        message: null,
        data,
      });
    } catch (error) {
      logger.error({ error, controller: 'merits/boards' });
      return response
        .status(500)
        .json({ result: 'fail', message: 'Something went wrong', data: null });
    }
  }),
);

meritsRouter.get(
  '/users',
  asyncHandler(async (request: Request, response: Response) => {
    const schemaValidation = Joi.object({
      post_id: Joi.number(),
      topic_id: Joi.number(),
      receiver: Joi.string(),
      receiver_uid: Joi.number(),
      sender: Joi.string(),
      sender_uid: Joi.number(),
      amount: Joi.number(),
      board: Joi.number(),
      child_boards: Joi.string().allow('1', '0', 'true', 'false').insensitive(),
      after_date: Joi.string().isoDate(),
      before_date: Joi.string().isoDate(),
      order: Joi.string().allow('asc', 'desc').insensitive(),
      limit: Joi.number(),
    });

    try {
      await schemaValidation.validateAsync(request.query);
    } catch (error) {
      return response.status(400).json({
        result: 'fail',
        message: error.details[0].message,
        data: null,
      });
    }

    try {
      const query = request.query as Record<string, unknown>;
      const queryBuilder = bodybuilder();

      if (query.receiver) {
        queryBuilder.addQuery('match_phrase', 'receiver', query.receiver);
      }
      if (query.sender) {
        queryBuilder.addQuery('match_phrase', 'sender', query.sender);
      }
      if (query.after_date) {
        queryBuilder.query('range', { date: { gte: query.after_date } });
      }
      if (query.before_date) {
        queryBuilder.query('range', { date: { lte: query.before_date } });
      }
      if (query.board) {
        if (query.child_boards === '1' || query.child_boards?.toString().toLowerCase() === 'true') {
          const boardsIdList = await getBoardChildIds(Number(query.board));
          queryBuilder.query('terms', 'board_id', boardsIdList);
        } else {
          queryBuilder.query('terms', 'board_id', [query.board]);
        }
      }

      ['post_id', 'topic_id', 'receiver_uid', 'sender_uid', 'amount'].forEach((param) => {
        if (query[param]) {
          queryBuilder.addQuery('match', param, query[param]);
        }
      });

      if (query.limit) {
        queryBuilder.size(Math.min(Number(query.limit), 1000));
      }

      queryBuilder.aggregation(
        'multi_terms',
        {
          size: Math.min(Number(query.limit || 1000), 1000),
          terms: [{ field: 'sender_uid' }, { field: 'receiver_uid' }],
          order: { count: query.order?.toString() || 'DESC' },
        },
        'topUsers',
        (agg) =>
          agg.aggregation('sum', 'amount', 'count').aggregation('top_hits', { size: 1 }, 'top_hit'),
      );

      const results = await getElasticClient().search({
        index: 'merits',
        track_total_hits: true,
        body: queryBuilder.build(),
      });

      const buckets = (
        results.aggregations.topUsers as {
          buckets: Array<{
            key: [number, number];
            doc_count: number;
            count: { value: number };
            top_hit: { hits: { hits: Array<{ _source: { sender: string; receiver: string } }> } };
          }>;
        }
      ).buckets;

      const data = buckets.map((bucket) => ({
        sender: bucket.top_hit.hits.hits[0]._source.sender,
        sender_uid: bucket.key[0],
        receiver: bucket.top_hit.hits.hits[0]._source.receiver,
        receiver_uid: bucket.key[1],
        amount: bucket.count.value,
        num_transactions: bucket.doc_count,
      }));

      return response.json({
        result: 'success',
        message: null,
        data,
      });
    } catch (error) {
      logger.error({ error, controller: 'merits/users' });
      return response
        .status(500)
        .json({ result: 'fail', message: 'Something went wrong', data: null });
    }
  }),
);

export default meritsRouter;
