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
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull(),
    created_at: timestamp('created_at').defaultNow().notNull(),
    updated_at: timestamp('updated_at')
      .defaultNow()
      .notNull()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index('notifications_type_telegram_id_idx').on(table.type, table.telegram_id),
    index('notifications_type_telegram_author_idx').on(
      table.type,
      table.telegram_id,
      sql`((${table.metadata} ->> 'author'::text))`,
    ),
    index('notifications_type_telegram_board_id_idx').on(
      table.type,
      table.telegram_id,
      sql`((${table.metadata} ->> 'board_id'::text))`,
    ),
    index('notifications_type_telegram_phrase_idx').on(
      table.type,
      table.telegram_id,
      sql`((${table.metadata} ->> 'phrase'::text))`,
    ),
    index('notifications_type_telegram_post_id_idx').on(
      table.type,
      table.telegram_id,
      sql`((${table.metadata} ->> 'post_id'::text))`,
    ),
    index('notifications_type_telegram_topic_id_idx').on(
      table.type,
      table.telegram_id,
      sql`((${table.metadata} ->> 'topic_id'::text))`,
    ),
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
