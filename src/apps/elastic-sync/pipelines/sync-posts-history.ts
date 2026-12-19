import { afterCursor } from './cursor';
import type { Client } from '@elastic/elasticsearch';
import type { Database } from '##/platform/db/client';

import { asc, eq, sql } from 'drizzle-orm';

import { cache } from '##/platform/cache/cache';
import { posts, postsHistory } from '##/platform/db/schema';
import baseLogger from '##/platform/logger';

interface LastSyncState {
  lastId?: string;
  lastUpdatedAt: string;
}

interface HistorySyncRow {
  id: string;
  post_id: number;
  topic_id: number;
  author: string;
  author_uid: number;
  title: string;
  content: string;
  board_id: number | null;
  date: Date;
  version: number;
  deleted: boolean;
  created_at: Date;
  updated_at: string;
}

export class SyncPostsHistoryPipeline {
  private readonly logger = baseLogger.child({ pipeline: 'syncPostsHistoryPipeline' });
  private readonly INDEX_NAME = 'posts_history';
  private readonly INDEX_TEMPLATE_NAME = 'posts_history_template';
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
      await this.syncHistory();
    } catch (error) {
      this.logger.error({ error }, 'Error during synchronization');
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
            post_id: { type: 'integer' },
            topic_id: { type: 'integer' },
            author: { type: 'text', fields: { keyword: { type: 'keyword', ignore_above: 256 } } },
            author_uid: { type: 'integer' },
            title: { type: 'text', fields: { keyword: { type: 'keyword', ignore_above: 256 } } },
            content: { type: 'text', fields: { keyword: { type: 'keyword', ignore_above: 256 } } },
            board_id: { type: 'integer' },
            date: { type: 'date' },
            version: { type: 'text', fields: { keyword: { type: 'keyword', ignore_above: 256 } } },
            deleted: { type: 'boolean' },
            created_at: { type: 'date' },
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

  private async batchProcessHistory(rows: HistorySyncRow[]): Promise<void> {
    const esBulkContent = rows.flatMap((history) => [
      { index: { _index: this.INDEX_NAME, _id: history.id } },
      {
        id: history.id,
        post_id: history.post_id,
        topic_id: history.topic_id,
        author: history.author,
        author_uid: history.author_uid,
        title: history.title,
        content: history.content,
        board_id: history.board_id,
        date: history.date,
        version: history.version,
        deleted: history.deleted,
        created_at: history.created_at,
        updated_at: new Date(history.updated_at).toISOString(),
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

  private async syncHistory(): Promise<void> {
    let { lastUpdatedAt, lastId } = (await cache.recover<LastSyncState>(
      'posts-history-sync-state',
    )) ?? {
      lastUpdatedAt: new Date(0).toISOString(),
    };

    let stop = false;

    while (!stop) {
      const rows = await this.db
        .select({
          id: postsHistory.id,
          post_id: postsHistory.post_id,
          topic_id: posts.topic_id,
          author: posts.author,
          author_uid: posts.author_uid,
          title: postsHistory.title,
          content: postsHistory.content,
          board_id: postsHistory.board_id,
          date: postsHistory.date,
          version: postsHistory.version,
          deleted: postsHistory.deleted,
          created_at: postsHistory.created_at,
          updated_at: sql<string>`${postsHistory.updated_at}::text`,
        })
        .from(postsHistory)
        .innerJoin(posts, eq(postsHistory.post_id, posts.post_id))
        .where(afterCursor(postsHistory.updated_at, postsHistory.id, lastUpdatedAt, lastId))
        .orderBy(asc(postsHistory.updated_at), asc(postsHistory.id))
        .limit(this.SYNC_BATCH_SIZE);

      if (rows.length) {
        await this.batchProcessHistory(rows);
        lastId = rows.at(-1)!.id;
        lastUpdatedAt = rows.at(-1)!.updated_at;

        await cache.save('posts-history-sync-state', { lastUpdatedAt, lastId });
        this.logger.debug(
          `Processed ${rows.length} history records. Last updated_at: ${lastUpdatedAt}`,
        );
      }

      if (rows.length < this.SYNC_BATCH_SIZE) {
        this.logger.debug('Synchronization is up to date');
        stop = true;
      }
    }
  }
}
