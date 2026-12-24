import { sql } from 'drizzle-orm';
import {
  boolean,
  foreignKey,
  index,
  integer,
  pgTable,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';

import { bigintString } from './columns';
import { boards, posts } from './posts';
import { users } from './users';

export const trackedBoards = pgTable(
  'tracked_boards',
  {
    id: uuid('id')
      .default(sql`uuid_generate_v4()`)
      .primaryKey(),
    board_id: integer('board_id')
      .notNull()
      .references(() => boards.board_id),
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
    uniqueIndex('IDX_7da7625fd78ae286b228743fdd').on(table.board_id, table.telegram_id),
    index('tracked_boards_telegram_id_idx').on(table.telegram_id),
  ],
);

export const ignoredBoards = pgTable(
  'ignored_boards',
  {
    id: uuid('id')
      .default(sql`uuid_generate_v4()`)
      .primaryKey(),
    telegram_id: bigintString('telegram_id')
      .notNull()
      .references(() => users.telegram_id),
    board_id: integer('board_id')
      .notNull()
      .references(() => boards.board_id),
    created_at: timestamp('created_at').defaultNow().notNull(),
    updated_at: timestamp('updated_at')
      .defaultNow()
      .notNull()
      .$onUpdate(() => new Date()),
  },
  (table) => [uniqueIndex('IDX_bb84a5972a200ff7cd10dad750').on(table.telegram_id, table.board_id)],
);

export const trackedTopics = pgTable(
  'tracked_topics',
  {
    id: uuid('id')
      .default(sql`uuid_generate_v4()`)
      .primaryKey(),
    topic_id: integer('topic_id').notNull(),
    post_id: integer('post_id')
      .notNull()
      .references(() => posts.post_id, { onUpdate: 'cascade', onDelete: 'cascade' }),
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
    uniqueIndex('tracked_topics_telegram_id_topic_id_idx').on(table.telegram_id, table.topic_id),
    index('tracked_topics_topic_id_idx').on(table.topic_id),
  ],
);

export const trackedTopicsUsers = pgTable(
  'tracked_topics_users',
  {
    id: uuid('id')
      .default(sql`uuid_generate_v4()`)
      .primaryKey(),
    tracked_topic_id: integer('tracked_topic_id').notNull(),
    telegram_id: bigintString('telegram_id')
      .notNull()
      .references(() => users.telegram_id),
    username: varchar('username').notNull(),
    created_at: timestamp('created_at').defaultNow().notNull(),
    updated_at: timestamp('updated_at')
      .defaultNow()
      .notNull()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    foreignKey({
      columns: [table.telegram_id, table.tracked_topic_id],
      foreignColumns: [trackedTopics.telegram_id, trackedTopics.topic_id],
      name: 'tracked_topics_users_tracked_topic_fk',
    }).onDelete('cascade'),
    index('tracked_topics_users_telegram_id_idx').on(table.telegram_id),
    index('tracked_topics_users_tracked_topic_id_idx').on(table.tracked_topic_id),
    uniqueIndex('tracked_topics_users_chat_topic_user_unique').on(
      table.telegram_id,
      table.tracked_topic_id,
      sql`lower(btrim(${table.username}))`,
    ),
  ],
);

export const ignoredTopics = pgTable(
  'ignored_topics',
  {
    id: uuid('id')
      .default(sql`uuid_generate_v4()`)
      .primaryKey(),
    topic_id: integer('topic_id').notNull(),
    post_id: integer('post_id')
      .notNull()
      .references(() => posts.post_id, { onUpdate: 'cascade', onDelete: 'cascade' }),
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
    uniqueIndex('ignored_topics_telegram_id_topic_id_idx').on(table.telegram_id, table.topic_id),
    index('ignored_topics_topic_id_idx').on(table.topic_id),
  ],
);

export const trackedPhrases = pgTable(
  'tracked_phrases',
  {
    id: uuid('id')
      .default(sql`uuid_generate_v4()`)
      .primaryKey(),
    phrase: varchar('phrase').notNull(),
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
    index('tracked_phrases_telegram_id_idx').on(table.telegram_id),
    // A fixed-size key also supports phrases longer than a PostgreSQL btree entry.
    uniqueIndex('tracked_phrases_chat_phrase_unique').on(
      table.telegram_id,
      sql`md5(lower(btrim(${table.phrase})))`,
    ),
  ],
);

export const trackedUsers = pgTable(
  'tracked_users',
  {
    id: uuid('id')
      .default(sql`uuid_generate_v4()`)
      .primaryKey(),
    telegram_id: bigintString('telegram_id')
      .notNull()
      .references(() => users.telegram_id),
    username: varchar('username').notNull(),
    created_at: timestamp('created_at').defaultNow().notNull(),
    updated_at: timestamp('updated_at')
      .defaultNow()
      .notNull()
      .$onUpdate(() => new Date()),
    only_topics: boolean('only_topics').default(false).notNull(),
  },
  (table) => [uniqueIndex('IDX_fca84097a5baa3684ef923f918').on(table.telegram_id, table.username)],
);
