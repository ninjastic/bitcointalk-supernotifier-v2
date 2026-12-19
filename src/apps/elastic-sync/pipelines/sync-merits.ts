import { afterCursor } from './cursor';
import type { Client } from '@elastic/elasticsearch';
import type { Database } from '##/platform/db/client';

import { asc, eq, sql } from 'drizzle-orm';

import { cache } from '##/platform/cache/cache';
import { merits, posts } from '##/platform/db/schema';
import baseLogger from '##/platform/logger';

interface RawMerit {
  date_cursor: string;
  id: string;
  amount: number;
  sender: string;
  sender_uid: number;
  receiver: string;
  receiver_uid: number;
  date: Date;
  post_id: number;
  topic_id: number;
  updated_at: string;
  notification_count: number;
  post_title: string;
  post_board_id: number | null;
}

interface LastSyncState {
  lastId?: string;
  lastUpdatedAt: string;
  lastDate: string;
}

interface PostDocMerit {
  id: string;
  amount: number;
  sender: string;
  sender_uid: number;
  receiver: string;
  receiver_uid: number;
  date: Date;
}

export class SyncMeritsPipeline {
  private readonly logger = baseLogger.child({ pipeline: 'syncMeritsPipeline' });
  private readonly INDEX_NAME = 'merits';
  private readonly POSTS_INDEX_NAME = 'posts_v3';
  private readonly INDEX_TEMPLATE_NAME = 'merits_template';
  private readonly SYNC_BATCH_SIZE = 10000;
  private readonly INDEX_BATCH_SIZE = 200;

  constructor(
    private readonly db: Database,
    private readonly esClient: Client,
  ) {}

  public async execute(bootstrap?: boolean): Promise<LastSyncState | undefined> {
    try {
      await this.setupElasticsearchTemplate();
      await this.createOrUpdateIndex();
      return await this.syncMerits(bootstrap);
    } catch (error) {
      this.logger.error({ error }, 'Error during synchronization');
      if (bootstrap) throw error;
      return undefined;
    }
  }

  private async setupElasticsearchTemplate(): Promise<void> {
    try {
      await this.esClient.indices.putTemplate({
        name: this.INDEX_TEMPLATE_NAME,
        index_patterns: [this.INDEX_NAME],
        settings: {
          analysis: {
            normalizer: {
              lowercase_normalizer: {
                type: 'custom',
                filter: ['lowercase'],
              },
            },
          },
        },
        mappings: {
          properties: {
            id: { type: 'keyword' },
            amount: { type: 'integer' },
            post_id: { type: 'integer' },
            topic_id: { type: 'integer' },
            title: {
              type: 'text',
              fields: { keyword: { type: 'keyword', ignore_above: 256 } },
            },
            receiver: {
              type: 'keyword',
              fields: { lowercase: { type: 'keyword', normalizer: 'lowercase_normalizer' } },
            },
            receiver_uid: { type: 'integer' },
            sender: {
              type: 'keyword',
              fields: { lowercase: { type: 'keyword', normalizer: 'lowercase_normalizer' } },
            },
            sender_uid: { type: 'integer' },
            board_id: { type: 'integer' },
            date: { type: 'date' },
            updated_at: { type: 'date' },
            notification_count: { type: 'integer' },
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

  private async batchProcessMerit(rows: RawMerit[]): Promise<void> {
    let bulkOperations: unknown[] = [];
    const postsToUpdateMap = new Map<number, PostDocMerit[]>();

    for (const merit of rows) {
      bulkOperations.push(
        { update: { _index: this.INDEX_NAME, _id: merit.id } },
        {
          doc: {
            amount: merit.amount,
            post_id: merit.post_id,
            topic_id: merit.topic_id,
            title: merit.post_title,
            receiver: merit.receiver,
            receiver_uid: merit.receiver_uid,
            sender: merit.sender,
            sender_uid: merit.sender_uid,
            board_id: merit.post_board_id,
            date: merit.date,
            updated_at: new Date(merit.updated_at).toISOString(),
            notification_count: merit.notification_count,
          },
          doc_as_upsert: true,
        },
      );
    }

    const meritBulkPromises = [];
    for (let i = 0; i < bulkOperations.length; i += this.INDEX_BATCH_SIZE * 2) {
      const operations = bulkOperations.slice(i, i + this.INDEX_BATCH_SIZE * 2);
      meritBulkPromises.push(this.esClient.bulk({ operations, refresh: false }));
    }

    for (const merit of rows) {
      const newMerit: PostDocMerit = {
        id: merit.id,
        amount: merit.amount,
        sender: merit.sender,
        sender_uid: merit.sender_uid,
        receiver: merit.receiver,
        receiver_uid: merit.receiver_uid,
        date: merit.date,
      };
      postsToUpdateMap.set(merit.post_id, [
        ...(postsToUpdateMap.get(merit.post_id) ?? []),
        newMerit,
      ]);
    }

    bulkOperations = [];

    for (const [postId, newMerits] of postsToUpdateMap.entries()) {
      bulkOperations.push(
        { update: { _index: this.POSTS_INDEX_NAME, _id: postId.toString() } },
        {
          script: {
            source: `
            if (ctx._source.merits == null) { 
              ctx._source.merits = params.newMerits; 
            } else { 
              def existingMeritIds = new HashSet(ctx._source.merits.stream().map(m -> m.id).collect(Collectors.toList()));
              for (newMerit in params.newMerits) { 
                if (!existingMeritIds.contains(newMerit.id)) { 
                  ctx._source.merits.add(newMerit); 
                } 
              } 
            }
            int sum = 0;
            if (ctx._source.merits != null && ctx._source.merits.size() > 0) {
              for (merit in ctx._source.merits) {
                sum += merit.amount;
              }
              ctx._source.merits_sum = sum;
            }
          `,
            lang: 'painless',
            params: { newMerits },
          },
        },
      );
    }

    const postBulkPromises = [];
    for (let i = 0; i < bulkOperations.length; i += this.INDEX_BATCH_SIZE * 2) {
      const operations = bulkOperations.slice(i, i + this.INDEX_BATCH_SIZE * 2);
      postBulkPromises.push(this.esClient.bulk({ operations, refresh: false }));
    }

    const results = await Promise.all([...meritBulkPromises, ...postBulkPromises]);

    if (results.some((result) => result.errors)) {
      const erroredItems = results
        .flatMap((result) => result.items)
        .filter((item) => item.update?.error)
        .map((item) => ({
          id: item.update?._id,
          error: item.update?.error,
          status: item.update?.status,
        }));

      this.logger.error({ errored: erroredItems }, 'Update errored');
      throw new Error('Update errored');
    }
  }

  private async getMeritsToSync(
    type: 'updated_at' | 'date',
    last: string,
    lastId?: string,
  ): Promise<RawMerit[]> {
    const condition =
      type === 'updated_at'
        ? afterCursor(merits.updated_at, merits.id, last, lastId)
        : afterCursor(merits.date, merits.id, last, lastId, true);
    const orderCol = type === 'updated_at' ? asc(merits.updated_at) : asc(merits.date);

    return this.db
      .select({
        id: merits.id,
        amount: merits.amount,
        sender: merits.sender,
        sender_uid: merits.sender_uid,
        receiver: merits.receiver,
        receiver_uid: merits.receiver_uid,
        date: merits.date,
        date_cursor: sql<string>`${merits.date}::text`,
        post_id: merits.post_id,
        topic_id: merits.topic_id,
        updated_at: sql<string>`${merits.updated_at}::text`,
        notification_count: sql<number>`cardinality(${merits.notified_to})`,
        post_title: posts.title,
        post_board_id: posts.board_id,
      })
      .from(merits)
      .innerJoin(posts, eq(merits.post_id, posts.post_id))
      .where(condition)
      .orderBy(orderCol, asc(merits.id))
      .limit(this.SYNC_BATCH_SIZE);
  }

  private async syncMerits(bootstrap?: boolean): Promise<LastSyncState> {
    let lastId: string | undefined;
    let lastUpdatedAt: string;
    let lastDate: string;

    if (bootstrap) {
      lastUpdatedAt = new Date(0).toISOString();
      lastDate = new Date(0).toISOString();
    } else {
      ({ lastUpdatedAt, lastDate, lastId } = (await cache.recover<LastSyncState>(
        'syncState:merits',
      )) ?? {
        lastUpdatedAt: new Date(0).toISOString(),
        lastDate: new Date(0).toISOString(),
      });
    }

    const lastSync = bootstrap
      ? { type: 'date' as 'date' | 'updated_at', last: lastDate }
      : { type: 'updated_at' as 'date' | 'updated_at', last: lastUpdatedAt };

    let stop = false;
    let lastState = { lastUpdatedAt, lastDate, lastId };

    while (!stop) {
      const rows = await this.getMeritsToSync(lastSync.type, lastSync.last, lastId);

      if (rows.length) {
        await this.batchProcessMerit(rows);
        lastId = rows.at(-1)!.id;
        lastUpdatedAt = rows.at(-1)!.updated_at;
        lastDate = rows.at(-1)!.date_cursor;

        lastSync.last = lastSync.type === 'updated_at' ? lastUpdatedAt : lastDate;

        if (!bootstrap) {
          await cache.save('syncState:merits', { lastUpdatedAt, lastDate, lastId });
        }

        this.logger.debug(
          `Processed ${rows.length} merits. Last updated_at: ${lastUpdatedAt} | Last date: ${lastDate}`,
        );
      }

      if (rows.length < this.SYNC_BATCH_SIZE) {
        lastState = { lastUpdatedAt, lastDate, lastId };
        this.logger.debug('Synchronization is up to date');
        stop = true;
      }
    }

    return lastState;
  }
}
