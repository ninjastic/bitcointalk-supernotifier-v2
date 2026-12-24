import { Router } from 'express';

import { getNotificationCounts } from '##/domain/notifications/notifications';
import { cache } from '##/platform/cache/cache';
import { asyncHandler } from '../middlewares/asyncHandler';

const metaRouter = Router();

interface MetaResponse {
  result: 'success';
  message: null;
  data: { mentions: number; merits: number; total: number };
}

let inFlightMeta: Promise<MetaResponse> | null = null;

async function loadMeta(): Promise<MetaResponse> {
  if (!inFlightMeta) {
    inFlightMeta = getNotificationCounts()
      .then(async (data): Promise<MetaResponse> => {
        const result: MetaResponse = { result: 'success', message: null, data };
        await cache.save('apiMeta', result, 'EX', 300);
        return result;
      })
      .finally(() => {
        inFlightMeta = null;
      });
  }
  return inFlightMeta;
}

metaRouter.get(
  '/',
  asyncHandler(async (_request, response) => {
    const cached = await cache.recover<MetaResponse>('apiMeta');
    if (cached) return response.json(cached);

    return response.json(await loadMeta());
  }),
);

export default metaRouter;
