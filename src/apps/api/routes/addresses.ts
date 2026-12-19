/* eslint-disable regexp/no-dupe-disjunctions */
import type { estypes } from '@elastic/elasticsearch';
import type { Request, Response } from 'express';

import axios from 'axios';
import { Router } from 'express';
import Joi from 'joi';

import { getBoardChildIds, getBoardsList } from '##/domain/posts/boards';
import { cache } from '##/platform/cache/cache';
import { getElasticClient } from '##/platform/elastic/client';
import { getCensorJSON } from '##/platform/forum/censor-cache';
import logger from '##/platform/logger';
import { asyncHandler } from '../middlewares/asyncHandler';

interface AddressQuery {
  address?: string;
  addresses?: string[];
  author?: string;
  author_uid?: number;
  coin?: string;
  post_id?: number;
  topic_id?: number;
  board?: number;
  child_boards?: string;
  last?: string | number;
  order?: 'asc' | 'desc' | 'ASC' | 'DESC';
  limit?: number;
}

interface AddressDoc {
  address: string;
  coin: 'BTC' | 'ETH' | 'TRX';
  post_id: number;
  topic_id: number;
  author: string;
  author_uid: number;
  title: string;
  content: string;
  date: string;
  board_id: number;
  board_name?: string | null;
}

async function buildAddressFilters(conditions: AddressQuery) {
  const must: estypes.QueryDslQueryContainer[] = [];
  const mustNot: estypes.QueryDslQueryContainer[] = [];

  if (conditions.address) {
    must.push({ match: { address: conditions.address } });
  } else if (conditions.addresses) {
    must.push({ terms: { address: conditions.addresses } });
  }
  if (conditions.coin) {
    must.push({ match: { coin: conditions.coin } });
  }
  if (conditions.post_id) {
    must.push({ match: { post_id: conditions.post_id } });
  }
  if (conditions.topic_id) {
    must.push({ match: { topic_id: conditions.topic_id } });
  }
  if (conditions.author) {
    must.push({ term: { 'author.keyword': { value: conditions.author, case_insensitive: true } } });
  }
  if (conditions.author_uid) {
    must.push({ match: { author_uid: conditions.author_uid } });
  }
  if (conditions.board) {
    if (
      conditions.child_boards &&
      (conditions.child_boards === '1' || conditions.child_boards.toLowerCase() === 'true')
    ) {
      const boardsIdList = await getBoardChildIds(conditions.board);
      must.push({ terms: { board_id: boardsIdList } });
    } else {
      must.push({ terms: { board_id: [conditions.board] } });
    }
  }

  const censor = getCensorJSON();
  if (censor && censor.postAddresses) {
    mustNot.push({ terms: { address: censor.postAddresses } });
  }

  return { must, mustNot };
}

export async function getAddressesTopUnique(conditions: AddressQuery) {
  const cacheKey = `users:AddressesTopUnique:${JSON.stringify(conditions)}`;
  const cachedData = await cache.recover<{
    total_results: number;
    addresses: Array<{ address: string; coin: string; count: number }>;
  }>(cacheKey);
  if (cachedData) {
    return cachedData;
  }

  const { must, mustNot } = await buildAddressFilters(conditions);

  const results = await getElasticClient().search({
    index: 'posts_addresses',
    track_total_hits: true,
    size: 0,
    query: { bool: { must, must_not: mustNot } },
    aggs: {
      addresses: {
        terms: {
          field: 'address.keyword',
          size: Math.min(conditions.limit || 10, 100),
        },
        aggs: {
          coin: {
            top_hits: {
              size: 1,
              _source: { includes: ['coin'] },
            },
          },
        },
      },
    },
  });

  const buckets = (
    results.aggregations.addresses as {
      buckets: Array<{
        key: string;
        doc_count: number;
        coin: { hits: { hits: Array<{ _source: { coin: string } }> } };
      }>;
    }
  ).buckets;

  const addresses = buckets.map((record) => ({
    address: record.key,
    coin: record.coin.hits.hits[0]._source.coin,
    count: record.doc_count,
  }));

  const data = {
    total_results: addresses.length,
    addresses,
  };

  await cache.save(cacheKey, data, 'EX', 600);
  return data;
}

const addressesRouter = Router();

addressesRouter.get(
  '/',
  asyncHandler(async (request: Request, response: Response) => {
    const schemaValidation = Joi.object({
      address: Joi.string(),
      author: Joi.string(),
      author_uid: Joi.number(),
      coin: Joi.string().valid('BTC', 'ETH', 'TRX').insensitive(),
      post_id: Joi.number(),
      topic_id: Joi.number(),
      board: Joi.number(),
      child_boards: Joi.string().allow('1', '0', 'true', 'false').insensitive(),
      last: Joi.number(),
      order: Joi.string().valid('ASC', 'DESC').insensitive(),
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
      const conditions = request.query as unknown as AddressQuery;
      const { must, mustNot } = await buildAddressFilters(conditions);

      if (conditions.last && Number(conditions.last)) {
        must.push({ range: { post_id: { lt: conditions.last } } });
      }

      const sortOrder = conditions.order?.toLowerCase() === 'asc' ? 'asc' : 'desc';
      const results = await getElasticClient().search<AddressDoc>({
        index: 'posts_addresses',
        track_total_hits: true,
        size: conditions.limit || 100,
        query: { bool: { must, must_not: mustNot } },
        sort: [{ date: { order: sortOrder } }],
      });

      const boards = await getBoardsList(true);
      const addresses = results.hits.hits.map(({ _source: record }) => ({
        address: record.address,
        coin: record.coin,
        post_id: record.post_id,
        topic_id: record.topic_id,
        author: record.author,
        author_uid: record.author_uid,
        title: record.title,
        content: record.content,
        date: record.date,
        board_id: record.board_id,
        board_name: boards.find((b) => b.board_id === record.board_id)?.name || null,
      }));

      return response.json({
        result: 'success',
        message: null,
        data: {
          total_results: (results.hits.total as { value: number }).value,
          addresses,
        },
      });
    } catch (error) {
      logger.error({ error, controller: 'addresses' });
      return response
        .status(500)
        .json({ result: 'fail', message: 'Something went wrong', data: null });
    }
  }),
);

addressesRouter.get(
  '/authors',
  asyncHandler(async (request: Request, response: Response) => {
    const schemaValidation = Joi.object({
      address: Joi.string(),
      author: Joi.string(),
      coin: Joi.string().valid('BTC', 'ETH', 'TRX').insensitive(),
      post_id: Joi.number(),
      topic_id: Joi.number(),
      board: Joi.number(),
      child_boards: Joi.string().allow('1', '0', 'true', 'false').insensitive(),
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
      const conditions = request.query as unknown as AddressQuery;
      const { must, mustNot } = await buildAddressFilters(conditions);

      const results = await getElasticClient().search({
        index: 'posts_addresses',
        track_total_hits: true,
        size: 0,
        query: { bool: { must, must_not: mustNot } },
        aggs: {
          authors: {
            terms: {
              field: 'author.keyword',
              size: Math.min(conditions.limit || 1000, 10000000),
            },
            aggs: {
              author_uid: { terms: { field: 'author_uid' } },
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
      logger.error({ error, controller: 'addresses/authors' });
      return response
        .status(500)
        .json({ result: 'fail', message: 'Something went wrong', data: null });
    }
  }),
);

addressesRouter.get(
  '/unique',
  asyncHandler(async (request: Request, response: Response) => {
    const schemaValidation = Joi.object({
      address: Joi.string(),
      addresses: Joi.array().items(Joi.string()),
      author: Joi.string(),
      author_uid: Joi.number(),
      coin: Joi.string().valid('BTC', 'ETH', 'TRX').insensitive(),
      post_id: Joi.number(),
      topic_id: Joi.number(),
      board: Joi.number(),
      child_boards: Joi.string().allow('1', '0', 'true', 'false').insensitive(),
      last: Joi.string(),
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
      const conditions = request.query as unknown as AddressQuery;
      const { must, mustNot } = await buildAddressFilters(conditions);
      const actualLimit = Math.min(conditions.limit || 10, 50);

      const results = await getElasticClient().search({
        index: 'posts_addresses',
        track_total_hits: true,
        size: 0,
        query: { bool: { must, must_not: mustNot } },
        aggs: {
          addresses: {
            composite: {
              size: actualLimit,
              sources: [{ address: { terms: { field: 'address.keyword' } } }],
              after: { address: String(conditions.last || '') },
            },
            aggs: {
              authors: { terms: { field: 'author.keyword', size: 100 } },
              coin: { top_hits: { size: 1, _source: ['coin'] } },
            },
          },
        },
      });

      const agg = results.aggregations.addresses as {
        after_key: { address: string };
        buckets: Array<{
          key: { address: string };
          doc_count: number;
          coin: { hits: { hits: Array<{ _source: { coin: string } }> } };
          authors: { buckets: unknown[] };
        }>;
      };

      const dataAddresses = agg.buckets.map((record) => ({
        address: record.key.address,
        coin: record.coin.hits.hits[0]._source.coin,
        count: record.doc_count,
        authors: record.authors.buckets,
      }));

      return response.json({
        result: 'success',
        message: null,
        data: {
          after_key: dataAddresses.length < actualLimit ? null : agg.after_key.address,
          addresses: dataAddresses,
        },
      });
    } catch (error) {
      logger.error({ error, controller: 'addresses/unique' });
      return response
        .status(500)
        .json({ result: 'fail', message: 'Something went wrong', data: null });
    }
  }),
);

addressesRouter.get(
  '/unique/top',
  asyncHandler(async (request: Request, response: Response) => {
    const schemaValidation = Joi.object({
      address: Joi.string(),
      author: Joi.string(),
      author_uid: Joi.number(),
      coin: Joi.string().valid('BTC', 'ETH', 'TRX').insensitive(),
      post_id: Joi.number(),
      topic_id: Joi.number(),
      board: Joi.number(),
      child_boards: Joi.string().allow('1', '0', 'true', 'false').insensitive(),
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
      const data = await getAddressesTopUnique(request.query as unknown as AddressQuery);
      return response.json({
        result: 'success',
        message: null,
        data,
      });
    } catch (error) {
      logger.error({ error, controller: 'addresses/unique/top' });
      return response
        .status(500)
        .json({ result: 'fail', message: 'Something went wrong', data: null });
    }
  }),
);

addressesRouter.get(
  '/:address/details',
  asyncHandler(async (request: Request, response: Response) => {
    const addressRegex =
      /0x[a-fA-F0-9]{40}|(bc(0([ac-hj-np-z02-9]{39}|[ac-hj-np-z02-9]{59})|1[ac-hj-np-z02-9]{8,87})|[13][a-km-zA-HJ-NP-Z1-9]{25,35})|\bT[A-Za-z1-9]{33}\b/;

    const schemaValidation = Joi.object({
      address: Joi.string().regex(addressRegex).message('Address is invalid').required(),
      route: Joi.string(),
    });

    const query = { ...request.params, ...request.query } as {
      address: string;
      route?: string;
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
      let data: unknown;
      if (query.address.startsWith('0x')) {
        if (!query.route) {
          throw new Error('Route is missing');
        }
        const cacheKey = `addressDetails:${query.address}:${query.route}`;
        const cached = await cache.recover(cacheKey);
        if (cached) {
          data = cached;
        } else {
          const res = await axios.get(`https://api.ethplorer.io/${query.route}/${query.address}`, {
            params: {
              apiKey: process.env.ETHPLORER_APIKEY,
              type: 'transfer',
            },
          });
          data = res.data;
          await cache.save(cacheKey, data, 'EX', 300);
        }
      } else {
        const cacheKey = `addressDetails:${query.address}`;
        const cached = await cache.recover(cacheKey);
        if (cached) {
          data = cached;
        } else {
          const res = await axios.get(
            `https://www.sochain.com/api/v2/get_address_balance/bitcoin/${query.address}`,
          );
          data = res.data;
          await cache.save(cacheKey, data, 'EX', 300);
        }
      }

      return response.json({
        result: 'success',
        message: null,
        data: data || null,
      });
    } catch (error) {
      logger.error({ error, controller: 'addresses/:address/details' });
      return response
        .status(500)
        .json({ result: 'fail', message: 'Something went wrong', data: null });
    }
  }),
);

export default addressesRouter;
