import { and, asc, eq, isNotNull, sql } from 'drizzle-orm';
import { db } from '##/platform/db/client';
import { postMentionInputs, posts, postsVersions } from '##/platform/db/schema';
import { windows } from '##/domain/notifications/freshness';
import logger from '##/platform/logger';
import { retentionLive } from '../retention';

export async function pendingMentions(
  postId?: number,
  channel: 'telegram' | 'simplex' = 'telegram',
) {
  if (retentionLive()) {
    if (!postId && channel === 'telegram') {
      // Expire receipts and discard any unconsumed SimpleX bodies after 30 minutes.
      const expired = await db.execute<{ expired: number }>(sql`WITH removed AS (
        DELETE FROM post_mention_inputs WHERE expires_at<=now()
          OR (expires_at IS NULL AND NOT telegram_pending AND NOT simplex_pending)
          RETURNING telegram_pending)
        SELECT count(*)::int expired FROM removed WHERE telegram_pending`);
      if (expired.rows[0].expired) logger.info(expired.rows[0], 'Expired Telegram inputs');
      await db.execute(sql`UPDATE post_mention_inputs SET simplex_pending=false,
        new_content=CASE WHEN telegram_pending THEN new_content ELSE '' END,
        new_title=CASE WHEN telegram_pending THEN new_title ELSE '' END
        WHERE simplex_pending AND expires_at<=now()+${windows.post - windows.simplex}::int*interval '1 millisecond'`);
    }
    const rows = await db
      .select({ input: postMentionInputs, post: posts })
      .from(postMentionInputs)
      .innerJoin(posts, eq(posts.post_id, postMentionInputs.post_id))
      .where(
        and(
          eq(
            channel === 'telegram'
              ? postMentionInputs.telegram_pending
              : postMentionInputs.simplex_pending,
            true,
          ),
          postId ? eq(postMentionInputs.post_id, postId) : undefined,
        ),
      )
      .orderBy(asc(postMentionInputs.created_at), asc(postMentionInputs.id))
      .limit(postId ? undefined : 500);
    return rows.map(({ input, post }) => ({
      ...input,
      post,
      checked: false,
      deleted: false,
      edit_date: null,
      updated_at: input.created_at,
    }));
  }
  const rows = await db
    .select({ version: postsVersions, post: posts })
    .from(postsVersions)
    .innerJoin(posts, eq(posts.post_id, postsVersions.post_id))
    .where(
      and(
        postId ? eq(postsVersions.post_id, postId) : undefined,
        eq(postsVersions.checked, false),
        isNotNull(postsVersions.new_content),
        eq(postsVersions.deleted, false),
      ),
    )
    .orderBy(asc(postsVersions.id))
    .limit(postId ? undefined : 500);
  return rows.map(({ version, post }) => ({ ...version, post, initial: false, trigger: 'legacy' }));
}
