import { and, asc, eq, gte, inArray, sql, type SQL } from 'drizzle-orm';
import { db } from '##/platform/db/client';
import {
  posts,
  modlog,
  postsLatest,
  postArchives,
  postCaptureRequests,
  postImportState,
  postMentionInputs,
  postSearchPending,
  topics,
} from '##/platform/db/schema';
import { fresh, windows } from '##/domain/notifications/freshness';
import type { Post } from '##/platform/db/types';
import logger from '##/platform/logger';
import type { ScrapedPostInput } from './versions';
import { fingerprint, overrides, type Copy } from './copy';

export type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
export const retentionLive = () => process.env.POST_RETENTION === 'live';
export const retentionSync = () => retentionLive() || process.env.POST_RETENTION === 'shadow';

export async function requireCutover(tx: Transaction) {
  const [state] = await tx.select().from(postImportState).where(eq(postImportState.id, 1));
  if (!retentionLive() || !state?.closed_at) throw new Error('Post import is still open');
}

export async function queueProjection(tx: Transaction, post: Post) {
  const revision = post.search_revision + 1;
  await tx
    .update(posts)
    .set({ search_revision: revision, updated_at: sql`updated_at` })
    .where(eq(posts.post_id, post.post_id));
  await tx
    .insert(postSearchPending)
    .values({ post_id: post.post_id, revision })
    .onConflictDoUpdate({
      target: postSearchPending.post_id,
      set: { revision, retry_at: sql`now()` },
    });
}

export async function replaceLatest(tx: Transaction, original: Post, copy: Copy, at: Date) {
  const diff = overrides(original, copy, original.created_at, at);
  if (diff.content === null && diff.title === null) {
    await tx.delete(postsLatest).where(eq(postsLatest.post_id, original.post_id));
  } else {
    await tx
      .insert(postsLatest)
      .values({ post_id: original.post_id, ...diff })
      .onConflictDoUpdate({ target: postsLatest.post_id, set: diff });
  }
}

export function effective(
  original: Copy,
  latest?: { title: string | null; content: string | null } | null,
): Copy {
  return { title: latest?.title ?? original.title, content: latest?.content ?? original.content };
}

// Null overrides inherit the original HTML, including its rendering date.
export function retainedHash(
  original: Post,
  row: { title: string | null; content: string | null } | undefined,
  at: Date,
) {
  return fingerprint(effective(original, row), row?.content == null ? original.created_at : at);
}

type Observation = {
  at: Date;
  trigger: string;
  target?: number;
  opening?: { post_id: number; topic_id: number };
  requestId?: string;
  originals?: ReadonlyMap<number, string>;
};

function observationKey(hash: string, edited?: Date | null) {
  return hash + ':' + (edited?.toISOString() ?? '');
}

async function insertOriginals(tx: Transaction, page: ScrapedPostInput[], event: Observation) {
  const { at } = event;
  // Avoid sending known bodies back to Postgres on every page read. Two
  // concurrent pages can both find a missing ID, so insert in consistent
  // order and process conflicts as observations of the winning original.
  const ids = page.map((row) => row.post_id);
  const existing = await tx
    .select({ id: posts.post_id })
    .from(posts)
    .where(inArray(posts.post_id, ids));
  const present = new Set(existing.map((row) => row.id));
  const missing = page
    .filter((row) => !present.has(row.post_id))
    .toSorted((a, b) => a.post_id - b.post_id);
  if (!missing.length) return [];
  // A shared lock lets discoveries run together. Moderation takes the
  // exclusive lock before looking for parents, even when none exist yet.
  await tx.execute(sql`SELECT pg_advisory_xact_lock_shared(4,1)`);
  const evidence = await tx
    .select()
    .from(modlog)
    .where(gte(modlog.created_at, at))
    .orderBy(asc(modlog.created_at));
  const discovered = await tx
    .insert(posts)
    .values(
      missing.map((live) => {
        const deletion = evidence.findLast(
          (m) =>
            (m.type === 'delete_reply' && m.post_id === live.post_id) ||
            (m.type === 'remove_topic' && m.topic_id === live.topic_id) ||
            (m.type === 'nuke_user' && m.user_id > 0 && m.user_id === live.author_uid),
        );
        const original = event.originals?.get(live.post_id);
        return {
          ...live,
          content: original ?? live.content,
          archive: false,
          checked: true,
          deleted_at: deletion?.created_at,
          created_at: at,
          last_seen_at: original === undefined ? at : null,
          last_seen_key:
            original === undefined ? observationKey(fingerprint(live, at), live.edited) : null,
          last_edit_date: live.edited,
          search_revision: 1,
        };
      }),
    )
    .onConflictDoNothing({ target: posts.post_id })
    .returning();
  if (discovered.length)
    await tx.insert(postSearchPending).values(
      discovered.map(({ post_id, search_revision }) => ({
        post_id,
        revision: search_revision,
      })),
    );
  return discovered;
}

export async function observePage(page: ScrapedPostInput[], event: Observation) {
  const { at, trigger, target, requestId } = event;
  const liveById = new Map(page.map((row) => [row.post_id, row]));
  if (
    !page.length ||
    liveById.size !== page.length ||
    (target !== undefined && !liveById.has(target)) ||
    (event.opening && liveById.get(event.opening.post_id)?.topic_id !== event.opening.topic_id) ||
    page.some((row) => row.topic_id !== page[0].topic_id || row.post_id <= 0)
  )
    throw new Error('Invalid observation');
  const result = await db.transaction(async (tx) => {
    await requireCutover(tx);
    if (requestId) {
      const [request] = await tx
        .select()
        .from(postCaptureRequests)
        .where(eq(postCaptureRequests.id, requestId))
        .for('update');
      if (!request || request.post_id !== target || request.requested_at > at)
        throw new Error('Invalid capture request');
      if (request.status !== 'pending') return;
    }
    const discovered = await insertOriginals(tx, page, event);
    // Lock parents before reading their overrides. A concurrent writer may have
    // committed a different override while SELECT FOR UPDATE was waiting.
    const inserted = new Set(discovered.map((row) => row.post_id));
    const knownIds = [...liveById.keys()].filter((id) => !inserted.has(id));
    const known = knownIds.length
      ? await tx
          .select()
          .from(posts)
          .where(inArray(posts.post_id, knownIds))
          .orderBy(asc(posts.post_id))
          .for('no key update')
      : [];
    if (known.length !== knownIds.length) throw new Error('Missing observed post');
    const latest = knownIds.length
      ? await tx.select().from(postsLatest).where(inArray(postsLatest.post_id, knownIds))
      : [];
    const automatic = !requestId && trigger !== 'manual' && trigger !== 'import';
    const candidates = [...known, ...discovered];
    const freshIds = automatic
      ? candidates.filter((p) => !p.archive && fresh('post', p.date)).map((p) => p.post_id)
      : [];
    // Under the parent locks these short-lived receipts also distinguish the
    // first automatic observation from later edits, independent of Latest.
    const receipts = freshIds.length
      ? await tx
          .select({ post_id: postMentionInputs.post_id, body_hash: postMentionInputs.body_hash })
          .from(postMentionInputs)
          .where(inArray(postMentionInputs.post_id, freshIds))
      : [];
    const work: (typeof postMentionInputs.$inferInsert)[] = [];
    let changes = 0,
      neighbours = 0;
    for (const post of candidates) {
      const id = post.post_id;
      const live = liveById.get(id)!;
      if (post.topic_id !== live.topic_id) throw new Error('Unexpected topic');
      const hash = fingerprint(live, at);
      const key = observationKey(hash, live.edited);
      if (requestId && target === id) {
        const fields = {
          archived_at: at,
          edit_date: live.edited ?? null,
          ...overrides(post, live, post.created_at, at),
        };
        const [saved] = await tx
          .insert(postArchives)
          .values({
            post_id: id,
            source: 'user',
            content_hash: hash,
            ...fields,
          })
          .onConflictDoNothing()
          .returning();
        const archive =
          saved ??
          (
            await tx
              .select()
              .from(postArchives)
              .where(and(eq(postArchives.post_id, id), eq(postArchives.content_hash, hash)))
          )[0];
        // Requests admitted before serialization can still finish out of order.
        if (!saved && archive.source === 'user' && archive.archived_at > at)
          await tx.update(postArchives).set(fields).where(eq(postArchives.id, archive.id));
        await tx
          .update(postCaptureRequests)
          .set({ status: saved ? 'saved' : 'existing', archive_id: archive.id, verified_at: at })
          .where(eq(postCaptureRequests.id, requestId));
      }
      if (post.deleted_at && post.deleted_at >= at) continue;
      if (freshIds.includes(id)) {
        const body_hash = fingerprint({ title: '', content: live.content }, at);
        const previous = receipts.filter((r) => r.post_id === id);
        if (!previous.some((r) => r.body_hash === body_hash)) {
          work.push({
            post_id: id,
            new_title: live.title,
            new_content: live.content,
            trigger,
            body_hash,
            initial: previous.length === 0,
            created_at: at,
            simplex_pending: fresh('simplex', post.date),
            expires_at: new Date(+post.date + windows.post),
          });
        }
      }
      if (
        post.last_seen_at &&
        (post.last_seen_at > at ||
          (+post.last_seen_at === +at && (post.last_seen_key ?? '') >= key))
      )
        continue;
      const stored = latest.find((row) => row.post_id === id);
      const previous = effective(post, stored);
      const previousAt =
        stored?.content == null ? post.created_at : (post.last_seen_at ?? post.created_at);
      const diff = overrides(previous, live, previousAt, at);
      const changed = diff.content !== null || diff.title !== null;
      // A relative date or proxy may have changed rendering without changing
      // the fingerprint. Keep the source that corresponds to last_seen_at.
      if (!changed && previous.content !== live.content && stored?.content != null)
        await replaceLatest(tx, post, live, at);
      if (changed) {
        changes++;
        if (target && id !== target) neighbours++;
        await replaceLatest(tx, post, live, at);
      }
      await tx
        .update(posts)
        .set({
          last_seen_at: at,
          last_seen_key: key,
          last_edit_date: live.edited === undefined ? post.last_edit_date : live.edited,
          deleted_at: null,
          updated_at: sql`updated_at`,
        })
        .where(eq(posts.post_id, id));
      if (changed || post.deleted_at) await queueProjection(tx, post);
    }
    if (work.length) await tx.insert(postMentionInputs).values(work);
    if (event.opening) {
      const op = candidates.find((p) => p.post_id === event.opening!.post_id)!;
      const eligible =
        !op.archive && (!op.deleted_at || op.deleted_at < at) && fresh('topic', op.date);
      // Leave a silently imported opener eligible for its first automatic check.
      // A false value means the checker has already finished or the window closed.
      const pending = eligible && !automatic ? null : eligible;
      const insert = tx.insert(topics).values({ ...event.opening, notification_pending: pending });
      if (pending)
        await insert.onConflictDoUpdate({
          target: topics.topic_id,
          set: { notification_pending: true, updated_at: sql`${topics.updated_at}` },
          setWhere: sql`${topics.notification_pending} IS NULL AND ${topics.post_id} = ${op.post_id}`,
        });
      else await insert.onConflictDoNothing();
    }
    return {
      discovered,
      changes,
      neighbours,
      inputs: work.length,
      duplicateInputs: freshIds.filter(
        (id) => receipts.some((r) => r.post_id === id) && !work.some((w) => w.post_id === id),
      ).length,
    };
  });
  if (result)
    logger.info(
      {
        trigger,
        changed: result.changes,
        neighbours: result.neighbours,
        mentionInputs: result.inputs,
        duplicateInputs: result.duplicateInputs,
        discovered: result.discovered.length,
        newNeighbours: result.discovered.filter((row) => row.post_id !== target).length,
      },
      'Post observations',
    );
  return result;
}

export async function confirmDeletion(
  condition: SQL,
  at: Date,
  trigger: string,
  connection: Transaction | typeof db = db,
) {
  const deleted = await connection.transaction(async (tx) => {
    await requireCutover(tx);
    await tx.execute(sql`SELECT pg_advisory_xact_lock(4,1)`);
    // Lock in the same order as page observations, including bulk moderation.
    const rows = await tx.execute<{ post_id: number }>(sql`
      WITH locked AS MATERIALIZED (
        SELECT post_id,deleted_at IS NULL AS newly_deleted FROM posts WHERE ${condition}
          AND (last_seen_at IS NULL OR last_seen_at <= ${at})
          AND (deleted_at IS NULL OR deleted_at < ${at})
        ORDER BY post_id FOR UPDATE
      ), changed AS (
        UPDATE posts p SET deleted_at=${at},search_revision=search_revision+1
        FROM locked l WHERE p.post_id=l.post_id RETURNING p.post_id,p.search_revision,l.newly_deleted
      ), queued AS (
        INSERT INTO post_search_pending(post_id,revision)
          SELECT post_id,search_revision FROM changed ORDER BY post_id
          ON CONFLICT(post_id) DO UPDATE SET revision=excluded.revision,retry_at=now()
      )
      SELECT post_id FROM changed WHERE newly_deleted`);
    return rows.rows.map((row) => row.post_id);
  });
  logger.info({ trigger, confirmedDeletions: deleted.length }, 'Post moderation');
  return deleted;
}
