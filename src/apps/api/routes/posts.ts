import type { estypes } from '@elastic/elasticsearch';
import type { Request, Response } from 'express';
import type { FindPostsESConditions } from '##/platform/elastic/posts-search';

import { addMinutes, endOfHour, startOfHour, sub } from 'date-fns';
import { Router } from 'express';
import Joi from 'joi';

import { getBoardChildIds, getBoardsList } from '##/domain/posts/boards';
import { findAllPostsHistoryES, findOnePostHistory } from '##/domain/posts/history';
import { getPostsFromListES, searchPostsES } from '##/domain/posts/posts';
import { getNextPostChangeCheck } from '##/domain/posts/versions';
import { cache } from '##/platform/cache/cache';
import { getElasticClient } from '##/platform/elastic/client';
import logger from '##/platform/logger';
import { asyncHandler } from '../middlewares/asyncHandler';

const postsRouter = Router();

postsRouter.get(
  '/',
  asyncHandler(async (request: Request, response: Response) => {
    const schemaValidation = Joi.object({
      author: Joi.string().allow('', null),
      content: Joi.string().allow('', null),
      title: Joi.string().allow('', null),
      topic_id: Joi.number().allow('', null),
      board: Joi.number().allow('', null),
      child_boards: Joi.string().allow('1', '0', 'true', 'false').insensitive(),
      last: Joi.number().allow('', null),
      after: Joi.number().allow('', null),
      after_date: Joi.string().isoDate().allow('', null),
      before_date: Joi.string().isoDate().allow('', null),
      limit: Joi.number().allow('', null),
      order: Joi.string().valid('ASC', 'DESC').insensitive(),
    });

    const query = request.query as unknown as FindPostsESConditions;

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
      const limit = Math.min(query.limit || 20, 200);
      const results = await searchPostsES({ ...query, limit });
      const boards = await getBoardsList(true);

      const posts = results.hits.hits.map((post) => {
        const boardName = boards.find((board) => board.board_id === post._source.board_id)?.name;
        const postData = { ...post._source, board_name: boardName };

        return {
          post_id: postData.post_id,
          topic_id: postData.topic_id,
          author: postData.author,
          author_uid: postData.author_uid,
          title: postData.title,
          content: postData.content,
          date: postData.date,
          board_id: postData.board_id,
          board_name: postData.board_name,
          archive: postData.archive,
          created_at: postData.created_at,
          updated_at: postData.updated_at,
        };
      });

      return response.json({
        result: 'success',
        message: null,
        data: {
          total_results: (results.hits.total as { value: number }).value,
          posts,
        },
      });
    } catch (error) {
      logger.error({ error, controller: 'posts' });
      return response
        .status(500)
        .json({ result: 'fail', message: 'Something went wrong', data: null });
    }
  }),
);

postsRouter.get(
  '/authors',
  asyncHandler(async (request: Request, response: Response) => {
    const schemaValidation = Joi.object({
      author: Joi.string(),
      content: Joi.string(),
      topic_id: Joi.number(),
      board: Joi.number(),
      child_boards: Joi.string().allow('1', '0', 'true', 'false').insensitive(),
      after_date: Joi.string().isoDate(),
      before_date: Joi.string().isoDate(),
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
      const {
        author,
        author_uid,
        content,
        topic_id,
        board,
        child_boards,
        last,
        after,
        after_date,
        before_date,
        limit,
      } = request.query as unknown as FindPostsESConditions;

      const must: estypes.QueryDslQueryContainer[] = [];

      if (author) {
        must.push({ term: { author: { value: author, case_insensitive: true } } });
      }
      if (author_uid) {
        must.push({ match: { author_uid } });
      }
      if (content) {
        must.push({ match: { content: { query: content, minimum_should_match: '100%' } } });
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
        if (child_boards && (child_boards === '1' || child_boards.toLowerCase() === 'true')) {
          const boardsIdList = await getBoardChildIds(board);
          must.push({ terms: { board_id: boardsIdList } });
        } else {
          must.push({ terms: { board_id: [board] } });
        }
      }

      const results = await getElasticClient().search({
        index: 'posts',
        track_total_hits: true,
        size: 0,
        query: { bool: { must } },
        aggs: {
          authors: {
            terms: {
              field: 'author',
              size: Math.min(limit || 1000, 10000000),
            },
            aggs: {
              author_uid: {
                terms: { field: 'author_uid' },
              },
            },
          },
        },
      });

      const buckets = (
        results.aggregations.authors as {
          buckets: Array<{
            key: string;
            doc_count: number;
            author_uid: { buckets: Array<{ key: number }> };
          }>;
        }
      ).buckets;

      const authors = buckets.map((record) => ({
        author: record.key,
        author_uid: record.author_uid.buckets[0].key,
        count: record.doc_count,
      }));

      return response.json({
        result: 'success',
        message: null,
        data: {
          total_results: authors.length,
          authors,
        },
      });
    } catch (error) {
      logger.error({ error, controller: 'posts/authors' });
      return response
        .status(500)
        .json({ result: 'fail', message: 'Something went wrong', data: null });
    }
  }),
);

postsRouter.get(
  '/history',
  asyncHandler(async (request: Request, response: Response) => {
    const schemaValidation = Joi.object({
      author: Joi.string().allow('', null),
      content: Joi.string().allow('', null),
      topic_id: Joi.number().allow('', null),
      board: Joi.number().allow('', null),
      deleted: Joi.valid('1', '0', 'true', 'false'),
      last: Joi.string().isoDate().allow('', null),
      after: Joi.string().isoDate().allow('', null),
      after_date: Joi.string().isoDate().allow('', null),
      before_date: Joi.string().isoDate().allow('', null),
      limit: Joi.number().allow('', null),
      order: Joi.string().valid('ASC', 'DESC').insensitive(),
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

    const query = {
      ...(request.query as Record<string, unknown>),
      deleted: Boolean(
        request.query.deleted === '1' || String(request.query.deleted).toLowerCase() === 'true',
      ),
    };

    try {
      const data = await findAllPostsHistoryES(query);
      return response.json({
        result: 'success',
        message: null,
        data,
      });
    } catch (error) {
      logger.error({ error, stack: error.stack }, 'Error on posts/history');
      return response
        .status(500)
        .json({ result: 'fail', message: 'Something went wrong', data: null });
    }
  }),
);

postsRouter.get(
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
      const cacheKey = `postsCountPeriod:${query.from}-${query.to}-${query.interval}`;
      const cachedData = await cache.recover(cacheKey);
      if (cachedData) {
        return response.json({
          result: 'success',
          message: null,
          data: cachedData,
        });
      }

      const results = await getElasticClient().search({
        index: 'posts',
        track_total_hits: true,
        size: 0,
        query: {
          range: {
            date: {
              from: query.from,
              to: query.to,
            },
          },
        },
        aggs: {
          posts: { value_count: { field: 'post_id' } },
          date: {
            date_histogram: {
              field: 'date',
              calendar_interval: query.interval,
              extended_bounds: { min: query.from, max: query.to },
            },
          },
        },
      });

      const data = (results.aggregations.date as { buckets: unknown[] }).buckets;
      await cache.save(cacheKey, data, 'EX', 180);

      return response.json({
        result: 'success',
        message: null,
        data,
      });
    } catch (error) {
      logger.error({ error, controller: 'posts/count' });
      return response
        .status(500)
        .json({ result: 'fail', message: 'Something went wrong', data: null });
    }
  }),
);

postsRouter.get(
  '/topics',
  asyncHandler(async (request: Request, response: Response) => {
    const date = new Date();
    const dateUTC = addMinutes(date, date.getTimezoneOffset());

    const defaultFrom = startOfHour(sub(dateUTC, { days: 1, hours: 1 })).toISOString();
    const defaultTo = endOfHour(sub(dateUTC, { hours: 1 })).toISOString();

    const schemaValidation = Joi.object({
      from: Joi.string().isoDate().allow('', null),
      to: Joi.string().isoDate().allow('', null),
      board_id: Joi.number().allow('', null),
      limit: Joi.number().allow('', null),
    });

    const query = {
      from: (request.query.from || defaultFrom) as string,
      to: (request.query.to || defaultTo) as string,
      board_id: Number(request.query.board_id) || null,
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
      const matches: estypes.QueryDslQueryContainer[] = [
        { range: { date: { gte: query.from, lte: query.to } } },
      ];
      if (query.board_id) {
        matches.push({ match: { board_id: query.board_id } });
      }

      const dataRaw = await getElasticClient().search({
        index: 'posts',
        size: 0,
        track_total_hits: true,
        query: { bool: { must: matches } },
        aggs: {
          topics: {
            terms: {
              field: 'topic_id',
              size: Math.min(query.limit ?? 10, 1000),
            },
            aggs: {
              title: {
                top_hits: {
                  size: 1,
                  _source: { includes: ['title'] },
                },
              },
            },
          },
        },
      });

      const buckets = (
        dataRaw.aggregations.topics as {
          buckets: Array<{
            key: number;
            title: { hits: { hits: Array<{ _source: { title: string } }> } };
          }>;
        }
      ).buckets;

      const data = buckets.map((topic) => ({
        title: topic.title.hits.hits[0]._source.title,
        topic_id: topic.key,
      }));

      return response.json({
        result: 'success',
        message: null,
        data,
      });
    } catch (error) {
      logger.error({ error, controller: 'posts/topics' });
      return response
        .status(500)
        .json({ result: 'fail', message: 'Something went wrong', data: null });
    }
  }),
);

postsRouter.get(
  '/topics/top',
  asyncHandler(async (request: Request, response: Response) => {
    const date = new Date();
    const dateUTC = addMinutes(date, date.getTimezoneOffset());

    const defaultFrom = startOfHour(sub(dateUTC, { days: 1, hours: 1 })).toISOString();
    const defaultTo = endOfHour(sub(dateUTC, { hours: 1 })).toISOString();

    const schemaValidation = Joi.object({
      from: Joi.string().isoDate().allow('', null),
      to: Joi.string().isoDate().allow('', null),
    });

    const query = {
      from: (request.query.from || defaultFrom) as string,
      to: (request.query.to || defaultTo) as string,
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
            must: [{ range: { date: { gte: query.from, lte: query.to } } }],
          },
        },
        aggs: {
          topics: {
            terms: { field: 'topic_id', size: 10 },
            aggs: {
              date: {
                date_histogram: {
                  field: 'date',
                  calendar_interval: '1h',
                  extended_bounds: { min: query.from, max: query.to },
                },
              },
              title: {
                top_hits: {
                  size: 1,
                  _source: { includes: ['title'] },
                },
              },
            },
          },
        },
      });

      const buckets = (
        dataRaw.aggregations.topics as {
          buckets: Array<{
            key: number;
            date: { buckets: unknown[] };
            title: { hits: { hits: Array<{ _source: { title: string } }> } };
          }>;
        }
      ).buckets;

      const data = buckets.map((topic) => ({
        title: topic.title.hits.hits[0]._source.title,
        topic_id: topic.key,
        timestamps: topic.date.buckets,
      }));

      return response.json({
        result: 'success',
        message: null,
        data,
      });
    } catch (error) {
      logger.error({ error, controller: 'posts/topics/top' });
      return response
        .status(500)
        .json({ result: 'fail', message: 'Something went wrong', data: null });
    }
  }),
);

postsRouter.get(
  '/authors/top',
  asyncHandler(async (request: Request, response: Response) => {
    const date = new Date();
    const dateUTC = addMinutes(date, date.getTimezoneOffset());

    const defaultFrom = startOfHour(sub(dateUTC, { days: 1, hours: 1 })).toISOString();
    const defaultTo = endOfHour(sub(dateUTC, { hours: 1 })).toISOString();

    const schemaValidation = Joi.object({
      from: Joi.string().isoDate().allow('', null),
      to: Joi.string().isoDate().allow('', null),
    });

    const settings = {
      from: (request.query.from as string) || defaultFrom,
      to: (request.query.to as string) || defaultTo,
    };

    try {
      await schemaValidation.validateAsync(settings);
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
            must: [{ range: { date: { gte: settings.from, lte: settings.to } } }],
          },
        },
        aggs: {
          authors: {
            terms: { field: 'author', size: 10 },
            aggs: {
              date: {
                date_histogram: {
                  field: 'date',
                  calendar_interval: '1h',
                  extended_bounds: { min: settings.from, max: settings.to },
                },
              },
            },
          },
        },
      });

      const buckets = (
        dataRaw.aggregations.authors as {
          buckets: Array<{ key: string; date: { buckets: unknown[] } }>;
        }
      ).buckets;

      const data = buckets.map((author) => ({
        author: author.key,
        timestamps: author.date.buckets,
      }));

      return response.json({
        result: 'success',
        message: null,
        data,
      });
    } catch (error) {
      logger.error({ error, controller: 'posts/authors/top' });
      return response
        .status(500)
        .json({ result: 'fail', message: 'Something went wrong', data: null });
    }
  }),
);

postsRouter.get(
  '/:id_list',
  asyncHandler(async (request: Request, response: Response) => {
    const idList = request.params.id_list.split(',').map((id) => Number(id));

    const schemaValidation = Joi.object({
      id_list: Joi.array().items(Joi.number()),
    });

    try {
      await schemaValidation.validateAsync({ id_list: idList });
    } catch (error) {
      return response.status(400).json({
        result: 'fail',
        message: error.details[0].message,
        data: null,
      });
    }

    const data = await getPostsFromListES(idList);

    return response.json({
      result: 'success',
      message: null,
      data,
    });
  }),
);

postsRouter.get(
  '/:post_id/history',
  asyncHandler(async (request: Request, response: Response) => {
    const schemaValidation = Joi.object({
      post_id: Joi.number().required(),
    });

    try {
      await schemaValidation.validateAsync(request.params);
    } catch (error) {
      return response.status(400).json({
        result: 'fail',
        message: error.details[0].message,
        data: null,
      });
    }

    try {
      const postId = Number(request.params.post_id);
      const postHistory = await findOnePostHistory({ post_id: postId, version: 1 });
      const nextCheck = await getNextPostChangeCheck({ post_id: postId });

      let sanitized: Record<string, unknown> | null = null;
      if (postHistory) {
        const { boards, version, notified, notified_to, checked, ...rest } = postHistory;
        void boards;
        void version;
        void notified;
        void notified_to;
        void checked;
        sanitized = rest;
      }

      return response.json({
        result: 'success',
        message: null,
        data: {
          next_check: nextCheck || null,
          post_history: sanitized ? [sanitized] : [],
        },
      });
    } catch (error) {
      logger.error({ error, controller: 'posts/:post_id/history' });
      return response
        .status(500)
        .json({ result: 'fail', message: 'Something went wrong', data: null });
    }
  }),
);

export default postsRouter;
