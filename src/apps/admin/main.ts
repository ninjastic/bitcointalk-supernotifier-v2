import 'dotenv/config';

import { closeCache } from '##/platform/cache/cache';
import { closeDatabase, connectDatabase } from '##/platform/db/client';
import logger from '##/platform/logger';
import { getForumScraperQueue } from '##/platform/queues/forum-scraper';
import { getTelegramQueue } from '##/platform/queues/telegram';

import { startAdminServer } from './app';
import { loadAdminSecurityConfig, validateAdminSecurityConfig } from './auth';

async function start(): Promise<void> {
  const config = loadAdminSecurityConfig();
  validateAdminSecurityConfig(config);

  await connectDatabase();
  const admin = startAdminServer({ config });

  logger.info(
    {
      host: config.host,
      port: admin.server.port,
      url: admin.url,
      authEnabled: Boolean(config.password),
    },
    `Admin panel listening at ${admin.url}`,
  );

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Shutting down admin panel');

    await admin.close();
    await Promise.allSettled([
      getTelegramQueue().close(),
      getForumScraperQueue().close(),
      closeCache(),
      closeDatabase(),
    ]);
    process.exit(0);
  };

  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
}

void start().catch((error) => {
  logger.fatal({ error }, 'Failed to start admin panel');
  process.exit(1);
});
