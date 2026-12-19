import { asyncHandler } from '../middlewares/asyncHandler';
import type { Request, Response } from 'express';

import { addMinutes, sub } from 'date-fns';
import { Router } from 'express';

import { getAddressesTopUnique } from './addresses';
import { getTopicsUnique, getUserTopTopics } from './users';

const bpipRouter = Router();

bpipRouter.post(
  '/users',
  asyncHandler(async (request: Request, response: Response) => {
    const { body } = request as { body: { scope: string; items: string[] } };

    try {
      const scope: string[] = body.scope.match(/\[(.*?)\]/g) ?? [];
      const items = body.items;

      const date = new Date();
      const dateUTC = addMinutes(date, date.getTimezoneOffset());

      const data: Record<string, Record<string, unknown>> = {};
      items.forEach((item) => {
        data[item] = {};
      });

      if (scope.includes('[UT]')) {
        await Promise.all(
          items.map(async (item) => {
            const { unique_topics } = await getTopicsUnique({ author_uid: Number(item) });
            data[item].unique_topics = unique_topics;
          }),
        );
      }

      if (scope.includes('[AD]')) {
        await Promise.all(
          items.map(async (item) => {
            const { addresses } = await getAddressesTopUnique({
              author_uid: Number(item),
              limit: 5,
            });
            data[item].addresses = addresses;
          }),
        );
      }

      if (scope.includes('[FT]')) {
        await Promise.all(
          items.map(async (item) => {
            const topics = await getUserTopTopics({
              author_uid: Number(item),
              from: sub(dateUTC, { days: 120 }).toISOString(),
              limit: 5,
            });
            data[item].topics = topics;
          }),
        );
      }

      return response.json({ result: 'success', message: null, data });
    } catch (error) {
      return response.json({
        result: 'fail',
        message: error.message || 'Something went wrong',
        data: null,
      });
    }
  }),
);

export default bpipRouter;
