import { isAxiosError } from 'axios';
import { and, asc, eq, sql } from 'drizzle-orm';
import { db } from '##/platform/db/client';
import {
  postArchives,
  postCaptureRequests as requests,
  posts,
  postsLatest,
} from '##/platform/db/schema';
import { getCensorJSON } from '##/platform/forum/censor-cache';
import { addForumScraperJob } from '##/platform/queues/forum-scraper';
import { effective, observePage, requireCutover, retentionLive, retainedHash } from './retention';
import { fingerprint } from './copy';
import { scrapePost } from './scraper/post-scraper';

export function visible(post: { post_id: number; topic_id: number }) {
  const rules = getCensorJSON();
  return (
    Array.isArray(rules.postIds) &&
    Array.isArray(rules.topicIds) &&
    !rules.postIds.includes(post.post_id) &&
    !rules.topicIds.includes(post.topic_id)
  );
}

export async function timeline(postId: number, requestId?: string, account?: string) {
  return db.transaction(
    async (tx) => {
      const [row] = await tx
        .select({ post: posts, latest: postsLatest })
        .from(posts)
        .leftJoin(postsLatest, eq(posts.post_id, postsLatest.post_id))
        .where(eq(posts.post_id, postId));
      if (!row || !visible(row.post)) return;
      const { post, latest } = row;
      const copies = await tx
        .select()
        .from(postArchives)
        .where(eq(postArchives.post_id, postId))
        .orderBy(asc(postArchives.archived_at), asc(postArchives.id));
      const original = {
        title: post.title,
        content: post.content,
        content_hash: fingerprint(post, post.created_at),
        body_observed_at: post.created_at,
      };
      const current = effective(post, latest);
      let request;
      if (requestId && account) {
        [request] = await tx
          .select({
            id: requests.id,
            status: requests.status,
            verified_at: requests.verified_at,
            archive_id: requests.archive_id,
          })
          .from(requests)
          .where(
            and(
              eq(requests.id, requestId),
              eq(requests.post_id, postId),
              eq(requests.account, account),
            ),
          );
        if (!request) return;
      }
      const captured = copies.find((c) => c.id === request?.archive_id);
      return {
        post_id: postId,
        topic_id: post.topic_id,
        date: post.date,
        original,
        latest: {
          ...current,
          body_observed_at: latest?.content == null ? post.created_at : post.last_seen_at,
          content_hash: latest
            ? retainedHash(post, latest, post.last_seen_at ?? post.created_at)
            : original.content_hash,
        },
        last_seen_at: post.last_seen_at,
        last_edit_date: post.last_edit_date,
        deleted_at: post.deleted_at,
        archives: copies.map((c) => ({
          ...c,
          ...effective(post, c),
          body_observed_at: c.content === null ? post.created_at : c.archived_at,
        })),
        request: request
          ? { ...request, source: captured?.source, archived_at: captured?.archived_at }
          : undefined,
      };
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}

export async function requestArchive(id: string, postId: number, account: string) {
  return db.transaction(async (tx) => {
    await requireCutover(tx);
    // Serialize admission only. No network calls while holding this lock.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(3,1)`);
    const [post] = await tx
      .select({ post_id: posts.post_id, topic_id: posts.topic_id })
      .from(posts)
      .where(eq(posts.post_id, postId));
    if (!post || !visible(post)) return 404;
    const [old] = await tx.select().from(requests).where(eq(requests.id, id));
    if (old) return old.post_id === postId && old.account === account ? 200 : 409;
    const limits = await tx.execute<{ limited: boolean }>(sql`SELECT
      EXISTS(SELECT FROM post_capture_requests WHERE post_id=${postId} AND (status='pending' OR requested_at>now()-interval '30 seconds'))
      OR (SELECT count(*) FROM post_capture_requests WHERE account=${account} AND requested_at>now()-interval '1 hour')>=10
      OR (SELECT count(*) FROM post_capture_requests WHERE status='pending')>=100 AS limited`);
    if (limits.rows[0].limited) return 429;
    await tx.insert(requests).values({ id, post_id: postId, account });
    return 202;
  });
}

export function captureEnabled() {
  return retentionLive() && process.env.POST_CAPTURE_ENABLED === 'true';
}

export async function dispatchCaptures() {
  if (!captureEnabled()) return;
  // Keep only a short idempotency window. No requester identifier belongs
  // on a permanent archive, even after a failed or repeated capture.
  await db.execute(sql`DELETE FROM post_capture_requests WHERE id IN (
    SELECT id FROM post_capture_requests WHERE status <> 'pending'
    AND requested_at < now()-interval '7 days' ORDER BY requested_at LIMIT 100
  )`);
  // A queue outage, stopped worker or failed final attempt must release admission.
  await db.execute(sql`UPDATE post_capture_requests SET status='failed'
    WHERE status='pending' AND requested_at < now()-interval '10 minutes'`);
  const pending = await db
    .select({ id: requests.id })
    .from(requests)
    .where(eq(requests.status, 'pending'))
    .orderBy(asc(requests.requested_at))
    .limit(100);
  for (const { id } of pending) {
    await addForumScraperJob('archivePost', { id }, false, {
      jobId: 'archive-' + id,
      attempts: 3,
      removeOnFail: { age: 900 },
    });
  }
}

export async function capturePost(id: string, lastAttempt = true) {
  if (!captureEnabled()) throw new Error('Capture disabled');
  const [row] = await db
    .select({ request: requests, topic_id: posts.topic_id })
    .from(requests)
    .innerJoin(posts, eq(posts.post_id, requests.post_id))
    .where(eq(requests.id, id));
  if (!row || row.request.status !== 'pending') return;
  const { post_id } = row.request;
  const at = new Date();
  let page;
  try {
    if (!visible({ post_id, topic_id: row.topic_id })) throw new Error('Unavailable');
    page = await scrapePost(post_id, row.topic_id, {
      trigger: 'manual',
      dueAt: +row.request.requested_at,
    });
    if (
      !page.success ||
      page.post?.post_id !== post_id ||
      page.post.topic_id !== row.topic_id ||
      !visible(page.post)
    )
      throw new Error('Unavailable');
    await observePage(page.pagePosts, {
      at: page.observedAt ?? at,
      trigger: 'manual',
      target: post_id,
      requestId: id,
    });
  } catch (error) {
    const transient = isAxiosError(error)
      ? !error.response || error.response.status === 429 || error.response.status >= 500
      : !!(
          error &&
          typeof error === 'object' &&
          'code' in error &&
          /^(08|40|53|57|ECONN|ETIMEDOUT)/.test(String(error.code))
        );
    if (transient && !lastAttempt) throw error;
    await db
      .update(requests)
      .set({ status: 'failed' })
      .where(and(eq(requests.id, id), eq(requests.status, 'pending')));
    return;
  }
}
