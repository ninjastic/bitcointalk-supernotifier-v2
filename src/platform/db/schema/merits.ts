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
import { posts } from './posts';

export const merits = pgTable(
  'merits',
  {
    id: uuid('id')
      .default(sql`uuid_generate_v4()`)
      .primaryKey(),
    amount: integer('amount').notNull(),
    sender: varchar('sender').notNull(),
    sender_uid: integer('sender_uid').notNull(),
    receiver: varchar('receiver').notNull(),
    receiver_uid: integer('receiver_uid').notNull(),
    date: timestamp('date', { withTimezone: true }).notNull(),
    post_id: integer('post_id')
      .notNull()
      .references(() => posts.post_id, { onUpdate: 'cascade', onDelete: 'cascade' }),
    topic_id: integer('topic_id').notNull(),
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
  },
  (table) => [
    uniqueIndex('merits_idx_date_amount_post_id_sender_uid').on(
      table.date,
      table.amount,
      table.post_id,
      table.sender_uid,
    ),
    index('merits_unchecked_idx')
      .on(table.date)
      .where(sql`${table.checked} = false`),
    index('merits_updated_at_id_idx').on(table.updated_at, table.id),
  ],
);
