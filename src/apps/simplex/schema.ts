import { sql } from 'drizzle-orm';
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const users = sqliteTable('users', {
  contact_id: integer('contact_id').primaryKey({ autoIncrement: true }),
  forum_username: text('forum_username'),
  forum_user_uid: integer('forum_user_uid'),
  enable_mentions: integer('enable_mentions', { mode: 'boolean' }).default(false),
  enable_merits: integer('enable_merits', { mode: 'boolean' }).default(false),
  only_direct: integer('only_direct', { mode: 'boolean' }).default(false),
  deleted_at: text('deleted_at'),
  created_at: text('created_at').default(sql`CURRENT_TIMESTAMP`),
});

export const conversations = sqliteTable('conversations', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  contact_id: integer('contact_id').notNull(),
  data: text('data'),
  created_at: text('created_at').default(sql`CURRENT_TIMESTAMP`),
});

export const trackedPhrases = sqliteTable('tracked_phrases', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  contact_id: integer('contact_id').notNull(),
  phrase: text('phrase').notNull(),
  created_at: text('created_at').default(sql`CURRENT_TIMESTAMP`),
});

export const trackedTopics = sqliteTable('tracked_topics', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  contact_id: integer('contact_id').notNull(),
  topic_id: integer('topic_id').notNull(),
  created_at: text('created_at').default(sql`CURRENT_TIMESTAMP`),
});

export const notifications = sqliteTable('notifications', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  contact_id: integer('contact_id').notNull(),
  type: text('type').notNull(),
  key: text('key').notNull(),
  message: text('message').notNull().default(''),
  sent: integer('sent', { mode: 'boolean' }).notNull().default(false),
  created_at: text('created_at').default(sql`CURRENT_TIMESTAMP`),
});

export const trackedUsers = sqliteTable('tracked_users', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  contact_id: integer('contact_id').notNull(),
  username: text('username').notNull(),
  created_at: text('created_at').default(sql`CURRENT_TIMESTAMP`),
});

export const ignoredUsers = sqliteTable('ignored_users', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  contact_id: integer('contact_id').notNull(),
  username: text('username').notNull(),
  created_at: text('created_at').default(sql`CURRENT_TIMESTAMP`),
});

export const ignoredTopics = sqliteTable('ignored_topics', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  contact_id: integer('contact_id').notNull(),
  topic_id: integer('topic_id').notNull(),
  created_at: text('created_at').default(sql`CURRENT_TIMESTAMP`),
});

export const lastChecked = sqliteTable('last_checked', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  type: text('type').notNull(),
  key: text('key').notNull(),
  created_at: text('created_at').default(sql`CURRENT_TIMESTAMP`),
});
