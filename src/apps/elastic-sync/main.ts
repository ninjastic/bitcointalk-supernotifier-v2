import 'dotenv/config';
import { hideBin } from 'yargs/helpers';
import yargs from 'yargs/yargs';

import { cache } from '##/platform/cache/cache';
import { connectDatabase } from '##/platform/db/client';
import { getElasticClient } from '##/platform/elastic/client';
import logger from '##/platform/logger';

import { SyncBoardsPipeline } from './pipelines/sync-boards';
import { SyncMeritsPipeline } from './pipelines/sync-merits';
import { SyncModlogPipeline } from './pipelines/sync-modlog';
import { SyncPostsPipeline } from './pipelines/sync-posts';
import { SyncPostsAddressesPipeline } from './pipelines/sync-posts-addresses';
import { SyncPostsHistoryPipeline } from './pipelines/sync-posts-history';
import { SyncPostsVersionsPipeline } from './pipelines/sync-posts-versions';
import { SyncTopicsPipeline } from './pipelines/sync-topics';

async function syncAll() {
  const argv = yargs(hideBin(process.argv))
    .option('bootstrap', {
      type: 'boolean',
      default: false,
    })
    .option('exitAfter', {
      type: 'boolean',
      default: false,
    })
    .option('lastPostId', {
      type: 'number',
      requiresArg: true,
    })
    .check(({ bootstrap, exitAfter, lastPostId }) => {
      if (!bootstrap && (exitAfter || lastPostId !== undefined)) {
        throw new Error('--exitAfter and --lastPostId require --bootstrap');
      }
      return true;
    })
    .parseSync();

  const { bootstrap, lastPostId, exitAfter } = argv;

  const esClient = getElasticClient();
  const db = await connectDatabase();

  const syncPostsPipeline = new SyncPostsPipeline(db, esClient);
  const syncPostsVersionsPipeline = new SyncPostsVersionsPipeline(db, esClient);
  const syncMeritsPipeline = new SyncMeritsPipeline(db, esClient);
  const syncModlogPipeline = new SyncModlogPipeline(db, esClient);
  const syncTopicsPipeline = new SyncTopicsPipeline(db, esClient);
  const syncPostsHistoryPipeline = new SyncPostsHistoryPipeline(db, esClient);
  const syncPostsAddressesPipeline = new SyncPostsAddressesPipeline(db, esClient);
  const syncBoardsPipeline = new SyncBoardsPipeline(db, esClient);

  if (bootstrap) {
    logger.info('Starting bootstrap synchronization');

    const syncPostsLastState = await syncPostsPipeline.execute(bootstrap, lastPostId);
    const syncPostsVersionsLastState = await syncPostsVersionsPipeline.execute(bootstrap);
    const syncMeritsLastState = await syncMeritsPipeline.execute(bootstrap);

    await cache.save('syncState:posts', syncPostsLastState);
    await cache.save('syncState:posts-versions', syncPostsVersionsLastState);
    await cache.save('syncState:merits', syncMeritsLastState);

    logger.info(
      { syncPostsLastState, syncPostsVersionsLastState, syncMeritsLastState },
      'Bootstrap synchronization completed',
    );

    if (exitAfter) {
      process.exit(0);
    }
  }

  while (true) {
    await syncPostsPipeline.execute();
    await syncPostsVersionsPipeline.execute();
    await syncMeritsPipeline.execute();
    await syncModlogPipeline.execute();
    await syncTopicsPipeline.execute();
    await syncPostsHistoryPipeline.execute();
    await syncPostsAddressesPipeline.execute();
    await syncBoardsPipeline.execute();

    await new Promise((resolve) => setTimeout(resolve, 1000 * 60 * 1));
  }
}

void syncAll();
