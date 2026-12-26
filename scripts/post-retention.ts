import assert from 'node:assert/strict';
import { pool } from '../src/platform/db/client';
import { getElasticClient } from '../src/platform/elastic/client';
import {
  closeImport,
  importBatch,
  seedImport,
  verifyImport,
} from '../src/domain/posts/import-history';
import { fingerprint, type Copy } from '../src/domain/posts/copy';

async function inventory() {
  const es = getElasticClient();
  const counts = await pool.query(`SELECT
    (SELECT count(*) FROM posts) originals,
    (SELECT count(*) FROM posts WHERE archive) imported,
    (SELECT count(*) FROM posts_versions) versions,
    (SELECT count(*) FROM posts_history) history,
    (SELECT count(*) FROM (SELECT post_id FROM posts_versions INTERSECT SELECT post_id FROM posts_history) s) overlap,
    (SELECT count(*) FROM posts_versions WHERE NOT checked AND NOT deleted AND new_content IS NOT NULL) pending_mentions,
    (SELECT count(*) FROM (SELECT post_id,created_at FROM posts_versions GROUP BY 1,2 HAVING count(*)>1) s) ties,
    (SELECT count(*) FROM (SELECT post_id FROM posts_versions WHERE deleted GROUP BY 1 HAVING count(*)>1) s) repeated_deletions,
    (SELECT count(*) FROM posts WHERE deleted_at IS NOT NULL) deleted,
    (SELECT count(*) FROM post_search_pending) pending_sync,
    (SELECT count(*) FROM post_import_ledger WHERE dirty) dirty,
    (SELECT count(*) FROM post_import_ledger WHERE problem IS NOT NULL) unresolved`);
  console.log(counts.rows[0], (await pool.query('SELECT * FROM post_import_state')).rows);
  console.log((await pool.query('SELECT source,count(*) FROM post_archives GROUP BY source')).rows);
  console.log('Alias', await es.indices.getAlias({ name: 'posts' }));
  for (const index of ['posts_v3', 'posts', 'posts_history']) {
    console.log(
      index,
      (await es.indices.exists({ index })) ? (await es.count({ index })).count : 'absent',
    );
  }
  console.log(
    'Indexed histories',
    (await es.count({ index: 'posts_v3', query: { range: { versions_count: { gt: 0 } } } })).count,
  );
}

async function indexIdentity() {
  const settings = await getElasticClient().indices.getSettings({
    index: ['posts_v3', 'posts_history'],
    name: 'index.uuid',
    ignore_unavailable: true,
  });
  const uuid = (name: string) => settings[name]?.settings?.index?.uuid;
  assert.ok(uuid('posts_v3'), 'Missing posts_v3');
  return JSON.stringify({ posts: uuid('posts_v3'), history: uuid('posts_history') ?? null });
}

// Check the original before a shadow projection can replace it. A search
// document may disagree with PostgreSQL even when all nested edits agree.
async function compareOriginals() {
  const es = getElasticClient();
  let cursor = 0,
    conflicts = 0;
  for (;;) {
    const { rows } = await pool.query<Copy & { post_id: number; created_at: Date }>(
      `
      WITH ids AS (
        (SELECT DISTINCT post_id FROM posts_versions WHERE post_id>$1 ORDER BY post_id LIMIT 200)
        UNION
        (SELECT DISTINCT post_id FROM posts_history WHERE post_id>$1 ORDER BY post_id LIMIT 200)
        ORDER BY post_id LIMIT 200
      )
      SELECT p.post_id,p.title,p.content,p.created_at FROM ids JOIN posts p USING(post_id)
      ORDER BY post_id`,
      [cursor],
    );
    if (!rows.length) return conflicts;
    const result = await es.mget<Copy & { post_id: number }>({
      index: 'posts_v3',
      ids: rows.map((p) => String(p.post_id)),
      _source: ['post_id', 'title', 'content'],
    });
    for (const [i, row] of rows.entries()) {
      const doc = result.docs[i];
      assert.ok('found' in doc, 'Could not read original ' + row.post_id);
      if (!doc.found) continue; // Rebuilt from the PostgreSQL parent.
      const source = doc._source;
      if (
        !source ||
        source.post_id !== row.post_id ||
        fingerprint(row, row.created_at) !== fingerprint(source, row.created_at)
      ) {
        console.error('Conflicting original', row.post_id);
        conflicts++;
      }
    }
    cursor = rows.at(-1)!.post_id;
  }
}

// Walk from the old search indices back to the source tables as well.
// Checking only PostgreSQL IDs misses copies that exist solely in Elasticsearch.
async function reconcile(checkpoint = false) {
  const indices = await indexIdentity();
  if (checkpoint) {
    const reset = await pool.query(
      'UPDATE post_import_state SET reconciled_indices=NULL WHERE id=1 AND closed_at IS NULL',
    );
    assert.equal(reset.rowCount, 1, 'Historical import closed');
    // A new index requires a new verification of every imported projection.
    await pool.query(
      `UPDATE post_import_ledger SET receipts=receipts-'verified' WHERE receipts ? 'verified'`,
    );
  }
  const es = getElasticClient();
  let conflicts = await compareOriginals();
  for (const index of ['posts_history', 'posts_v3']) {
    if (!(await es.indices.exists({ index }))) {
      if (index === 'posts_history') {
        console.warn('Separate history index absent');
        continue;
      }
      throw new Error('Missing posts_v3');
    }
    const history = index === 'posts_history';
    let scanned = 0;
    type Legacy = Copy & {
      id: string;
      post_id: number;
      deleted: boolean;
      created_at: string;
      versions?: {
        id: string;
        version_number: number;
        created_at: string;
        edit_date: string | null;
        new_title: string | null;
        new_content: string | null;
        deleted: boolean;
      }[];
    };
    for await (const result of es.helpers.scrollSearch<Legacy>({
      index,
      sort: ['_doc'],
      size: 200,
      scroll: '2m',
      query: history
        ? { match_all: {} }
        : { nested: { path: 'versions', query: { match_all: {} } } },
      _source: history
        ? true
        : [
            'post_id',
            'versions.id',
            'versions.version_number',
            'versions.created_at',
            'versions.edit_date',
            'versions.deleted',
            'versions.new_title',
            'versions.new_content',
          ],
    })) {
      const sources = result.body.hits.hits.map((hit) => hit._source!);
      const ids = sources.map((s) => s.post_id);
      const rows = history
        ? await pool.query<Legacy>('SELECT * FROM posts_history WHERE post_id=ANY($1::int[])', [
            ids,
          ])
        : await pool.query<{
            id: string;
            post_id: number;
            deleted: boolean;
            new_title: string | null;
            new_content: string | null;
            num: number;
            created_at: Date;
            edit_date: Date | null;
          }>(
            `SELECT *,row_number() OVER(PARTITION BY post_id ORDER BY created_at,id)::int num FROM posts_versions WHERE post_id=ANY($1::int[])`,
            [ids],
          );
      const byId = new Map(rows.rows.map((row) => [row.id, row] as const));
      for (const src of sources) {
        for (const entry of history ? [src] : (src.versions ?? [])) {
          scanned++;
          const row = byId.get(entry.id);
          let ok = row && row.post_id === src.post_id && row.deleted === entry.deleted;
          if (row && 'num' in row && 'version_number' in entry) {
            ok =
              ok &&
              row.num === entry.version_number &&
              +row.created_at === +new Date(entry.created_at) &&
              row.edit_date?.toISOString() === (entry.edit_date ?? undefined) &&
              row.new_title === entry.new_title &&
              fingerprint({ title: '', content: row.new_content ?? '' }, row.created_at) ===
                fingerprint({ title: '', content: entry.new_content ?? '' }, row.created_at);
          } else if (row && 'title' in row && 'title' in entry) {
            const at = new Date(entry.created_at);
            ok =
              ok &&
              +at === +new Date(row.created_at) &&
              fingerprint(entry, at) === fingerprint(row, at);
          } else ok = false;
          if (!ok) {
            console.error('Unresolved search copy', index, src.post_id, entry.id);
            conflicts++;
          }
        }
      }
    }
    console.log('Reconciled', index, scanned);
  }
  assert.equal(conflicts, 0, 'Preserve and review unresolved copies before switching');
  if (checkpoint) {
    assert.equal(indices, await indexIdentity(), 'Indices changed during reconciliation');
    const saved = await pool.query(
      'UPDATE post_import_state SET reconciled_indices=$1 WHERE id=1 AND closed_at IS NULL',
      [indices],
    );
    assert.equal(saved.rowCount, 1, 'Historical import closed');
  }
}

async function verify(checkpoint = false, full = false) {
  const es = getElasticClient();
  assert.deepEqual(Object.keys(await es.indices.getAlias({ name: 'posts' })), ['posts_v3']);
  let cursor = 0;
  for (;;) {
    const { rows } = await pool.query<{ post_id: number }>(
      `SELECT post_id FROM post_import_ledger WHERE post_id>$1
        AND (NOT $2::boolean OR dirty OR problem IS NOT NULL OR receipts->>'verified' IS NULL)
        ORDER BY post_id LIMIT 100`,
      [cursor, checkpoint && !full],
    );
    if (!rows.length) break;
    const docs = await es.mget<
      Copy & {
        latest?: Copy;
        search_revision: number;
        has_latest_override: boolean;
        deleted_at?: string;
        versions_count?: number;
        versions?: { id: string; version_number: number }[];
      }
    >({ index: 'posts_v3', ids: rows.map((r) => String(r.post_id)) });
    for (const [i, { post_id: id }] of rows.entries()) {
      const { post, current, hasOverride, versions } = await verifyImport(id);
      const doc = docs.docs[i];
      assert.ok('_source' in doc && doc._source, 'Missing ES post ' + id);
      const src = doc._source;
      assert.equal(src.search_revision, post.search_revision, 'Revision ' + id);
      assert.equal(src.has_latest_override, hasOverride);
      assert.equal(!!src.latest, hasOverride);
      assert.equal(src.deleted_at ?? null, post.deleted_at?.toISOString() ?? null);
      assert.equal(
        fingerprint(post, post.created_at),
        fingerprint(src, post.created_at),
        'Original ' + id,
      );
      const at = post.last_seen_at ?? post.created_at;
      assert.equal(fingerprint(current, at), fingerprint(src.latest ?? src, at), 'Latest ' + id);
      assert.equal(src.versions_count ?? 0, versions.length, 'Legacy count ' + id);
      assert.equal(src.versions?.length ?? 0, versions.length, 'Missing old links ' + id);
      assert.equal(
        new Set(src.versions?.map((v) => v.version_number)).size,
        versions.length,
        'Duplicate old links ' + id,
      );
      for (const legacy of src.versions ?? [])
        assert.equal(
          versions[legacy.version_number - 1]?.id,
          legacy.id,
          'Check old links on ' + id,
        );
      // A concurrent edit re-dirties the ledger and reimport replaces all
      // receipts. Never bless a different generation from the one checked.
      if (checkpoint) {
        const marked = await pool.query(
          `UPDATE post_import_ledger l
          SET receipts=jsonb_set(l.receipts,'{verified}',to_jsonb(p.search_revision::text))
          FROM posts p WHERE l.post_id=$1 AND p.post_id=l.post_id
            AND p.search_revision=$2 AND NOT l.dirty AND l.problem IS NULL`,
          [id, post.search_revision],
        );
        assert.equal(marked.rowCount, 1, 'Post changed during verification ' + id);
      }
      cursor = id;
    }
    console.log('Verified through', cursor);
  }
  const missing = await pool.query(`SELECT post_id FROM
    (SELECT post_id FROM posts_versions UNION SELECT post_id FROM posts_history) s
    LEFT JOIN post_import_ledger USING(post_id) WHERE receipts IS NULL LIMIT 1`);
  assert.equal(missing.rowCount, 0, 'Missing source receipts');
}

async function main() {
  const command = process.argv[2];
  if (command === 'inventory') return inventory();
  if (command === 'reconcile' && !process.argv[3]) return reconcile();
  if (command === 'verify' && !process.argv[3]) return verify();
  if (process.env.POST_RETENTION !== 'shadow' || process.argv[3] !== '--apply')
    throw new Error('Write commands require shadow mode and --apply');
  if (command === 'reconcile') return reconcile(true);
  if (command === 'verify') return verify(true);
  if (command === 'backfill') {
    const { rows } = await pool.query(
      'SELECT reconciled_indices,closed_at FROM post_import_state WHERE id=1',
    );
    assert.ok(!rows[0].closed_at, 'Historical import closed');
    assert.equal(
      rows[0].reconciled_indices,
      await indexIdentity(),
      'Run reconcile --apply before backfill',
    );
    while (await seedImport()) {
      /* checkpoint each page */
    }
    let processed = 0;
    for (;;) {
      const n = await importBatch();
      if (!n) break;
      processed += n;
      console.log('Imported or flagged', processed);
    }
    console.log(
      (
        await pool.query(
          'SELECT post_id,problem FROM post_import_ledger WHERE problem IS NOT NULL LIMIT 100',
        )
      ).rows,
    );
    return;
  }
  if (command === 'close') {
    await verify(true, true);
    await closeImport(await indexIdentity());
    return;
  }
  throw new Error('Expected inventory, reconcile, backfill, verify or close');
}
main()
  .finally(async () => {
    await pool.end();
    if (process.env.ELASTIC_SEARCH_URL) await getElasticClient().close();
  })
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
