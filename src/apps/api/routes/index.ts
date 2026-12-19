import { type ErrorRequestHandler, Router } from 'express';

import logger from '##/platform/logger';

import { notificationRateLimiter } from '../middlewares/rateLimiter';
import addressesRouter from './addresses';
import alertsRouter from './alerts';
import boardsRouter from './boards';
import bpipRouter from './bpip';
import meritsRouter from './merits';
import metaRouter from './meta';
import notFoundRouter from './not-found';
import notificationRouter from './notification';
import postsRouter from './posts';
import usersRouter from './users';

const routes = Router();

routes.use('/posts', postsRouter);
routes.use('/addresses', addressesRouter);
routes.use('/users', usersRouter);
routes.use('/boards', boardsRouter);
routes.use('/alerts', alertsRouter);
routes.use('/merits', meritsRouter);
routes.use('/bpip', bpipRouter);
routes.use('/meta', metaRouter);
routes.use('/notification', notificationRateLimiter, notificationRouter);

routes.use(notFoundRouter);

const handleError: ErrorRequestHandler = (error, request, response, next) => {
  if (response.headersSent) return next(error);
  logger.error({ error, path: request.path }, 'API request failed');
  response.status(500).json({ result: 'fail', message: 'Something went wrong', data: null });
};

routes.use(handleError);

export default routes;
