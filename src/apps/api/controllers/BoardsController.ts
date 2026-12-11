import type { Request, Response } from 'express';

import Joi from 'joi';

import GetBoardsListService from '../../../modules/posts/services/GetBoardsListService';
import logger from '##/platform/logging/logger';

export default class BoardsController {
  public async index(request: Request, response: Response): Promise<Response> {
    const getBoardsList = new GetBoardsListService();

    const query = request.query as unknown as { raw: string };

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
      const data = await getBoardsList.execute(raw);

      return response.json({
        result: 'success',
        message: null,
        data,
      });
    } catch (error) {
      logger.error({
        error,
        controller: 'BoardsController',
      });
      return response
        .status(500)
        .json({ result: 'fail', message: 'Something went wrong', data: null });
    }
  }
}
