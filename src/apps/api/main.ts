import 'dotenv/config';
import type http from 'node:http';

import bodyParser from 'body-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';

import { closeCache } from '##/platform/cache/cache';
import { closeDatabase, connectDatabase } from '##/platform/db/client';
import logger from '##/platform/logger';

import { heavyConcurrencyLimiter, lightConcurrencyLimiter } from './middlewares/concurrencyLimiter';
import loggerHttp from './middlewares/loggerHttp';
import {
  heavyPerIpRateLimiter,
  publicGlobalRateLimiter,
  publicPerIpRateLimiter,
} from './middlewares/rateLimiter';
import { parseTrustProxy } from './middlewares/routeTier';
import routes from './routes';

const app = express();

app.set('trust proxy', parseTrustProxy(process.env.API_TRUST_PROXY));
app.use(helmet());
app.use(bodyParser.json());
app.use(cors());
app.use(publicPerIpRateLimiter);
app.use(heavyPerIpRateLimiter);
app.use(publicGlobalRateLimiter);
app.use(heavyConcurrencyLimiter);
app.use(lightConcurrencyLimiter);

if (process.env.NODE_ENV !== 'development') {
  app.use(loggerHttp);
}

app.use(routes);

let server: http.Server | undefined;
let shuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'Shutting down API server');

  if (server) {
    await new Promise<void>((resolve) => {
      server!.close(() => resolve());
    });
  }

  await Promise.allSettled([closeDatabase(), closeCache()]);
  process.exit(0);
}

async function start(): Promise<void> {
  await connectDatabase();
  const port = Number(process.env.API_PORT || 3333);
  server = app.listen(port, () => {
    logger.info({ port }, 'API server listening');
  });
}

process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});

process.on('SIGINT', () => {
  void shutdown('SIGINT');
});

void start().catch((error) => {
  logger.fatal({ error }, 'Failed to start API server');
  process.exit(1);
});

export default app;
