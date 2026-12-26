import { asc, eq, sql } from 'drizzle-orm';
import { db } from '##/platform/db/client';
import {
  posts,
  postsHistory,
  postsVersions,
  postArchives,
  postsLatest,
  postImportLedger as ledger,
  postImportState as state,
} from '##/platform/db/schema';
import type { Post, PostHistory, PostVersion } from '##/platform/db/types';
import { carryBody, fingerprint, overrides, type Copy } from './copy';
import {
  effective,
  queueProjection,
  replaceLatest,
  retainedHash,
  type Transaction,
} from './retention';

type Event = {
  source: string;
  at: Date;
  copy?: Copy;
  editDate: Date | null;
  deleted: boolean;
  alias?: number;
};

class NeedsReview extends Error {}

// The two feeds are independent. A full history row is never a base for
// a later sparse delta. Public edit numbers count deletion rows too.
export function reconstruct(
  original: Copy & { created_at?: Date; date?: Date },
  versions: PostVersion[],
  history: PostHistory[],
) {
  let previous: Copy = original;
  let previousAt = original.created_at;
  const events: Event[] = versions.map((v, i) => {
    const hasText = v.new_content !== null || v.new_title !== null;
    if (!hasText && !v.deleted) throw new NeedsReview('Empty legacy event ' + v.id);
    if (hasText) {
      previous = {
        title: v.new_title ?? previous.title,
        content:
          v.new_content ?? carryBody(previous.content, previousAt ?? v.created_at, v.created_at),
      };
      previousAt = v.created_at;
    }
    return {
      source: 'version:' + v.id,
      at: v.created_at,
      copy: hasText ? previous : undefined,
      editDate: v.edit_date,
      deleted: v.deleted,
      alias: i + 1,
    };
  });
  for (const h of history) {
    events.push({
      source: 'history:' + h.id,
      at: h.created_at,
      copy:
        h.deleted && !h.title && !h.content ? undefined : { title: h.title, content: h.content },
      editDate: null,
      deleted: h.deleted,
    });
  }
  const distinct = new Map<
    string,
    { copy: Copy; at: Date; editDate: Date | null; aliases: number[] }
  >();
  const receipts: Record<string, string> = {};
  let latest = original;
  let seen: Date | null = null,
    deleted: Date | null = null,
    editDate: Date | null = null;
  let last: { time: number; hash: string; deleted: boolean; editDate: Date | null } | undefined;
  for (const event of events.toSorted((a, b) => +a.at - +b.at)) {
    if (
      !Number.isFinite(+event.at) ||
      (original.date && event.at < original.date) ||
      +event.at > Date.now() + 60000
    )
      throw new NeedsReview('Invalid time ' + event.source);
    const hash = event.copy ? fingerprint(event.copy, event.at) : 'status';
    if (
      last &&
      last.time === +event.at &&
      (hash !== last.hash ||
        last.deleted !== event.deleted ||
        (last.editDate && event.editDate && +last.editDate !== +event.editDate))
    )
      throw new NeedsReview('Ambiguous observations at ' + event.at.toISOString());
    if (event.copy) {
      const entry = distinct.get(hash) ?? {
        copy: event.copy,
        at: event.at,
        editDate: event.editDate,
        aliases: [],
      };
      if (event.alias) entry.aliases.push(event.alias);
      distinct.set(hash, entry);
      latest = event.copy;
      seen = event.at;
      editDate = event.editDate ?? (last?.time === +event.at ? last.editDate : null);
    }
    deleted = event.deleted ? event.at : null;
    receipts[event.source] = hash;
    last = { time: +event.at, hash, deleted: event.deleted, editDate: event.editDate };
  }
  return { latest, seen, deleted, editDate, distinct, receipts };
}

async function readHistory(tx: Transaction, id: number) {
  const versions = await tx
    .select()
    .from(postsVersions)
    .where(eq(postsVersions.post_id, id))
    .orderBy(asc(postsVersions.created_at), asc(postsVersions.id));
  const history = await tx
    .select()
    .from(postsHistory)
    .where(eq(postsHistory.post_id, id))
    .orderBy(asc(postsHistory.created_at), asc(postsHistory.id));
  return { versions, history };
}

async function importOne(tx: Transaction, post: Post) {
  const id = post.post_id;
  if (!Number.isFinite(+post.created_at)) throw new NeedsReview('Unverified original time');
  const { versions, history } = await readHistory(tx, id);
  const fold = reconstruct(post, versions, history);
  if (post.last_seen_key && post.last_seen_key !== 'import')
    throw new NeedsReview('Live state already exists');
  const prior = await tx.select().from(postArchives).where(eq(postArchives.post_id, id));
  if (prior.some((c) => c.source !== 'system' || !fold.distinct.has(c.content_hash)))
    throw new NeedsReview('Conflicting prior archives');
  const destinations = new Map<string, string>();
  for (const [hash, entry] of fold.distinct) {
    const values = {
      ...overrides(post, entry.copy, post.created_at, entry.at),
      legacy_edit_numbers: entry.aliases,
      archived_at: entry.at,
      edit_date: entry.editDate,
    };
    const [saved] = await tx
      .insert(postArchives)
      .values({ post_id: id, source: 'system', content_hash: hash, ...values })
      .onConflictDoUpdate({
        target: [postArchives.post_id, postArchives.content_hash],
        set: values,
      })
      .returning();
    if (retainedHash(post, saved, entry.at) !== hash)
      throw new NeedsReview('Archive round trip failed');
    destinations.set(hash, saved.id);
  }
  const receipts: Record<string, string> = { original: fingerprint(post, post.created_at) };
  for (const [source, hash] of Object.entries(fold.receipts))
    receipts[source] = destinations.get(hash) ?? 'status';
  await replaceLatest(tx, post, fold.latest, fold.seen ?? post.created_at);
  await tx
    .update(posts)
    .set({
      last_seen_at: fold.seen,
      last_seen_key: 'import',
      last_edit_date: fold.editDate,
      deleted_at: fold.deleted,
      updated_at: sql`updated_at`,
    })
    .where(eq(posts.post_id, id));
  await queueProjection(tx, post);
  await tx
    .update(ledger)
    .set({ dirty: false, problem: null, receipts })
    .where(eq(ledger.post_id, id));
}

// Keyset scan each indexed source. Checkpoint and dirty markers commit together.
export async function seedImport(limit = 500) {
  return db.transaction(async (tx) => {
    const [progress] = await tx.select().from(state).where(eq(state.id, 1)).for('update');
    if (progress.closed_at || progress.scanned) return 0;
    const rows = await tx.execute<{ post_id: number }>(sql`
      (SELECT DISTINCT post_id FROM posts_versions WHERE post_id>${progress.cursor} ORDER BY post_id LIMIT ${limit})
      UNION
      (SELECT DISTINCT post_id FROM posts_history WHERE post_id>${progress.cursor} ORDER BY post_id LIMIT ${limit})
      ORDER BY post_id LIMIT ${limit}`);
    if (rows.rows.length) await tx.insert(ledger).values(rows.rows).onConflictDoNothing();
    await tx
      .update(state)
      .set({
        cursor: rows.rows.at(-1)?.post_id ?? progress.cursor,
        scanned: rows.rows.length < limit,
      })
      .where(eq(state.id, 1));
    return rows.rows.length;
  });
}

export async function importBatch(limit = 100) {
  return db.transaction(async (tx) => {
    const [progress] = await tx.select().from(state).where(eq(state.id, 1)).for('share');
    if (progress.closed_at) return 0;
    const work = await tx
      .select({ id: ledger.post_id })
      .from(ledger)
      .where(eq(ledger.dirty, true))
      .orderBy(asc(ledger.post_id))
      .limit(limit)
      .for('update', { skipLocked: true });
    for (const { id } of work) {
      try {
        await tx.transaction(async (inner) => {
          const [post] = await inner
            .select()
            .from(posts)
            .where(eq(posts.post_id, id))
            .for('no key update');
          if (!post) throw new NeedsReview('Missing original');
          await importOne(inner, post);
        });
      } catch (error) {
        if (!(error instanceof NeedsReview)) throw error;
        await tx
          .update(ledger)
          .set({ dirty: false, problem: error.message })
          .where(eq(ledger.post_id, id));
      }
    }
    return work.length;
  });
}

export async function closeImport(indices: string) {
  await db.transaction(async (tx) => {
    const [progress] = await tx.select().from(state).where(eq(state.id, 1)).for('update');
    if (progress.closed_at) return;
    if (!indices || progress.reconciled_indices !== indices)
      throw new Error('Reconcile the current search indices before closing');
    const blockers = await tx.execute(sql`SELECT 1 WHERE
      EXISTS(SELECT FROM post_import_ledger WHERE dirty OR problem IS NOT NULL OR receipts->>'verified' IS NULL)
      OR EXISTS(SELECT FROM posts_versions WHERE NOT checked AND NOT deleted AND new_content IS NOT NULL)
      OR EXISTS(SELECT FROM post_search_pending)`);
    if (!progress.scanned || blockers.rows.length)
      throw new Error('Incomplete scan, unresolved history, pending checker or search work');
    await tx
      .update(state)
      .set({ closed_at: sql`now()` })
      .where(eq(state.id, 1));
  });
}

export async function verifyImport(id: number) {
  return db.transaction(
    async (tx) => {
      const [post] = await tx.select().from(posts).where(eq(posts.post_id, id));
      const [record] = await tx.select().from(ledger).where(eq(ledger.post_id, id));
      if (!post || !record?.receipts || record.dirty || record.problem)
        throw new Error('Unresolved import ' + id);
      const { versions, history } = await readHistory(tx, id);
      const fold = reconstruct(post, versions, history);
      const archives = await tx.select().from(postArchives).where(eq(postArchives.post_id, id));
      const [latest] = await tx.select().from(postsLatest).where(eq(postsLatest.post_id, id));
      const check = (ok: boolean) => {
        if (!ok) throw new Error('Post verification failed ' + id);
      };
      check(fingerprint(post, post.created_at) === record.receipts.original);
      check(archives.filter((a) => a.source === 'system').length === fold.distinct.size);
      for (const [source, hash] of Object.entries(fold.receipts)) {
        const dest = record.receipts[source];
        if (hash === 'status') {
          check(dest === 'status');
          continue;
        }
        const archive = archives.find((row) => row.id === dest);
        const expected = fold.distinct.get(hash)!;
        check(
          !!archive &&
            archive.content_hash === hash &&
            retainedHash(post, archive, archive.archived_at) === hash &&
            +archive.archived_at === +expected.at &&
            Number(archive.edit_date) === Number(expected.editDate) &&
            archive.legacy_edit_numbers.join() === expected.aliases.join(),
        );
      }
      for (const c of archives) check(retainedHash(post, c, c.archived_at) === c.content_hash);
      const current = effective(post, latest);
      if (post.last_seen_key === 'import') {
        check(
          retainedHash(post, latest, fold.seen ?? post.created_at) ===
            fingerprint(fold.latest, fold.seen ?? post.created_at),
        );
        check(
          Number(post.last_seen_at) === Number(fold.seen) &&
            Number(post.deleted_at) === Number(fold.deleted) &&
            Number(post.last_edit_date) === Number(fold.editDate),
        );
      }
      return { post, current, hasOverride: !!latest, versions, history };
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}
