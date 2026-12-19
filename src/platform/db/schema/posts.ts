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

export const boards = pgTable(
  'boards',
  {
    id: uuid('id')
      .default(sql`uuid_generate_v4()`)
      .primaryKey(),
    board_id: integer('board_id').notNull(),
    name: varchar('name').notNull(),
    parent_id: integer('parent_id'),
    created_at: timestamp('created_at').defaultNow().notNull(),
    updated_at: timestamp('updated_at')
      .defaultNow()
      .notNull()
      .$onUpdate(() => new Date()),
  },
  (table) => [uniqueIndex('UQ_82bb5f65adefd484a93936c130e').on(table.board_id)],
);

export const posts = pgTable(
  'posts',
  {
    id: uuid('id')
      .default(sql`uuid_generate_v4()`)
      .primaryKey(),
    post_id: integer('post_id').notNull(),
    topic_id: integer('topic_id').notNull(),
    title: varchar('title').notNull(),
    author: varchar('author').notNull(),
    author_uid: integer('author_uid').notNull(),
    content: varchar('content').notNull(),
    date: timestamp('date', { withTimezone: true }).notNull(),
    boards: varchar('boards').array().notNull(),
    notified: boolean('notified').default(false).notNull(),
    notified_to: bigintString('notified_to').array().notNull(),
    checked: boolean('checked').default(false).notNull(),
    archive: boolean('archive').default(false),
    created_at: timestamp('created_at').defaultNow().notNull(),
    updated_at: timestamp('updated_at')
      .defaultNow()
      .notNull()
      .$onUpdate(() => new Date()),
    board_id: integer('board_id'),
  },
  (table) => [
    uniqueIndex('UQ_e55cc433639d0e21c3dbf637bce').on(table.post_id),
    index('IDX_34720d240a6956e2d3b91f93a8').on(table.topic_id),
    index('IDX_ee681dfe74e0047414b0f1c20c').on(table.author_uid),
    index('posts_author_idx').on(sql`lower((${table.author})::text)`),
    index('posts_checked_archive_idx')
      .on(table.checked, table.archive)
      .where(sql`${table.checked} = false AND ${table.archive} = false`),
    index('posts_date_idx').on(table.date),
    index('posts_updated_at_idx').on(table.updated_at),
  ],
);

export const topics = pgTable(
  'topics',
  {
    id: uuid('id')
      .default(sql`uuid_generate_v4()`)
      .primaryKey(),
    topic_id: integer('topic_id').notNull(),
    post_id: integer('post_id')
      .notNull()
      .references(() => posts.post_id),
    created_at: timestamp('created_at').defaultNow().notNull(),
    updated_at: timestamp('updated_at')
      .defaultNow()
      .notNull()
      .$onUpdate(() => new Date()),
    notification_pending: boolean('notification_pending').default(true).notNull(),
  },
  (table) => [
    uniqueIndex('UQ_9162cacd23580d0fce1f7c6bbe0').on(table.topic_id),
    index('topics_pending_idx')
      .on(table.topic_id)
      .where(sql`${table.notification_pending} = true`),
  ],
);

export const postsHistory = pgTable(
  'posts_history',
  {
    id: uuid('id')
      .default(sql`uuid_generate_v4()`)
      .primaryKey(),
    post_id: integer('post_id')
      .notNull()
      .references(() => posts.post_id, { onUpdate: 'cascade', onDelete: 'cascade' }),
    title: varchar('title').notNull(),
    content: varchar('content').notNull(),
    boards: varchar('boards').array().notNull(),
    date: timestamp('date', { withTimezone: true }).notNull(),
    version: integer('version').notNull(),
    notified: boolean('notified').default(false).notNull(),
    notified_to: bigintString('notified_to').array().notNull(),
    checked: boolean('checked').default(false).notNull(),
    deleted: boolean('deleted').default(false).notNull(),
    created_at: timestamp('created_at').defaultNow().notNull(),
    updated_at: timestamp('updated_at')
      .defaultNow()
      .notNull()
      .$onUpdate(() => new Date()),
    board_id: integer('board_id'),
  },
  (table) => [
    index('IDX_5f122e101c90fcb384de9f0bc3').on(table.checked),
    index('IDX_6d804a17f82643b617ded6df5f').on(table.post_id),
    index('IDX_6eac004702f2176fcddd7d4959').on(table.notified_to),
    index('IDX_af72cd1092e4b420889d2ea48e').on(table.date),
  ],
);

export const postsVersions = pgTable(
  'posts_versions',
  {
    id: uuid('id')
      .default(sql`uuid_generate_v4()`)
      .primaryKey(),
    post_id: integer('post_id')
      .notNull()
      .references(() => posts.post_id, { onUpdate: 'cascade', onDelete: 'cascade' }),
    new_title: varchar('new_title'),
    new_content: varchar('new_content'),
    edit_date: timestamp('edit_date', { withTimezone: true }),
    deleted: boolean('deleted').default(false).notNull(),
    created_at: timestamp('created_at').defaultNow().notNull(),
    updated_at: timestamp('updated_at')
      .defaultNow()
      .notNull()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index('IDX_0d990460476440ed5e71cd5d7c').on(table.post_id, table.edit_date, table.created_at),
    index('posts_versions_active_content_idx')
      .on(table.post_id)
      .where(sql`${table.deleted} = false AND ${table.new_content} IS NOT NULL`),
    index('posts_versions_new_title_idx').on(table.new_title),
    index('posts_versions_post_id_deleted_idx').on(table.post_id, table.deleted),
  ],
);

export const postsMissing = pgTable('posts_missing', {
  id: integer('id').primaryKey(),
  verified_at: timestamp('verified_at').defaultNow().notNull(),
});

export const topicsMissing = pgTable('topics_missing', {
  id: integer('id').primaryKey(),
  verified_at: timestamp('verified_at').defaultNow().notNull(),
});

export const addresses = pgTable(
  'addresses',
  {
    id: uuid('id')
      .default(sql`uuid_generate_v4()`)
      .primaryKey(),
    coin: varchar('coin').notNull(),
    address: varchar('address').notNull(),
    posts_id: integer('posts_id').array().notNull(),
    created_at: timestamp('created_at').defaultNow().notNull(),
    updated_at: timestamp('updated_at')
      .defaultNow()
      .notNull()
      .$onUpdate(() => new Date()),
    authors: varchar('authors').array(),
    authors_uid: integer('authors_uid').array(),
  },
  (table) => [
    uniqueIndex('UQ_69b31ba33682e27f43b4754126a').on(table.address),
    index('addresses_authors_idx').using('gin', sql`array_lowercase(${table.authors})`),
    index('addresses_authors_uid_idx').using('gin', table.authors_uid),
    index('addresses_posts_id_idx').using('gin', table.posts_id),
    index('addresses_updated_at_idx').on(table.updated_at),
  ],
);

export const postsAddresses = pgTable(
  'posts_addresses',
  {
    id: uuid('id')
      .default(sql`uuid_generate_v4()`)
      .primaryKey(),
    address: varchar('address').notNull(),
    coin: varchar('coin').notNull(),
    post_id: integer('post_id')
      .notNull()
      .references(() => posts.post_id),
    created_at: timestamp('created_at').defaultNow().notNull(),
    updated_at: timestamp('updated_at')
      .defaultNow()
      .notNull()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex('posts_addresses_address_post_id_idx').on(table.address, table.post_id),
    index('posts_addresses_post_id_idx').on(table.post_id),
    index('posts_addresses_updated_at_idx').on(table.updated_at),
  ],
);
