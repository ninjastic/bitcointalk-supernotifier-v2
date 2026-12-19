import { afterCursor } from './cursor';
import type { Client } from '@elastic/elasticsearch';
import type { Database } from '##/platform/db/client';

import { asc, eq, sql } from 'drizzle-orm';

import { cache } from '##/platform/cache/cache';
import { posts, topics } from '##/platform/db/schema';
import baseLogger from '##/platform/logger';

interface RawTopic {
  topic_id: number;
  post_id: number;
  updated_at: string;
  posts_title: string;
  posts_author: string;
  posts_author_uid: number;
  posts_board_id: number | null;
  posts_date: Date;
  posts_created_at: Date;
  posts_updated_at: Date;
}

interface LastSyncState {
  lastId?: number;
  lastUpdatedAt: string;
}

export class SyncTopicsPipeline {
  private readonly logger = baseLogger.child({ pipeline: 'syncTopicsPipeline' });
  private readonly INDEX_NAME = 'topics_v2';
  private readonly POSTS_INDEX_NAME = 'posts_v3';
  private readonly INDEX_TEMPLATE_NAME = 'topics_template';
  private readonly SYNC_BATCH_SIZE = 10000;
  private readonly INDEX_BATCH_SIZE = 10;

  constructor(
    private readonly db: Database,
    private readonly esClient: Client,
  ) {}

  public async execute(): Promise<void> {
    try {
      await this.setupElasticsearchTemplate();
      await this.createOrUpdateIndex();
      await this.syncTopics();
    } catch (error) {
      this.logger.error({ error }, 'Error during synchronization');
    }
  }

  private async setupElasticsearchTemplate(): Promise<void> {
    try {
      await this.esClient.indices.putTemplate({
        name: this.INDEX_TEMPLATE_NAME,
        index_patterns: [this.INDEX_NAME],
        settings: {
          analysis: {
            analyzer: {
              autocomplete_analyzer: {
                type: 'custom',
                tokenizer: 'standard',
                filter: ['lowercase', 'autocomplete_filter'],
              },
              autocomplete_search_analyzer: {
                type: 'custom',
                tokenizer: 'standard',
                filter: ['lowercase'],
              },
            },
            filter: {
              autocomplete_filter: {
                type: 'edge_ngram',
                min_gram: 2,
                max_gram: 20,
              },
            },
          },
        },
        mappings: {
          properties: {
            topic_id: { type: 'integer' },
            post_id: { type: 'integer' },
            post: {
              properties: {
                title: {
                  type: 'text',
                  analyzer: 'autocomplete_analyzer',
                  search_analyzer: 'autocomplete_search_analyzer',
                  fields: { keyword: { type: 'keyword', ignore_above: 256 } },
                },
                author: { type: 'keyword' },
                author_uid: { type: 'integer' },
                date: { type: 'date' },
                board_id: { type: 'integer' },
                created_at: { type: 'date' },
                updated_at: { type: 'date' },
              },
            },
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

  private async batchProcessTopics(rows: RawTopic[]): Promise<void> {
    let bulkOperations: unknown[] = [];

    for (const topic of rows) {
      bulkOperations.push(
        { index: { _index: this.INDEX_NAME, _id: topic.topic_id.toString() } },
        {
          topic_id: topic.topic_id,
          post_id: topic.post_id,
          post: {
            title: topic.posts_title,
            author: topic.posts_author,
            author_uid: topic.posts_author_uid,
            date: topic.posts_date,
            board_id: topic.posts_board_id,
            created_at: topic.posts_created_at,
            updated_at: topic.posts_updated_at,
          },
        },
      );
    }

    const indexTopicsBulkChunks = [];
    for (let i = 0; i < bulkOperations.length; i += this.INDEX_BATCH_SIZE * 2) {
      const operations = bulkOperations.slice(i, i + this.INDEX_BATCH_SIZE * 2);
      indexTopicsBulkChunks.push(this.esClient.bulk({ operations, refresh: false }));
    }

    bulkOperations = [];

    for (const topic of rows) {
      bulkOperations.push(
        { update: { _index: this.POSTS_INDEX_NAME, _id: topic.post_id.toString() } },
        { doc: { is_topic_starter: true } },
      );
    }

    const updatePostsBulkChunks = [];
    for (let i = 0; i < bulkOperations.length; i += this.INDEX_BATCH_SIZE * 2) {
      const operations = bulkOperations.slice(i, i + this.INDEX_BATCH_SIZE * 2);
      updatePostsBulkChunks.push(this.esClient.bulk({ operations, refresh: false }));
    }

    const results = await Promise.all([...indexTopicsBulkChunks, ...updatePostsBulkChunks]);

    if (results.some((result) => result.errors)) {
      const erroredItems = results
        .flatMap((result) => result.items)
        .filter((item) => item.index?.error || item.update?.error)
        .map((item) => ({
          id: item.index?._id || item.update?._id,
          error: item.index?.error || item.update?.error,
          status: item.index?.status || item.update?.status,
        }));

      this.logger.error({ errored: erroredItems }, 'Index or update errored');
      throw new Error('Update or index errored');
    }
  }

  private async syncTopics(): Promise<void> {
    let { lastUpdatedAt, lastId } = (await cache.recover<LastSyncState>('topics-sync-state')) ?? {
      lastUpdatedAt: new Date(0).toISOString(),
    };

    let stop = false;

    while (!stop) {
      const rows = await this.db
        .select({
          topic_id: topics.topic_id,
          post_id: topics.post_id,
          updated_at: sql<string>`${topics.updated_at}::text`,
          posts_title: posts.title,
          posts_author: posts.author,
          posts_author_uid: posts.author_uid,
          posts_board_id: posts.board_id,
          posts_date: posts.date,
          posts_created_at: posts.created_at,
          posts_updated_at: posts.updated_at,
        })
        .from(topics)
        .innerJoin(posts, eq(topics.post_id, posts.post_id))
        .where(afterCursor(topics.updated_at, topics.topic_id, lastUpdatedAt, lastId))
        .orderBy(asc(topics.updated_at), asc(topics.topic_id))
        .limit(this.SYNC_BATCH_SIZE);

      if (rows.length) {
        await this.batchProcessTopics(rows);
        lastId = rows.at(-1)!.topic_id;
        lastUpdatedAt = rows.at(-1)!.updated_at;

        await cache.save('topics-sync-state', { lastUpdatedAt, lastId });
        this.logger.debug(`Processed ${rows.length} topics. Last updated_at: ${lastUpdatedAt}`);
      }

      if (rows.length < this.SYNC_BATCH_SIZE) {
        this.logger.debug('Synchronization is up to date');
        stop = true;
      }
    }
  }
}
