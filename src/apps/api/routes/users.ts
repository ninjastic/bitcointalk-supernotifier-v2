import type { estypes } from '@elastic/elasticsearch';
import type { Request, Response } from 'express';
import { createHash } from 'node:crypto';
import { hiddenPosts, type PostFromES } from '##/platform/elastic/posts-search';

import { addMinutes, endOfDay, endOfHour, startOfDay, sub } from 'date-fns';
import { Router } from 'express';
import Joi from 'joi';

import { getUserMeritCountOnPeriod } from '##/domain/merits/merits';
import { getUserPostsData, getUserPostsOnPeriod } from '##/domain/posts/posts';
import { cache } from '##/platform/cache/cache';
import { getElasticClient } from '##/platform/elastic/client';
import logger from '##/platform/logger';
import { asyncHandler } from '../middlewares/asyncHandler';

import getAuthorUid from '../middlewares/getAuthorUid';

export async function getTopicsUnique({
  author_uid,
  from,
  to,
}: {
  author_uid: number;
  from?: string;
  to?: string;
}): Promise<{ unique_topics: number }> {
  const visibility = hiddenPosts();
  const cacheKey = `users:Topics:${createHash('sha256').update(JSON.stringify(visibility)).digest('hex')}:${author_uid}:${from}:${to}`;
  const cachedData = await cache.recover<{ unique_topics: number }>(cacheKey);
  if (cachedData) {
    return cachedData;
  }

  const results = await getElasticClient().search({
    index: 'posts',
    track_total_hits: true,
    size: 0,
    query: {
      bool: {
        must_not: visibility,
        must: [
          { match: { author_uid } },
          { range: { date: { gte: from || undefined, lte: to || undefined } } },
        ],
      },
    },
    aggs: {
      unique_topics: { cardinality: { field: 'topic_id' } },
    },
  });

  const data = {
    unique_topics: (results.aggregations.unique_topics as { value: number }).value,
  };

  await cache.save(cacheKey, data, 'EX', 600);
  return data;
}

export async function getUserTopTopics({
  author_uid,
  from,
  to,
  limit,
}: {
  author_uid: number;
  from?: string;
  to?: string;
  limit?: number;
}): Promise<Array<{ title: string; topic_id: number; count: number }>> {
  const actualLimit = Math.min(limit || 5, 10);
  const visibility = hiddenPosts();
  const cacheKey = `userTopTopics:${createHash('sha256').update(JSON.stringify(visibility)).digest('hex')}:${author_uid}:${from}:${to}:${actualLimit}`;
  const cachedData =
    await cache.recover<Array<{ title: string; topic_id: number; count: number }>>(cacheKey);
  if (cachedData) {
    return cachedData;
  }

  const dataRaw = await getElasticClient().search({
    index: 'posts',
    size: 0,
    track_total_hits: true,
    query: {
      bool: {
        must_not: visibility,
        must: [
          { term: { author_uid: { value: author_uid } } },
          { range: { date: { gte: from, lte: to } } },
        ],
      },
    },
    aggs: {
      topics: {
        terms: { field: 'topic_id', size: actualLimit },
        aggs: {
          data: {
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
        doc_count: number;
        data: { hits: { hits: Array<{ _source: { title: string } }> } };
      }>;
    }
  ).buckets;

  const data = buckets.map((topic) => ({
    title: topic.data.hits.hits[0]._source.title,
    topic_id: topic.key,
    count: topic.doc_count,
  }));

  await cache.save(cacheKey, data, 'EX', 600);
  return data;
}

async function getAuthorBaseData(
  authorUid: number,
): Promise<{ author: string; author_uid: number } | null> {
  const cacheKey = `authorBaseData:${authorUid}`;
  const cachedData = await cache.recover<{ author: string; author_uid: number }>(cacheKey);
  if (cachedData) {
    return cachedData;
  }

  const results = await getElasticClient().search<PostFromES>({
    index: 'posts',
    track_total_hits: true,
    _source: ['author', 'author_uid'],
    size: 1,
    query: { match: { author_uid: Number(authorUid) } },
  });

  if (!results.hits.hits.length) {
    return null;
  }

  const data = {
    author: results.hits.hits[0]._source.author.toLowerCase(),
    author_uid: results.hits.hits[0]._source.author_uid,
  };

  await cache.save(cacheKey, data, 'EX', 604800);
  return data;
}

async function getAuthorData(authorUid: number) {
  const cacheKey = `userData:${authorUid}`;
  const cachedData = await cache.recover(cacheKey);
  if (cachedData) {
    return cachedData;
  }

  const authorInfo = await getAuthorBaseData(authorUid);
  if (!authorInfo) {
    return null;
  }

  const results = await getElasticClient().search<PostFromES>({
    index: 'posts',
    track_total_hits: true,
    _source: ['author', 'author_uid'],
    size: 1,
    query: { match: { author_uid: authorInfo.author_uid } },
    aggs: {
      posts: { value_count: { field: 'post_id' } },
      usernames: { terms: { field: 'author', size: 10 } },
    },
  });

  const data = {
    ...authorInfo,
    ...results.hits.hits[0]?._source,
    posts_count: (results.hits.total as { value: number }).value,
  };

  await cache.save(cacheKey, data, 'EX', 180);
  return data;
}

const usersRouter = Router();
const usersRouterWithId = Router();

usersRouter.use(['/id/:author_uid', '/:username'], asyncHandler(getAuthorUid));

usersRouter.get(
  ['/id/:author_uid', '/:username'],
  asyncHandler(async (request: Request, response: Response) => {
    const schemaValidation = Joi.object({
      author_uid: Joi.number().required(),
    });

    try {
      await schemaValidation.validateAsync({ author_uid: request.author_uid });
    } catch (error) {
      return response.status(400).json({
        result: 'fail',
        message: error.details[0].message,
        data: null,
      });
    }

    try {
      const data = await getAuthorData(request.author_uid!);
      return response.json({
        result: 'success',
        message: null,
        data,
      });
    } catch (error) {
      logger.error({ error, controller: 'users/info' });
      return response.status(500).json({
        result: 'fail',
        message: error.message || 'Something went wrong',
        data: null,
      });
    }
  }),
);

usersRouterWithId.get(
  '/boards',
  asyncHandler(async (request: Request, response: Response) => {
    const schemaValidation = Joi.object({
      author_uid: Joi.number().required(),
      from: Joi.string().isoDate().allow('', null),
      to: Joi.string().isoDate().allow('', null),
    });

    const query = {
      author_uid: request.author_uid!,
      from: (request.query.from as string) || null,
      to: (request.query.to as string) || null,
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
      const data = await getUserPostsData(
        query as { author_uid: number; from: string; to: string },
      );
      return response.json({
        result: 'success',
        message: null,
        data,
      });
    } catch (error) {
      logger.error({ error, controller: 'users/boards' });
      return response
        .status(500)
        .json({ result: 'fail', message: 'Something went wrong', data: null });
    }
  }),
);

usersRouterWithId.get(
  '/posts',
  asyncHandler(async (request: Request, response: Response) => {
    const schemaValidation = Joi.object({
      author_uid: Joi.number().required(),
      from: Joi.string().isoDate().allow('', null),
      to: Joi.string().isoDate().allow('', null),
      interval: Joi.string()
        .regex(/^\d{0,3}([mhdwM])$/)
        .allow('', null),
    });

    const date = new Date();
    const dateUTC = addMinutes(date, date.getTimezoneOffset());
    const defaultFrom = sub(startOfDay(dateUTC), { days: 6 }).toISOString();
    const defaultTo = endOfDay(dateUTC).toISOString();

    const query = {
      author_uid: request.author_uid!,
      from: (request.query.from as string) || defaultFrom,
      to: (request.query.to as string) || defaultTo,
      interval: ((request.query.interval as string) ||
        '1d') as estypes.AggregationsCalendarInterval,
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
      const data = await getUserPostsOnPeriod(query);
      return response.json({
        result: 'success',
        message: null,
        data,
      });
    } catch (error) {
      logger.error({ error, controller: 'users/posts' });
      return response
        .status(500)
        .json({ result: 'fail', message: 'Something went wrong', data: null });
    }
  }),
);

usersRouterWithId.get(
  '/merits',
  asyncHandler(async (request: Request, response: Response) => {
    const schemaValidation = Joi.object({
      author_uid: Joi.number().required(),
      from: Joi.string().isoDate().allow('', null),
      to: Joi.string().isoDate().allow('', null),
      type: Joi.string().allow('sender', 'receiver', null).insensitive(),
      interval: Joi.string()
        .regex(/^\d{0,3}([mhdwM])$/)
        .allow('', null),
    });

    const date = new Date();
    const dateUTC = addMinutes(date, date.getTimezoneOffset());
    const defaultFrom = sub(startOfDay(dateUTC), { days: 6 }).toISOString();
    const defaultTo = endOfDay(dateUTC).toISOString();

    const query = {
      author_uid: request.author_uid!,
      from: (request.query.from as string) || defaultFrom,
      to: (request.query.to as string) || defaultTo,
      type: (request.query.type as string) || 'receiver',
      interval: ((request.query.interval as string) ||
        '1d') as estypes.AggregationsCalendarInterval,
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
      const data = await getUserMeritCountOnPeriod(query);
      return response.json({
        result: 'success',
        message: null,
        data,
      });
    } catch (error) {
      logger.error({ error, controller: 'users/merits' });
      return response
        .status(500)
        .json({ result: 'fail', message: 'Something went wrong', data: null });
    }
  }),
);

usersRouterWithId.get(
  '/topics',
  asyncHandler(async (request: Request, response: Response) => {
    const date = new Date();
    const dateUTC = addMinutes(date, date.getTimezoneOffset());
    const defaultTo = endOfHour(dateUTC).toISOString();

    const schemaValidation = Joi.object({
      author_uid: Joi.number().required(),
      from: Joi.string().isoDate().allow('', null),
      to: Joi.string().isoDate().allow('', null),
      limit: Joi.number(),
    });

    const query = {
      author_uid: request.author_uid!,
      from: (request.query.from as string) || undefined,
      to: (request.query.to as string) || defaultTo,
      limit: request.query.limit ? Number(request.query.limit) : undefined,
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
      const data = await getUserTopTopics(query);
      return response.json({
        result: 'success',
        message: null,
        data,
      });
    } catch (error) {
      logger.error({ error, controller: 'users/topics' });
      return response
        .status(500)
        .json({ result: 'fail', message: 'Something went wrong', data: null });
    }
  }),
);

usersRouterWithId.get(
  '/topics/unique',
  asyncHandler(async (request: Request, response: Response) => {
    const date = new Date();
    const dateUTC = addMinutes(date, date.getTimezoneOffset());
    const defaultTo = endOfHour(dateUTC).toISOString();

    const schemaValidation = Joi.object({
      author_uid: Joi.number().required(),
      from: Joi.string().isoDate().allow('', null),
      to: Joi.string().isoDate().allow('', null),
    });

    const query = {
      author_uid: request.author_uid!,
      from: (request.query.from as string) || undefined,
      to: (request.query.to as string) || defaultTo,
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
      const data = await getTopicsUnique(query);
      return response.json({
        result: 'success',
        message: null,
        data,
      });
    } catch (error) {
      logger.error({ error, controller: 'users/topics/unique' });
      return response
        .status(500)
        .json({ result: 'fail', message: 'Something went wrong', data: null });
    }
  }),
);

usersRouter.use(['/id/:author_uid', '/:username'], usersRouterWithId);

export default usersRouter;
