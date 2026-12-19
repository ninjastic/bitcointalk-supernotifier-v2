import { afterCursor } from './cursor';
import type { Client } from '@elastic/elasticsearch';
import type { Database } from '##/platform/db/client';

import { asc, eq, sql } from 'drizzle-orm';

import { cache } from '##/platform/cache/cache';
import { posts, postsAddresses } from '##/platform/db/schema';
import baseLogger from '##/platform/logger';

interface LastSyncState {
  lastId?: string;
  lastUpdatedAt: string;
}

interface AddressSyncRow {
  id: string;
  address: string;
  coin: string;
  updated_at: string;
  post_id: number;
  topic_id: number;
  title: string;
  author: string;
  author_uid: number;
  board_id: number | null;
  date: Date;
  archive: boolean | null;
}

export class SyncPostsAddressesPipeline {
  private readonly logger = baseLogger.child({ pipeline: 'syncPostsAddressesPipeline' });
  private readonly INDEX_NAME = 'posts_addresses';
  private readonly INDEX_TEMPLATE_NAME = 'posts_addresses_template';
  private readonly SYNC_BATCH_SIZE = 30000;
  private readonly INDEX_BATCH_SIZE = 10;

  constructor(
    private readonly db: Database,
    private readonly esClient: Client,
  ) {}

  public async execute(): Promise<void> {
    try {
      await this.setupElasticsearchTemplate();
      await this.createOrUpdateIndex();
      await this.syncAddresses();
    } catch (error) {
      this.logger.error({ error: error.message }, 'Error during synchronization');
    }
  }

  private async setupElasticsearchTemplate(): Promise<void> {
    try {
      await this.esClient.indices.putTemplate({
        name: this.INDEX_TEMPLATE_NAME,
        index_patterns: [this.INDEX_NAME],
        mappings: {
          properties: {
            id: { type: 'text', fields: { keyword: { type: 'keyword', ignore_above: 256 } } },
            address: { type: 'text', fields: { keyword: { type: 'keyword', ignore_above: 256 } } },
            coin: { type: 'text', fields: { keyword: { type: 'keyword', ignore_above: 256 } } },
            post_id: { type: 'integer' },
            topic_id: { type: 'integer' },
            title: { type: 'text', fields: { keyword: { type: 'keyword', ignore_above: 256 } } },
            author: { type: 'text', fields: { keyword: { type: 'keyword', ignore_above: 256 } } },
            author_uid: { type: 'integer' },
            board_id: { type: 'integer' },
            date: { type: 'date' },
            archive: { type: 'boolean' },
            updated_at: { type: 'date' },
          },
        },
      });
      this.logger.debug(
        `Elasticsearch template '${this.INDEX_TEMPLATE_NAME}' created or updated successfully.`,
      );
    } catch (error) {
      this.logger.error({ error }, 'Error creating Elasticsearch template');
      throw error;
    }
  }

  private async createOrUpdateIndex(): Promise<void> {
    try {
      const indexExists = await this.esClient.indices.exists({ index: this.INDEX_NAME });
      if (!indexExists.valueOf()) {
        await this.esClient.indices.create({ index: this.INDEX_NAME });
        this.logger.debug(`Index '${this.INDEX_NAME}' created successfully.`);
      } else {
        this.logger.debug(`Index '${this.INDEX_NAME}' already exists.`);
      }
    } catch (error) {
      this.logger.error({ error }, 'Error creating or checking index');
      throw error;
    }
  }

  private async batchProcessAddresses(rows: AddressSyncRow[]): Promise<void> {
    const esBulkContent = rows.flatMap((address) => [
      { index: { _index: this.INDEX_NAME, _id: address.id } },
      {
        id: address.id,
        address: address.address,
        coin: address.coin,
        post_id: address.post_id,
        topic_id: address.topic_id,
        title: address.title,
        author: address.author,
        author_uid: address.author_uid,
        board_id: address.board_id,
        date: address.date,
        archive: address.archive,
        updated_at: new Date(address.updated_at).toISOString(),
      },
    ]);

    const batchSize = Math.ceil(esBulkContent.length / this.INDEX_BATCH_SIZE);
    const bulkPromises = [];
    for (let i = 0; i < esBulkContent.length; i += batchSize * 2) {
      bulkPromises.push(
        this.esClient.bulk({
          operations: esBulkContent.slice(i, i + batchSize * 2),
          refresh: false,
        }),
      );
    }

    const results = await Promise.all(bulkPromises);
    if (results.some((result) => result.errors)) {
      const erroredItems = results
        .flatMap((result) => result.items)
        .filter(
          (item) =>
            item.index?.error || item.create?.error || item.update?.error || item.delete?.error,
        )
        .map((item) => ({
          id: item.index?._id,
          error:
            item.index?.error || item.create?.error || item.update?.error || item.delete?.error,
          status: item.index?.status,
        }));

      this.logger.error({ errored: erroredItems }, 'Index errored');
      throw new Error('Index errored');
    }
  }

  private async syncAddresses(): Promise<void> {
    let { lastUpdatedAt, lastId } = (await cache.recover<LastSyncState>(
      'posts-addresses-sync-state',
    )) ?? {
      lastUpdatedAt: new Date(0).toISOString(),
    };

    let stop = false;

    while (!stop) {
      const rows = await this.db
        .select({
          id: postsAddresses.id,
          address: postsAddresses.address,
          coin: postsAddresses.coin,
          updated_at: sql<string>`${postsAddresses.updated_at}::text`,
          post_id: posts.post_id,
          topic_id: posts.topic_id,
          title: posts.title,
          author: posts.author,
          author_uid: posts.author_uid,
          board_id: posts.board_id,
          date: posts.date,
          archive: posts.archive,
        })
        .from(postsAddresses)
        .innerJoin(posts, eq(postsAddresses.post_id, posts.post_id))
        .where(afterCursor(postsAddresses.updated_at, postsAddresses.id, lastUpdatedAt, lastId))
        .orderBy(asc(postsAddresses.updated_at), asc(postsAddresses.id))
        .limit(this.SYNC_BATCH_SIZE);

      if (rows.length) {
        await this.batchProcessAddresses(rows);
        lastId = rows.at(-1)!.id;
        lastUpdatedAt = rows.at(-1)!.updated_at;

        await cache.save('posts-addresses-sync-state', { lastUpdatedAt, lastId });
        this.logger.debug(`Processed ${rows.length} addresses. Last updated_at: ${lastUpdatedAt}`);
      }

      if (rows.length < this.SYNC_BATCH_SIZE) {
        this.logger.debug('Synchronization is up to date');
        stop = true;
      }
    }
  }
}
