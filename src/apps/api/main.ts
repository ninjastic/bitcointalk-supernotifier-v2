import 'reflect-metadata';
import 'dotenv/config';
import type { Express } from 'express';

import bodyParser from 'body-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { createConnection } from 'typeorm';

import '##/platform/container';
import loggerHttp from './middlewares/loggerHttp';
import { heavyConcurrencyLimiter, lightConcurrencyLimiter } from './middlewares/concurrencyLimiter';
import {
  heavyPerIpRateLimiter,
  publicGlobalRateLimiter,
  publicPerIpRateLimiter,
} from './middlewares/rateLimiter';
import { parseTrustProxy } from './middlewares/routeTier';
import routes from './routes';

class Server {
  app: Express;

  constructor() {
    this.app = express();
    this.app.set('trust proxy', parseTrustProxy(process.env.API_TRUST_PROXY));
    this.middlewares();
    this.app.use(routes);

    createConnection().then(() => {
      this.app.listen(3333);
    });
  }

  middlewares() {
    this.app.use(helmet());
    this.app.use(bodyParser.json());
    this.app.use(cors());
    this.app.use(publicPerIpRateLimiter);
    this.app.use(heavyPerIpRateLimiter);
    this.app.use(publicGlobalRateLimiter);
    this.app.use(heavyConcurrencyLimiter);
    this.app.use(lightConcurrencyLimiter);

    if (process.env.NODE_ENV !== 'development') {
      this.app.use(loggerHttp);
    }
  }
}

export default new Server();
