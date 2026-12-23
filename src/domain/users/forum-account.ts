import { sql } from 'drizzle-orm';

import { db } from '##/platform/db/client';
import { posts } from '##/platform/db/schema';

export async function findForumUid(username: string): Promise<number | null> {
  // Materialize a bounded lookup on lower(author) before filtering author_uid > 0
  // so PostgreSQL never scans posts_author_uid_idx for DISTINCT ... LIMIT 2.
  const { rows } = await db.execute<{ uid: number }>(sql`
    WITH matched AS MATERIALIZED (
      SELECT ${posts.author_uid} AS author_uid
      FROM ${posts}
      WHERE lower(${posts.author}) = ${username.toLowerCase()}
      LIMIT 200
    )
    SELECT DISTINCT author_uid AS uid
    FROM matched
    WHERE author_uid > 0
    LIMIT 2
  `);

  return rows.length === 1 ? Number(rows[0].uid) : null;
}

export function parseForumUid(input: string): number | null {
  const text = input.trim();
  const uid = Number(text);
  return /^\d+$/.test(text) && uid > 0 && uid <= 2_147_483_647 ? uid : null;
}
