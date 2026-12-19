import { Router } from 'express';

import { cache } from '##/platform/cache/cache';
import { getElasticClient } from '##/platform/elastic/client';
import { asyncHandler } from '../middlewares/asyncHandler';

const metaRouter = Router();

async function countNotifications(index: string): Promise<number> {
  const result = await getElasticClient().search<unknown, { notifications: { value: number } }>({
    index,
    size: 0,
    aggs: {
      notifications: {
        sum: {
          // Older documents may contain recipients instead of a count, or neither.
          script: {
            source: `
              if (doc.containsKey('notification_count') && doc['notification_count'].size() > 0) {
                return doc['notification_count'].value;
              }
              return doc.containsKey('notified_to') ? doc['notified_to'].size() : 0;
            `,
          },
        },
      },
    },
  });
  return result.aggregations.notifications.value;
}

metaRouter.get(
  '/',
  asyncHandler(async (_request, response) => {
    const cached = await cache.recover('apiMeta');
    if (cached) return response.json(cached);

    const [mentions, merits] = await Promise.all([
      countNotifications('posts'),
      countNotifications('merits'),
    ]);
    const result = {
      result: 'success',
      message: null,
      data: { mentions, merits, total: mentions + merits },
    };

    await cache.save('apiMeta', result, 'EX', 300);
    return response.json(result);
  }),
);

export default metaRouter;
