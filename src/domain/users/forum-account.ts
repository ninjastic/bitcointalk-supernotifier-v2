import { and, eq, gt, sql } from 'drizzle-orm';

import { db } from '##/platform/db/client';
import { posts } from '##/platform/db/schema';

export async function findForumUid(username: string): Promise<number | null> {
  // A name can appear under different UIDs in historical posts.
  const matches = await db
    .selectDistinct({ uid: posts.author_uid })
    .from(posts)
    .where(and(eq(sql`lower(${posts.author})`, username.toLowerCase()), gt(posts.author_uid, 0)))
    .limit(2);

  return matches.length === 1 ? matches[0].uid : null;
}

export function parseForumUid(input: string): number | null {
  const text = input.trim();
  const uid = Number(text);
  return /^\d+$/.test(text) && uid > 0 && uid <= 2_147_483_647 ? uid : null;
}
