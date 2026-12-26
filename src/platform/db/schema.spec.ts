import { describe, expect, test } from 'bun:test';
import { getTableColumns, getTableName, is } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';

import { getDatabaseConfig } from './client';
import * as schema from './schema';

const EXPECTED_TABLES: Record<string, string[]> = {
  advanced_match_authors: ['id', 'advanced_match_id', 'author'],
  advanced_match_boards: ['id', 'advanced_match_id', 'board_id'],
  advanced_match_topics: ['id', 'advanced_match_id', 'topic_id'],
  advanced_matches: [
    'id',
    'telegram_id',
    'name',
    'title_regex',
    'content_regex',
    'created_at',
    'updated_at',
    'only_topics',
  ],
  boards: ['id', 'board_id', 'name', 'parent_id', 'created_at', 'updated_at'],
  ignored_boards: ['id', 'telegram_id', 'board_id', 'created_at', 'updated_at'],
  ignored_topics: ['id', 'topic_id', 'post_id', 'telegram_id', 'created_at', 'updated_at'],
  ignored_users: ['id', 'username', 'telegram_id', 'created_at', 'updated_at'],
  merits: [
    'id',
    'amount',
    'sender',
    'sender_uid',
    'receiver',
    'receiver_uid',
    'date',
    'post_id',
    'topic_id',
    'checked',
    'imported',
    'created_at',
    'updated_at',
  ],
  modlog: [
    'id',
    'type',
    'topic_id',
    'user_id',
    'title',
    'checked',
    'created_at',
    'updated_at',
    'post_id',
    'alert_since',
  ],
  modlog_scrape_state: ['id', 'fingerprints', 'updated_at'],
  notification_apikeys: ['id', 'api_key', 'telegram_id', 'created_at', 'updated_at'],
  notifications: [
    'id',
    'telegram_id',
    'type',
    'dedupe_key',
    'metadata',
    'created_at',
    'updated_at',
  ],
  posts: [
    'id',
    'post_id',
    'topic_id',
    'title',
    'author',
    'author_uid',
    'content',
    'date',
    'checked',
    'archive',
    'created_at',
    'updated_at',
    'board_id',
    'last_seen_at',
    'last_seen_key',
    'last_edit_date',
    'deleted_at',
    'search_revision',
  ],
  post_import_state: ['id', 'cursor', 'scanned', 'reconciled_indices', 'closed_at'],
  post_import_ledger: ['post_id', 'dirty', 'problem', 'receipts'],
  posts_latest: ['post_id', 'title', 'content'],
  post_archives: [
    'id',
    'post_id',
    'title',
    'content',
    'source',
    'archived_at',
    'edit_date',
    'content_hash',
    'legacy_edit_numbers',
  ],
  post_capture_requests: [
    'id',
    'post_id',
    'account',
    'requested_at',
    'status',
    'archive_id',
    'verified_at',
  ],
  post_mention_inputs: [
    'id',
    'post_id',
    'new_title',
    'new_content',
    'trigger',
    'body_hash',
    'initial',
    'telegram_pending',
    'simplex_pending',
    'expires_at',
    'created_at',
  ],
  post_search_pending: ['post_id', 'revision', 'retry_at'],
  posts_addresses: ['id', 'address', 'coin', 'post_id', 'created_at', 'updated_at'],
  posts_history: [
    'id',
    'post_id',
    'title',
    'content',
    'date',
    'version',
    'checked',
    'deleted',
    'created_at',
    'updated_at',
    'board_id',
  ],
  posts_missing: ['id', 'verified_at'],
  posts_versions: [
    'id',
    'post_id',
    'new_title',
    'new_content',
    'edit_date',
    'deleted',
    'checked',
    'created_at',
    'updated_at',
  ],
  telegram_outbox: ['job_id', 'recipe', 'payload', 'created_at'],
  telegram_topics: ['telegram_id', 'category', 'message_thread_id'],
  topics: ['id', 'topic_id', 'post_id', 'created_at', 'updated_at', 'notification_pending'],
  topics_missing: ['id', 'verified_at'],
  tracked_boards: ['id', 'board_id', 'telegram_id', 'created_at', 'updated_at'],
  tracked_phrases: ['id', 'phrase', 'telegram_id', 'created_at', 'updated_at'],
  tracked_topics: ['id', 'topic_id', 'post_id', 'telegram_id', 'created_at', 'updated_at'],
  tracked_topics_users: [
    'id',
    'tracked_topic_id',
    'telegram_id',
    'username',
    'created_at',
    'updated_at',
  ],
  tracked_users: ['id', 'telegram_id', 'username', 'created_at', 'updated_at', 'only_topics'],
  users: [
    'id',
    'user_id',
    'username',
    'alternative_usernames',
    'telegram_id',
    'enable_mentions',
    'enable_merits',
    'blocked',
    'created_at',
    'updated_at',
    'enable_modlogs',
    'is_group',
    'enable_auto_track_topics',
    'enable_only_direct_mentions',
    'enable_ignore_nested_quotes',
    'enable_new_notifications',
    'post_length',
    'min_tracked_board_posts',
    'enable_topics',
  ],
};

describe('Drizzle schema', () => {
  test('defines all managed tables with exact column names', () => {
    const tables = Object.values(schema).filter((value) => is(value, PgTable));
    expect(tables).toHaveLength(Object.keys(EXPECTED_TABLES).length);

    const byName = new Map<string, (typeof tables)[number]>(
      tables.map((table) => [getTableName(table), table]),
    );
    expect(Array.from(byName.keys()).toSorted() as string[]).toEqual(
      Object.keys(EXPECTED_TABLES).toSorted(),
    );

    for (const [tableName, expectedCols] of Object.entries(EXPECTED_TABLES)) {
      const table = byName.get(tableName);
      expect(table).toBeDefined();
      const actualCols = Object.values(getTableColumns(table!)).map((col) => col.name);
      expect(actualCols).toEqual(expectedCols);
    }
  });

  test('notificationTypeEnum matches all 11 live Postgres values', () => {
    expect(schema.notificationTypeEnum.enumValues).toEqual([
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
  });

  test('getDatabaseConfig reads env vars and defaults port to 5432', () => {
    const saved = {
      POSTGRES_HOST: process.env.POSTGRES_HOST,
      POSTGRES_PORT: process.env.POSTGRES_PORT,
      POSTGRES_USER: process.env.POSTGRES_USER,
      POSTGRES_PASSWORD: process.env.POSTGRES_PASSWORD,
      POSTGRES_DB: process.env.POSTGRES_DB,
    };

    try {
      process.env.POSTGRES_HOST = 'db.internal';
      delete process.env.POSTGRES_PORT;
      process.env.POSTGRES_USER = 'tester';
      process.env.POSTGRES_PASSWORD = 'secret';
      process.env.POSTGRES_DB = 'supernotifier_test';

      expect(getDatabaseConfig()).toEqual({
        host: 'db.internal',
        port: 5432,
        user: 'tester',
        password: 'secret',
        database: 'supernotifier_test',
      });

      process.env.POSTGRES_PORT = '5433';
      expect(getDatabaseConfig().port).toBe(5433);
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = value;
        }
      }
    }
  });
});
