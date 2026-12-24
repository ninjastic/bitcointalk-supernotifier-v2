import { sql } from 'drizzle-orm';
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  timestamp,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';

import { bigintString } from './columns';

export const modlog = pgTable(
  'modlog',
  {
    id: uuid('id')
      .default(sql`uuid_generate_v4()`)
      .primaryKey(),
    type: varchar('type').notNull(),
    topic_id: integer('topic_id'),
    user_id: integer('user_id').notNull(),
    title: varchar('title'),
    notified: boolean('notified').default(false).notNull(),
    notified_to: bigintString('notified_to')
      .array()
      .default(sql`'{}'`)
      .notNull(),
    checked: boolean('checked').default(false).notNull(),
    created_at: timestamp('created_at').defaultNow().notNull(),
    updated_at: timestamp('updated_at')
      .defaultNow()
      .notNull()
      .$onUpdate(() => new Date()),
    post_id: integer('post_id'),
  },
  (table) => [
    index('modlog_type_checked_created_at_idx').on(
      table.type,
      table.checked,
      table.created_at.desc(),
    ),
    index('modlog_type_user_id_idx').on(table.type, table.user_id),
    index('modlog_updated_at_id_idx').on(table.updated_at, table.id),
  ],
);

export const modlogScrapeState = pgTable('modlog_scrape_state', {
  id: integer('id').primaryKey(),
  fingerprints: jsonb('fingerprints').$type<string[]>().notNull(),
  updated_at: timestamp('updated_at')
    .defaultNow()
    .notNull()
    .$onUpdate(() => new Date()),
});
