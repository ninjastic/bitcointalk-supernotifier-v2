import { sql } from 'drizzle-orm';
import {
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';

import { bigintString } from './columns';
import { users } from './users';

export const notificationTypeEnum = pgEnum('notification_type', [
  'post_mention',
  'merit',
  'tracked_topic',
  'tracked_board',
  'tracked_user',
  'tracked_phrase',
  'auto_track_topic_request',
  'remove_topic',
  'advanced_match',
  'sig_ban',
  'sig_ban_removed',
]);

export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id')
      .default(sql`uuid_generate_v4()`)
      .primaryKey(),
    telegram_id: bigintString('telegram_id')
      .notNull()
      .references(() => users.telegram_id),
    type: notificationTypeEnum('type').notNull(),
    dedupe_key: varchar('dedupe_key'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull(),
    created_at: timestamp('created_at').defaultNow().notNull(),
    updated_at: timestamp('updated_at')
      .defaultNow()
      .notNull()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex('notifications_dedupe_key_idx')
      .on(table.dedupe_key)
      .where(sql`${table.dedupe_key} IS NOT NULL`),
    index('notifications_telegram_id_idx').on(table.telegram_id),
    index('notifications_type_idx').on(table.type),
    index('notifications_created_at_idx').on(table.created_at.desc()),
    index('notifications_metadata_post_id_idx')
      .on(sql`(${table.metadata}->>'post_id')`)
      .where(sql`${table.metadata} ? 'post_id'`),
  ],
);

export const telegramOutbox = pgTable(
  'telegram_outbox',
  {
    job_id: varchar('job_id').primaryKey(),
    recipe: varchar('recipe').notNull(),
    payload: jsonb('payload').notNull(),
    created_at: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('telegram_outbox_created_idx').on(table.created_at)],
);

export const telegramTopicCategories = [
  'mentions',
  'merits',
  'topics',
  'users',
  'phrases',
  'boards',
] as const;

export const telegramTopics = pgTable(
  'telegram_topics',
  {
    telegram_id: bigintString('telegram_id')
      .notNull()
      .references(() => users.telegram_id, { onDelete: 'cascade' }),
    category: varchar('category', { enum: telegramTopicCategories }).notNull(),
    message_thread_id: integer('message_thread_id').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.telegram_id, table.category] }),
    uniqueIndex('telegram_topics_thread_idx').on(table.telegram_id, table.message_thread_id),
  ],
);
