import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  jsonb,
  index,
  integer,
  pgTable,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';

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
    checked: boolean('checked').default(false).notNull(),
    archive: boolean('archive').default(false),
    created_at: timestamp('created_at').defaultNow().notNull(),
    updated_at: timestamp('updated_at')
      .defaultNow()
      .notNull()
      .$onUpdate(() => new Date()),
    board_id: integer('board_id'),
    last_seen_at: timestamp('last_seen_at', { withTimezone: true }),
    last_seen_key: varchar('last_seen_key'),
    last_edit_date: timestamp('last_edit_date', { withTimezone: true }),
    deleted_at: timestamp('deleted_at', { withTimezone: true }),
    search_revision: integer('search_revision').default(0).notNull(),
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
    index('posts_updated_at_asc_post_id_asc').on(table.updated_at, table.post_id),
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
    // A silent import leaves a fresh opener unassessed until an automatic observation.
    notification_pending: boolean('notification_pending').default(true),
  },
  (table) => [
    uniqueIndex('UQ_9162cacd23580d0fce1f7c6bbe0').on(table.topic_id),
    index('topics_pending_idx')
      .on(table.topic_id)
      .where(sql`${table.notification_pending} = true`),
    index('topics_updated_at_topic_id_idx').on(table.updated_at, table.topic_id),
    index('topics_post_id_idx').on(table.post_id),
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
    date: timestamp('date', { withTimezone: true }).notNull(),
    version: integer('version').notNull(),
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
    checked: boolean('checked').default(false).notNull(),
    created_at: timestamp('created_at').defaultNow().notNull(),
    updated_at: timestamp('updated_at')
      .defaultNow()
      .notNull()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index('posts_versions_post_id_created_at_idx').on(table.post_id, table.created_at.desc()),
    index('posts_versions_unchecked_idx')
      .on(table.id)
      .where(
        sql`${table.checked} = false AND ${table.deleted} = false AND ${table.new_content} IS NOT NULL`,
      ),
    index('posts_versions_updated_at_id_idx').on(table.updated_at, table.id),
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

const postRef = () =>
  integer('post_id')
    .notNull()
    .references(() => posts.post_id);
const instant = (name: string) => timestamp(name, { withTimezone: true });

export const postsLatest = pgTable(
  'posts_latest',
  {
    post_id: postRef().primaryKey(),
    title: varchar('title'),
    content: varchar('content'),
  },
  (t) => [check('latest_has_override', sql`${t.title} IS NOT NULL OR ${t.content} IS NOT NULL`)],
);

export const postArchives = pgTable(
  'post_archives',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    post_id: postRef(),
    title: varchar('title'),
    content: varchar('content'),
    source: varchar('source', { enum: ['user', 'system'] }).notNull(),
    archived_at: instant('archived_at').notNull(),
    edit_date: instant('edit_date'),
    content_hash: varchar('content_hash').notNull(),
    legacy_edit_numbers: integer('legacy_edit_numbers').array().default([]).notNull(),
  },
  (t) => [
    uniqueIndex('archive_post_hash').on(t.post_id, t.content_hash),
    check('archive_source', sql`${t.source} IN ('system','user')`),
  ],
);

export const postCaptureRequests = pgTable(
  'post_capture_requests',
  {
    id: uuid('id').primaryKey(),
    post_id: postRef(),
    account: varchar('account').notNull(),
    requested_at: instant('requested_at').defaultNow().notNull(),
    status: varchar('status', { enum: ['pending', 'saved', 'existing', 'failed'] })
      .default('pending')
      .notNull(),
    archive_id: uuid('archive_id').references(() => postArchives.id),
    verified_at: instant('verified_at'),
  },
  (t) => [
    index('capture_by_account').on(t.account, t.requested_at),
    index('capture_expiry').on(t.requested_at),
    index('capture_by_post').on(t.post_id, t.requested_at),
    index('capture_pending')
      .on(t.requested_at)
      .where(sql`${t.status} = 'pending'`),
  ],
);

export const postMentionInputs = pgTable(
  'post_mention_inputs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    post_id: postRef(),
    new_title: varchar('new_title').notNull(),
    new_content: varchar('new_content').notNull(),
    trigger: varchar('trigger').notNull(),
    body_hash: varchar('body_hash'),
    initial: boolean('initial').default(false).notNull(),
    telegram_pending: boolean('telegram_pending').default(true).notNull(),
    simplex_pending: boolean('simplex_pending').default(false).notNull(),
    expires_at: instant('expires_at'),
    created_at: instant('created_at').notNull(),
  },
  (t) => [
    index('mention_input_age').on(t.created_at, t.id),
    index('mention_input_post').on(t.post_id),
    index('mention_input_expiry').on(t.expires_at),
  ],
);

export const postSearchPending = pgTable(
  'post_search_pending',
  {
    post_id: postRef().primaryKey(),
    revision: integer('revision').notNull(),
    retry_at: instant('retry_at').defaultNow().notNull(),
  },
  (t) => [index('search_pending_age').on(t.retry_at, t.post_id)],
);

export const postImportState = pgTable('post_import_state', {
  id: integer('id').primaryKey(),
  cursor: integer('cursor').default(0).notNull(),
  scanned: boolean('scanned').default(false).notNull(),
  reconciled_indices: varchar('reconciled_indices'),
  closed_at: instant('closed_at'),
});

export const postImportLedger = pgTable(
  'post_import_ledger',
  {
    post_id: integer('post_id').primaryKey(),
    dirty: boolean('dirty').default(true).notNull(),
    problem: varchar('problem'),
    receipts: jsonb('receipts').$type<Record<string, string>>(),
  },
  (t) => [
    index('import_dirty')
      .on(t.post_id)
      .where(sql`${t.dirty}`),
  ],
);
