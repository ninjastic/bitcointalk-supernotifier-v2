import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import express from 'express';

import { docker, run, service, withTestServices } from './services';

async function testMigration(postgres: string) {
  const esPort = service(
    'elasticsearch:8.16.4',
    9200,
    '-e',
    'discovery.type=single-node',
    '-e',
    'xpack.security.enabled=false',
    '-e',
    'ES_JAVA_OPTS=-Xms512m -Xmx512m',
  );
  const url = `http://127.0.0.1:${esPort}`;
  process.env.ELASTIC_SEARCH_URL = url;

  for (let i = 0; i < 90; i++) {
    const ready = await fetch(url)
      .then((r) => r.ok)
      .catch(() => false);
    if (ready) break;
    await Bun.sleep(1000);
  }
  assert.ok((await fetch(url)).ok);
  function rejectInvalidBaseline() {
    assert.throws(
      () => execFileSync('bun', ['run', 'db:baseline'], { stdio: 'pipe' }),
      /Incomplete legacy schema/,
    );
    assert.equal(
      docker(
        'exec',
        postgres,
        'psql',
        '-U',
        'postgres',
        '-Atc',
        "SELECT to_regclass('drizzle.__drizzle_migrations')",
      ),
      '',
    );
  }
  rejectInvalidBaseline();
  docker('exec', postgres, 'psql', '-U', 'postgres', '-c', 'CREATE TABLE users (id uuid)');
  rejectInvalidBaseline();
  docker('exec', postgres, 'psql', '-U', 'postgres', '-c', 'DROP TABLE users');
  run('run', 'db:migrate');

  // Recreate the pre-Drizzle shape in a separate database with existing data.
  docker('exec', postgres, 'createdb', '-U', 'postgres', 'legacy');
  execFileSync(
    'docker',
    ['exec', '-i', postgres, 'psql', '-U', 'postgres', '-d', 'legacy', '-v', 'ON_ERROR_STOP=1'],
    {
      input:
        readFileSync('drizzle/0000_baseline.sql', 'utf8') +
        `
      ALTER TABLE users DROP COLUMN enable_legacy_notifications;
      ALTER TABLE advanced_match_boards DROP COLUMN name;
      INSERT INTO users (telegram_id, alternative_usernames, enable_mentions, enable_merits)
      VALUES (42, '{}', true, false);
      INSERT INTO tracked_phrases (telegram_id, phrase, created_at)
      VALUES (42, 'Bitcoin', '2025-01-01'), (42, 'BITCOIN', '2025-01-02'), (42, 'Bitcoin', '2025-01-03');
      INSERT INTO boards (board_id, name) VALUES (1, 'Test');
      INSERT INTO advanced_matches (telegram_id) VALUES (42);
      INSERT INTO advanced_match_boards (advanced_match_id, board_id) SELECT id, 1 FROM advanced_matches;
      INSERT INTO posts (post_id, topic_id, title, author, author_uid, content, date, boards, notified_to)
      VALUES (1, 1, 'Legacy OP', 'Author', 10, 'Text', now(), '{}', '{}');
      INSERT INTO tracked_topics (topic_id, post_id, tracking) VALUES (1, 1, '{42}');
      INSERT INTO tracked_topics_users (tracked_topic_id, telegram_id, username, created_at)
      VALUES
        (1, 42, 'Alice', '2025-01-01'),
        (1, 42, ' alice ', '2025-01-02');
      INSERT INTO posts_versions (post_id, new_content) VALUES (1, 'Legacy edit');
      INSERT INTO notifications (telegram_id, type, metadata, created_at)
      VALUES
        (42, 'post_mention', '{"post_id": 1, "history": false}', now() - interval '1 day'),
        (42, 'post_mention', '{"post_id": 1, "history": false}', now() - interval '30 days'),
        (42, 'merit', '{"post_id": 1, "merit_id": "m-legacy"}', now() - interval '1 day');
    `,
    },
  );
  process.env.POSTGRES_DB = 'legacy';
  run('run', 'db:baseline');
  // Existing installations may already have the original baseline hash.
  docker(
    'exec',
    postgres,
    'psql',
    '-U',
    'postgres',
    '-d',
    'legacy',
    '-v',
    'ON_ERROR_STOP=1',
    '-c',
    "UPDATE drizzle.__drizzle_migrations SET hash = 'previous-baseline'",
  );
  run('run', 'db:baseline');
  run('run', 'db:migrate');
  run('run', 'db:migrate');

  // Import clients only after pointing them at the disposable services.
  const { db, pool } = await import('../../src/platform/db/client.js');
  const { cache, closeCache } = await import('../../src/platform/cache/cache.js');
  const { getElasticClient } = await import('../../src/platform/elastic/client.js');
  const { SyncTopicsPipeline } =
    await import('../../src/apps/elastic-sync/pipelines/sync-topics.js');
  const es = getElasticClient();
  try {
    const journal = await pool.query('SELECT created_at FROM drizzle.__drizzle_migrations');
    assert.equal(new Set(journal.rows.map((row) => row.created_at)).size, journal.rowCount);
    const phrases = await db.query.trackedPhrases.findMany();
    assert.deepEqual(
      phrases.map((row) => row.phrase),
      ['Bitcoin'],
    );
    const existingUser = await db.query.users.findFirst();
    assert.equal(existingUser.enable_topics, false);
    const topicUsers = await db.query.trackedTopicsUsers.findMany();
    assert.deepEqual(
      topicUsers.map((row) => row.username),
      ['Alice'],
    );
    const legacyAddresses = await pool.query<{ oid: string | null }>(
      "SELECT to_regclass('public.addresses') AS oid",
    );
    assert.equal(legacyAddresses.rows[0].oid, null);
    const droppedCols = await pool.query<{ field: string }>(`
      SELECT table_name || '.' || column_name AS field
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND (
          (table_name = 'users' AND column_name IN ('enable_legacy_notifications', 'language'))
          OR (table_name = 'advanced_match_boards' AND column_name = 'name')
          OR (table_name IN ('posts', 'posts_history') AND column_name IN ('boards', 'notified', 'notified_to'))
          OR (table_name IN ('merits', 'modlog') AND column_name IN ('notified', 'notified_to'))
        )
    `);
    assert.equal(droppedCols.rowCount, 0);
    const legacyIndexes = await pool.query<{ indexname: string }>(`
      SELECT indexname
      FROM pg_indexes
      WHERE schemaname = 'public'
        AND indexname IN (
          'IDX_6eac004702f2176fcddd7d4959',
          'posts_updated_at_idx',
          'posts_updated_at_idx2'
        )
    `);
    assert.equal(legacyIndexes.rowCount, 0);
    const postsCompositeIdx = await pool.query<{ indexname: string }>(`
      SELECT indexname
      FROM pg_indexes
      WHERE schemaname = 'public'
        AND indexname = 'posts_updated_at_asc_post_id_asc'
    `);
    assert.equal(postsCompositeIdx.rowCount, 1);
    const legacyVersions = await pool.query<{ checked: boolean }>(
      'SELECT checked FROM posts_versions WHERE post_id = 1',
    );
    assert.equal(legacyVersions.rows[0].checked, true);
    const [insertedVersion] = await pool
      .query<{ checked: boolean }>(
        "INSERT INTO posts_versions (post_id, new_content) VALUES (1, 'New edit') RETURNING checked",
      )
      .then((res) => res.rows);
    assert.equal(insertedVersion.checked, false);
    const backfilledKeys = await pool.query<{ dedupe_key: string | null }>(
      'SELECT dedupe_key FROM notifications ORDER BY created_at DESC, type',
    );
    assert.deepEqual(
      backfilledKeys.rows
        .map((row) => row.dedupe_key)
        .toSorted((a, b) => String(a).localeCompare(String(b))),
      ['merit-42-m-legacy', null, 'post-42-1'].toSorted((a, b) =>
        String(a).localeCompare(String(b)),
      ),
    );

    await pool.query(`
      INSERT INTO posts (post_id, topic_id, title, author, author_uid, content, date, updated_at)
      VALUES (42, 13, 'Topic', 'Author', 10, 'Text', now(), '2026-01-01 10:20:30.123456');
      INSERT INTO topics (topic_id, post_id, updated_at) VALUES (13, 42, '2026-01-01 11:22:33.123456');
      INSERT INTO merits (amount, sender, sender_uid, receiver, receiver_uid, date, post_id, topic_id)
      VALUES (5, 'Alice', 15, 'Author', 10, now(), 42, 13);
    `);
    run('src/apps/elastic-sync/main.ts', '--bootstrap', '--exitAfter');
    run('--aot', 'src/apps/elastic-sync/main.ts', '--bootstrap', '--exitAfter');
    await new SyncTopicsPipeline(db, es).execute();
    assert.deepEqual(await cache.recover('topics-sync-state'), {
      lastUpdatedAt: '2026-01-01 11:22:33.123456',
      lastId: 13,
    });
    const topic = await es.get<{ post: { updated_at: string } }>({ index: 'topics_v2', id: '13' });
    assert.equal(topic._source.post.updated_at, '2026-01-01T10:20:30.123Z');
    await es.indices.refresh();

    const app = express();
    app.use(require('../../src/apps/api/routes').default);
    const server = app.listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const meta = await fetch(base + '/meta').then((r) => r.json());
      assert.deepEqual(meta, {
        result: 'success',
        message: null,
        data: { mentions: 2, merits: 1, total: 3 },
      });
      for (const route of ['/merits/count', '/users/Author/merits']) {
        const to = new Date(Date.now() + 3600000).toISOString();
        const { data } = (await fetch(`${base}${route}?to=${to}`).then((r) => r.json())) as {
          data: { total_transactions: number; total_sum_merits: number };
        };
        assert.equal(data.total_transactions, 1);
        assert.equal(data.total_sum_merits, 5);
      }
      const unknown = await fetch(base + '/users/unknown');
      assert.equal(unknown.status, 200);
      assert.deepEqual(await unknown.json(), {
        result: 'success',
        message: 'User not found',
        data: null,
      });
      await pool.query(`
        INSERT INTO merits (amount,sender,sender_uid,receiver,receiver_uid,date,post_id,topic_id)
        SELECT 1,'Sender',n,'Author',10,now(),42,13 FROM generate_series(200,202) n;
        UPDATE merits SET updated_at = now();
      `);
      const { SyncMeritsPipeline } =
        await import('../../src/apps/elastic-sync/pipelines/sync-merits.js');
      const pipeline = new SyncMeritsPipeline(db, es);
      Object.assign(pipeline, { SYNC_BATCH_SIZE: 2 });
      await pipeline.execute(true);
      await es.indices.refresh();
      assert.equal((await es.count({ index: 'merits' })).count, 4);
      await pool.query('UPDATE merits SET updated_at=now(), amount=2');
      await pipeline.execute();
      await es.indices.refresh();
      assert.equal((await es.count({ index: 'merits', query: { term: { amount: 2 } } })).count, 4);
      await pool.query(`
        INSERT INTO posts(post_id,topic_id,title,author,author_uid,content,date)
        SELECT n,n,'Test topic','Fixture',98,'Test',now() FROM generate_series(91,93) n;
        INSERT INTO topics(topic_id,post_id) SELECT n,n FROM generate_series(91,93) n;
      `);
      const { SyncPostsPipeline } =
        await import('../../src/apps/elastic-sync/pipelines/sync-posts.js');
      for (const sync of [new SyncPostsPipeline(db, es), new SyncTopicsPipeline(db, es)]) {
        Object.assign(sync, { SYNC_BATCH_SIZE: 2 });
        await sync.execute();
      }
      await es.indices.refresh();
      assert.equal((await es.count({ index: 'topics_v2' })).count, 4);
      assert.equal((await es.count({ index: 'posts_v3' })).count, 5);
      await es.indices.deleteAlias({ index: 'posts_v3', name: 'posts' });
      const failed = await fetch(base + '/users/unknown', { signal: AbortSignal.timeout(5000) });
      assert.equal(failed.status, 500);
      assert.deepEqual(await failed.json(), {
        result: 'fail',
        message: 'Something went wrong',
        data: null,
      });
    } finally {
      server.close();
    }
  } finally {
    await Promise.all([es.close(), closeCache(), pool.end()]);
  }
}

withTestServices(testMigration)
  .then(() => console.log('Migration and synchronization checks passed.'))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
