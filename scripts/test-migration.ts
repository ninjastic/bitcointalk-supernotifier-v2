import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import express from 'express';

const containers: string[] = [];

function docker(...args: string[]): string {
  return execFileSync('docker', args, { encoding: 'utf8' }).trim();
}

function service(image: string, port: number, ...options: string[]): string {
  const id = docker('run', '--rm', '-d', '-p', `127.0.0.1::${port}`, ...options, image);
  containers.push(id);
  const address = docker('port', id, String(port));
  assert.match(address, /^127\.0\.0\.1:\d+$/);
  return address.split(':')[1];
}

function run(...args: string[]) {
  execFileSync('bun', args, { stdio: 'inherit', timeout: 60000 });
}

async function testMigration() {
  const password = crypto.randomUUID();
  const pgPort = service('postgres:16', 5432, '-e', `POSTGRES_PASSWORD=${password}`);
  const redisPort = service('redis:alpine', 6379);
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
  Object.assign(process.env, {
    NODE_ENV: 'test',
    HEARTBEAT_MERITS: '',
    HEARTBEAT_POSTS: '',
    POSTGRES_HOST: '127.0.0.1',
    POSTGRES_PORT: pgPort,
    POSTGRES_USER: 'postgres',
    POSTGRES_PASSWORD: password,
    POSTGRES_DB: 'postgres',
    REDIS_HOST: '127.0.0.1',
    REDIS_PORT: redisPort,
    REDIS_PASSWORD: '',
    ELASTIC_SEARCH_URL: url,
    ELASTIC_SEARCH_USER: '',
    ELASTIC_SEARCH_PASSWORD: '',
  });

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
        containers[0],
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
  docker('exec', containers[0], 'psql', '-U', 'postgres', '-c', 'CREATE TABLE users (id uuid)');
  rejectInvalidBaseline();
  docker('exec', containers[0], 'psql', '-U', 'postgres', '-c', 'DROP TABLE users');
  run('run', 'db:migrate');

  // Recreate the pre-Drizzle shape in a separate database with existing data.
  docker('exec', containers[0], 'createdb', '-U', 'postgres', 'legacy');
  execFileSync(
    'docker',
    [
      'exec',
      '-i',
      containers[0],
      'psql',
      '-U',
      'postgres',
      '-d',
      'legacy',
      '-v',
      'ON_ERROR_STOP=1',
    ],
    {
      input:
        readFileSync('drizzle/0000_baseline.sql', 'utf8') +
        `
      ALTER TABLE users DROP COLUMN enable_legacy_notifications;
      ALTER TABLE advanced_match_boards DROP COLUMN name;
      INSERT INTO users (telegram_id, alternative_usernames, enable_mentions, enable_merits)
      VALUES (42, '{}', true, false);
      INSERT INTO boards (board_id, name) VALUES (1, 'Test');
      INSERT INTO advanced_matches (telegram_id) VALUES (42);
      INSERT INTO advanced_match_boards (advanced_match_id, board_id) SELECT id, 1 FROM advanced_matches;
    `,
    },
  );
  process.env.POSTGRES_DB = 'legacy';
  run('run', 'db:baseline');
  // Existing installations may already have the original baseline hash.
  docker(
    'exec',
    containers[0],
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
  const { db, pool } = await import('../src/platform/db/client.js');
  const { cache, closeCache } = await import('../src/platform/cache/cache.js');
  const { getElasticClient } = await import('../src/platform/elastic/client.js');
  const { SyncTopicsPipeline } = await import('../src/apps/elastic-sync/pipelines/sync-topics.js');
  const es = getElasticClient();
  try {
    const journal = await pool.query('SELECT created_at FROM drizzle.__drizzle_migrations');
    assert.equal(new Set(journal.rows.map((row) => row.created_at)).size, journal.rowCount);
    assert.equal((await db.query.users.findFirst()).enable_legacy_notifications, false);
    const match = await db.query.advancedMatches.findFirst({ with: { boards: true } });
    assert.equal(match.boards[0].name, null);

    await pool.query(`
      INSERT INTO posts (post_id, topic_id, title, author, author_uid, content, date, boards, notified_to, updated_at)
      VALUES (42, 13, 'Topic', 'Author', 10, 'Text', now(), '{}', '{12,13}', '2026-01-01 10:20:30.123456');
      INSERT INTO topics (topic_id, post_id, updated_at) VALUES (13, 42, '2026-01-01 11:22:33.123456');
      INSERT INTO merits (amount, sender, sender_uid, receiver, receiver_uid, date, post_id, topic_id, notified_to)
      VALUES (5, 'Alice', 15, 'Author', 10, now(), 42, 13, '{14}');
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
    app.use(require('../src/apps/api/routes').default);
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
        INSERT INTO merits (amount,sender,sender_uid,receiver,receiver_uid,date,post_id,topic_id,notified_to)
        SELECT 1,'Sender',n,'Author',10,now(),42,13,'{}' FROM generate_series(200,202) n;
        UPDATE merits SET updated_at = now();
      `);
      const { SyncMeritsPipeline } =
        await import('../src/apps/elastic-sync/pipelines/sync-merits.js');
      const pipeline = new SyncMeritsPipeline(db, es);
      Object.assign(pipeline, { SYNC_BATCH_SIZE: 2 });
      await pipeline.execute(true);
      await es.indices.refresh();
      assert.equal((await es.count({ index: 'merits' })).count, 4);
      await pool.query("UPDATE merits SET updated_at=now(), notified_to='{44,45}'");
      await pipeline.execute();
      await es.indices.refresh();
      assert.equal(
        (await es.count({ index: 'merits', query: { term: { notification_count: 2 } } })).count,
        4,
      );
      await pool.query(`
        INSERT INTO posts(post_id,topic_id,title,author,author_uid,content,date,boards,notified_to)
        SELECT n,n,'Test topic','Fixture',98,'Test',now(),'{}','{}' FROM generate_series(91,93) n;
        INSERT INTO topics(topic_id,post_id) SELECT n,n FROM generate_series(91,93) n;
      `);
      const { SyncPostsPipeline } =
        await import('../src/apps/elastic-sync/pipelines/sync-posts.js');
      for (const sync of [new SyncPostsPipeline(db, es), new SyncTopicsPipeline(db, es)]) {
        Object.assign(sync, { SYNC_BATCH_SIZE: 2 });
        await sync.execute();
      }
      await es.indices.refresh();
      for (const index of ['topics_v2', 'posts_v3']) {
        assert.equal((await es.count({ index })).count, 4);
      }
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
    const { notificationRegressions } = await import('./notification-regressions.js');
    await notificationRegressions();
  } finally {
    await Promise.all([es.close(), closeCache(), pool.end()]);
  }
}

testMigration()
  .then(() => console.log('Migration and synchronization checks passed.'))
  .finally(() => {
    if (containers.length) docker('rm', '-f', ...containers);
  })
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
