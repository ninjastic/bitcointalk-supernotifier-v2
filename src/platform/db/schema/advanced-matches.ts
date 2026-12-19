import { sql } from 'drizzle-orm';
import { boolean, index, integer, pgTable, timestamp, uuid, varchar } from 'drizzle-orm/pg-core';

import { bigintString } from './columns';
import { boards, topics } from './posts';
import { users } from './users';

export const advancedMatches = pgTable(
  'advanced_matches',
  {
    id: uuid('id')
      .default(sql`uuid_generate_v4()`)
      .primaryKey(),
    telegram_id: bigintString('telegram_id')
      .notNull()
      .references(() => users.telegram_id),
    name: varchar('name'),
    title_regex: varchar('title_regex'),
    content_regex: varchar('content_regex'),
    created_at: timestamp('created_at').defaultNow().notNull(),
    updated_at: timestamp('updated_at')
      .defaultNow()
      .notNull()
      .$onUpdate(() => new Date()),
    only_topics: boolean('only_topics').default(false).notNull(),
  },
  (table) => [index('advanced_matches_telegram_id_idx').on(table.telegram_id)],
);

export const advancedMatchAuthors = pgTable(
  'advanced_match_authors',
  {
    id: uuid('id')
      .default(sql`uuid_generate_v4()`)
      .primaryKey(),
    advanced_match_id: uuid('advanced_match_id')
      .notNull()
      .references(() => advancedMatches.id, { onDelete: 'cascade' }),
    author: varchar('author').notNull(),
  },
  (table) => [index('am_authors_match_id_idx').on(table.advanced_match_id)],
);

export const advancedMatchBoards = pgTable(
  'advanced_match_boards',
  {
    id: uuid('id')
      .default(sql`uuid_generate_v4()`)
      .primaryKey(),
    advanced_match_id: uuid('advanced_match_id')
      .notNull()
      .references(() => advancedMatches.id, { onDelete: 'cascade' }),
    board_id: integer('board_id')
      .notNull()
      .references(() => boards.board_id),
    name: varchar('name'),
  },
  (table) => [index('am_boards_match_id_idx').on(table.advanced_match_id)],
);

export const advancedMatchTopics = pgTable(
  'advanced_match_topics',
  {
    id: uuid('id')
      .default(sql`uuid_generate_v4()`)
      .primaryKey(),
    advanced_match_id: uuid('advanced_match_id')
      .notNull()
      .references(() => advancedMatches.id, { onDelete: 'cascade' }),
    topic_id: integer('topic_id')
      .notNull()
      .references(() => topics.topic_id),
  },
  (table) => [index('am_topics_match_id_idx').on(table.advanced_match_id)],
);
