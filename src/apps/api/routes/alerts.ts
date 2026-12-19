import type { Request, Response } from 'express';

import { Router } from 'express';
import Joi from 'joi';

import { cache } from '##/platform/cache/cache';
import logger from '##/platform/logger';
import { asyncHandler } from '../middlewares/asyncHandler';

const alertsRouter = Router();

alertsRouter.get(
  '/',
  asyncHandler(async (_request: Request, response: Response) => {
    const alert = await cache.recover('alertMessage');

    return response.json({
      result: 'success',
      message: null,
      data: alert,
    });
  }),
);

alertsRouter.post(
  '/',
  asyncHandler(async (request: Request, response: Response) => {
    const body = request.body as { message?: string | null };

    const schemaValidation = Joi.object({
      message: Joi.string().allow('', null),
    });

    try {
      await schemaValidation.validateAsync(body);
    } catch (error) {
      return response.status(400).json({
        result: 'fail',
        message: error.details[0].message,
        data: null,
      });
    }

    try {
      await cache.save('alertMessage', body.message);

      return response.json({
        result: 'success',
        message: null,
        data: body.message,
      });
    } catch (error) {
      logger.error({ error, controller: 'alerts' });
      return response
        .status(500)
        .json({ result: 'fail', message: 'Something went wrong', data: null });
    }
  }),
);

export default alertsRouter;
