import { sql } from 'drizzle-orm';
import {
  boolean,
  index,
  integer,
  pgTable,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';

import { bigintString } from './columns';

export const users = pgTable(
  'users',
  {
    id: uuid('id')
      .default(sql`uuid_generate_v4()`)
      .primaryKey(),
    user_id: integer('user_id'),
    username: varchar('username'),
    alternative_usernames: varchar('alternative_usernames').array().notNull(),
    telegram_id: bigintString('telegram_id').notNull(),
    enable_mentions: boolean('enable_mentions').notNull(),
    enable_merits: boolean('enable_merits').notNull(),
    blocked: boolean('blocked').default(false).notNull(),
    created_at: timestamp('created_at').defaultNow().notNull(),
    updated_at: timestamp('updated_at')
      .defaultNow()
      .notNull()
      .$onUpdate(() => new Date()),
    enable_modlogs: boolean('enable_modlogs').default(false).notNull(),
    is_group: boolean('is_group').default(false).notNull(),
    enable_auto_track_topics: boolean('enable_auto_track_topics').default(false).notNull(),
    enable_only_direct_mentions: boolean('enable_only_direct_mentions').default(false).notNull(),
    enable_ignore_nested_quotes: boolean('enable_ignore_nested_quotes').default(false).notNull(),
    enable_new_notifications: boolean('enable_new_notifications').default(false).notNull(),
    post_length: integer('post_length').default(150).notNull(),
    min_tracked_board_posts: integer('min_tracked_board_posts').default(1).notNull(),
    enable_topics: boolean('enable_topics').default(false).notNull(),
  },
  (table) => [uniqueIndex('uq_telegram_id').on(table.telegram_id)],
);

export const ignoredUsers = pgTable(
  'ignored_users',
  {
    id: uuid('id')
      .default(sql`uuid_generate_v4()`)
      .primaryKey(),
    username: varchar('username').notNull(),
    telegram_id: bigintString('telegram_id')
      .notNull()
      .references(() => users.telegram_id),
    created_at: timestamp('created_at').defaultNow().notNull(),
    updated_at: timestamp('updated_at')
      .defaultNow()
      .notNull()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex('ignored_users_telegram_id_username_idx').on(
      table.telegram_id,
      sql`lower(btrim(${table.username}))`,
    ),
  ],
);

export const notificationApiKeys = pgTable(
  'notification_apikeys',
  {
    id: uuid('id')
      .default(sql`uuid_generate_v4()`)
      .primaryKey(),
    api_key: varchar('api_key').notNull(),
    telegram_id: bigintString('telegram_id')
      .notNull()
      .references(() => users.telegram_id),
    created_at: timestamp('created_at').defaultNow().notNull(),
    updated_at: timestamp('updated_at')
      .defaultNow()
      .notNull()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex('UQ_5f5285dad94e5c4bfd84c138eb0').on(table.api_key),
    index('notification_apikeys_telegram_id_idx').on(table.telegram_id),
  ],
);
