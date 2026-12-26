import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { Worker } from 'bullmq';
import { eq } from 'drizzle-orm';
import express from 'express';
import { docker, service, run, withTestServices } from './services';

const at = (day: number) => new Date(Date.UTC(2025, 0, day));

const live = (post_id: number, content: string, title = 'Red') => ({
  post_id,
  topic_id: post_id,
  content,
  title,
  date: at(1),
  author: 'Author',
  author_uid: 7,
});

const quote = (author: string, text: string) =>
  `<div class="quoteheader"><a href="https://bitcointalk.org/index.php?topic=42.msg123#msg123">Quote from: ${author} on Saturday</a></div><div class="quote">${text}</div>`;

const page = (topicId: number, body: string, replies: [number, string, string?][] = []) => {
  const row = ([id, text, date = 'December 19, 2026, 05:25:33 PM']: [number, string, string?]) =>
    `<tr><td><table><tr><td><table><tr>
      <td class="poster_info"><b><a href="?action=profile;u=7">Author</a></b></td>
      <td class="td_headerandpost"><table><tr><td><div id="subject_${id}"><a href="?topic=${topicId}.msg${id}#msg${id}">Red</a></div>
      <div>${date}</div></td></tr></table><div class="post">${text}</div></td>
      </tr></table></td></tr></table></td></tr>`;
  return `<form id="quickModForm"><table class="bordercolor">${row([topicId, body])}${replies.map(row).join('')}</table></form>`;
};

async function rehearse(postgres: string) {
  const esPort = service(
    'elasticsearch:8.16.4',
    9200,
    '-e',
    'discovery.type=single-node',
    '-e',
    'path.repo=/tmp/retention-snapshots',
    '-e',
    'xpack.security.enabled=false',
    '-e',
    'ES_JAVA_OPTS=-Xms512m -Xmx512m',
  );
  const node = 'http://127.0.0.1:' + esPort;
  Object.assign(process.env, {
    POST_RETENTION: 'shadow',
    POST_ARCHIVE_TOKEN: crypto.randomUUID(),
    POST_CAPTURE_ENABLED: 'true',
    ELASTIC_SEARCH_URL: node,
    CENSOR_FILE_PATH: 'censor.json.example',
  });
  run('run', 'db:migrate');
  const { db, pool } = await import('../../src/platform/db/client.js');
  const { posts } = await import('../../src/platform/db/schema/index.js');
  const { getElasticClient } = await import('../../src/platform/elastic/client.js');
  const { closeCache, getRedisConfig } = await import('../../src/platform/cache/cache.js');
  const { getForumScraperQueue, FORUM_SCRAPER_QUEUE_NAME } =
    await import('../../src/platform/queues/forum-scraper.js');
  const { seedImport, importBatch, verifyImport, closeImport } =
    await import('../../src/domain/posts/import-history.js');
  const { observePage, confirmDeletion } = await import('../../src/domain/posts/retention.js');
  const { timeline, capturePost, dispatchCaptures, requestArchive } =
    await import('../../src/domain/posts/captures.js');
  const { checkPosts } = await import('../../src/domain/posts/checkers/checker.js');
  const {
    scrapePostVersion,
    scrapeRecentPosts,
    scrapeTopicOp,
    discoverPost,
    scrapePost,
    saveImportedPage,
  } = await import('../../src/domain/posts/scraper/post-scraper.js');
  const { api } = await import('../../src/platform/forum/http.js');
  const { invalidateCensorJSONCache } = await import('../../src/platform/forum/censor-cache.js');
  const { SyncPostsPipeline } = await import('../../src/apps/elastic-sync/pipelines/sync-posts.js');
  const es = getElasticClient();
  const sync = new SyncPostsPipeline(db, es);
  const sql = async (query: string) => (await pool.query(query)).rows;
  const current = async (id: number) => (await timeline(id))!;
  const update = (id: number, content: string, day: number, title = 'Red') =>
    observePage([live(id, content, title)], { at: at(day), trigger: 'test', target: id });
  const queue = getForumScraperQueue();
  try {
    await sql(`INSERT INTO posts(post_id,topic_id,title,content,date,author,author_uid,created_at,checked)
      SELECT id,id,'Red',body,CASE WHEN id=81012 THEN now()-interval '2 minutes' ELSE '2025-01-01' END,'Author',7,'2025-01-01',true FROM (VALUES
      (81001,'dinner tonight'),(81002,'apple'),(81003,'unchanged'),(81004,'inherited'),(81005,'cleared'),
      (81006,'A'),(81007,'A'),(81008,'A'),(81009,'pizza'),(81010,'pizza'),(81011,'A'),(81012,'A')) AS t(id,body);
      INSERT INTO posts_versions(post_id,new_content,new_title,created_at,checked,deleted) VALUES
        (81006,'B',NULL,'2025-01-02',true,false),(81006,NULL,'C','2025-01-03',true,false),
        (81007,'B',NULL,'2025-01-02',true,false),(81007,'C',NULL,'2025-01-03',true,false),
        (81007,'B',NULL,'2025-01-04',true,false),(81007,NULL,NULL,'2025-01-05',true,true);
      INSERT INTO posts_history(post_id,content,title,date,version,created_at)
      VALUES (81007,'B','Red','2025-01-01',1,'2025-01-01 06:00:00');`);
    await assert.rejects(sql("UPDATE posts SET title='rewrite' WHERE post_id=81006"), /immutable/);
    assert.equal(await seedImport(1), 1);
    assert.equal(await seedImport(10), 1);
    assert.equal(await importBatch(1), 1);
    assert.equal(await importBatch(), 1);
    const before = await current(81007);
    assert.equal(before.latest.content, 'B');
    assert.equal(before.archives.length, 2);
    assert.deepEqual(before.archives[0].legacy_edit_numbers, [1, 3]);
    assert.equal(before.archives[0].archived_at.toISOString(), '2025-01-01T06:00:00.000Z');
    assert.ok(before.deleted_at);
    await sql(
      "INSERT INTO posts_versions(post_id,new_content,created_at,checked) VALUES(81006,'C','2025-01-04',true)",
    );
    assert.equal(await importBatch(), 1);
    assert.equal(await importBatch(), 0);
    assert.equal((await current(81006)).archives.length, 3);
    assert.equal((await current(81006)).latest.title, 'C');
    await verifyImport(81006);
    await verifyImport(81007);
    assert.equal((await sql('SELECT FROM post_mention_inputs WHERE telegram_pending')).length, 0);
    await assert.rejects(closeImport('unchecked'), /Reconcile/);
    for (let i = 0; i < 90; i++) {
      if (
        await fetch(node)
          .then((r) => r.ok)
          .catch(() => false)
      )
        break;
      await Bun.sleep(1000);
    }
    await sync.execute(true);
    const { SyncPostsVersionsPipeline } =
      await import('../../src/apps/elastic-sync/pipelines/sync-posts-versions.js');
    const { SyncPostsHistoryPipeline } =
      await import('../../src/apps/elastic-sync/pipelines/sync-posts-history.js');
    await new SyncPostsVersionsPipeline(db, es).execute(true);
    await new SyncPostsHistoryPipeline(db, es).execute();
    await es.indices.refresh();
    run('scripts/post-retention.ts', 'inventory');
    await es.update({ index: 'posts_v3', id: '81006', doc: { title: 'conflict' } });
    await assert.rejects(sync.execute(), /Reconcile existing Originals/);
    const conflict = crypto.randomUUID();
    await es.index({
      index: 'posts_history',
      id: conflict,
      refresh: true,
      document: { id: conflict, post_id: 81006, title: 'unknown', content: 'unknown' },
    });
    const attempt = Bun.spawnSync(['bun', 'scripts/post-retention.ts', 'reconcile', '--apply'], {
      env: { ...process.env },
      stderr: 'pipe',
    });
    assert.notEqual(attempt.exitCode, 0);
    assert.match(attempt.stderr.toString(), /Unresolved search copy/);
    assert.match(attempt.stderr.toString(), /Conflicting original 81006/);
    await es.update({ index: 'posts_v3', id: '81006', doc: { title: 'Red' } });
    assert.equal(
      (await sql('SELECT reconciled_indices FROM post_import_state'))[0].reconciled_indices,
      null,
    );
    await es.delete({ index: 'posts_history', id: conflict, refresh: true });
    run('scripts/post-retention.ts', 'reconcile', '--apply');
    run('scripts/post-retention.ts', 'backfill', '--apply');
    const [{ reconciled_indices }] = await sql('SELECT reconciled_indices FROM post_import_state');
    assert.ok(reconciled_indices);
    await assert.rejects(closeImport(reconciled_indices), /pending/);
    run('scripts/post-retention.ts', 'verify', '--apply');
    // A PostgreSQL verification checkpoint cannot certify later ES mutations.
    const preserved = (await es.get<{ versions: unknown[] }>({ index: 'posts_v3', id: '81006' }))
      ._source!.versions;
    await es.update({ index: 'posts_v3', id: '81006', doc: { versions: [], versions_count: 0 } });
    const missing = Bun.spawnSync(['bun', 'scripts/post-retention.ts', 'close', '--apply'], {
      env: { ...process.env },
      stderr: 'pipe',
    });
    assert.notEqual(missing.exitCode, 0);
    assert.match(missing.stderr.toString(), /Legacy count/);
    await es.update({
      index: 'posts_v3',
      id: '81006',
      doc: { versions: preserved, versions_count: preserved.length },
    });
    run('scripts/post-retention.ts', 'close', '--apply');
    process.env.POST_RETENTION = 'live';
    await assert.rejects(
      sql("INSERT INTO posts_versions(post_id,new_content) VALUES(81006,'late')"),
      /closed/,
    );
    await update(81006, 'D', 6);
    await update(81006, 'E', 7);
    assert.equal(await importBatch(), 0);
    assert.equal((await current(81006)).latest.content, 'E');
    assert.equal((await current(81006)).archives.length, 3);
    // A new edit on a historical post must never enter the checker.
    await checkPosts();
    assert.equal((await sql('SELECT FROM post_mention_inputs WHERE telegram_pending')).length, 0);
    await sql(`INSERT INTO users(telegram_id,user_id,username,alternative_usernames,enable_mentions,enable_merits)
      VALUES (42,42,'AliceListener','{}',true,false),(43,43,'BobListener','{}',true,false)`);
    await update(81012, 'Hello @AliceListener', 6);
    await update(81012, 'Hello @BobListener', 7);
    await checkPosts();
    assert.deepEqual(
      (
        await sql(
          "SELECT job_id FROM telegram_outbox WHERE recipe='sendMentionNotification' ORDER BY job_id",
        )
      ).map((row) => row.job_id),
      ['post-42-81012', 'post-43-81012'],
    );
    assert.equal((await sql('SELECT FROM post_mention_inputs WHERE telegram_pending')).length, 0);
    await update(81001, 'pizza tonight', 5);
    await confirmDeletion(eq(posts.post_id, 81001), at(6), 'modlog');
    assert.deepEqual(await confirmDeletion(eq(posts.post_id, 81001), at(7), 'modlog'), []);
    await update(81001, 'late', 4);
    assert.equal((await current(81001)).latest.content, 'pizza tonight');
    assert.ok((await current(81001)).deleted_at);
    await update(81002, 'pear', 4, 'Blue');
    await update(81003, 'unchanged', 4);
    await update(81004, 'inherited', 4, 'Retitled');
    await update(81005, '', 4);
    await update(81008, quote('Alice', 'oranges') + quote('Bob', 'grapes'), 6);
    const state = await sql(
      'SELECT updated_at,search_revision,checked FROM posts WHERE post_id=81004',
    );
    await update(81004, 'inherited', 5, 'Retitled');
    assert.deepEqual(
      await sql('SELECT updated_at,search_revision,checked FROM posts WHERE post_id=81004'),
      state,
    );
    const app = express();
    app.use(express.json());
    const limits = await import('../../src/apps/api/middlewares/rateLimiter.js');
    app.use(
      limits.publicPerIpRateLimiter,
      limits.heavyPerIpRateLimiter,
      limits.publicGlobalRateLimiter,
    );
    app.use(require('../../src/apps/api/routes').default);
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    const headers = {
      authorization: 'Bearer ' + process.env.POST_ARCHIVE_TOKEN,
      'x-archive-account': 'a'.repeat(64),
      'content-type': 'application/json',
    };
    let html = '';
    let reads = 0;
    api.defaults.adapter = async (config) => {
      reads++;
      return {
        config,
        status: 200,
        statusText: 'OK',
        headers: {},
        data: Buffer.from('<div id="hellomember"></div>' + html),
      };
    };
    try {
      for (let i = 0; i < 12; i++)
        assert.equal((await fetch(base + '/posts/81007/timeline', { headers })).status, 200);
      const id = crypto.randomUUID();
      assert.equal((await fetch(base + '/posts/81007/timeline')).status, 401);
      const history = await fetch(base + '/posts/81007/history');
      assert.equal(history.status, 200);
      const publicHistory = ((await history.json()) as { data: { post_history: object[] } }).data;
      assert.deepEqual(Object.keys(publicHistory).toSorted(), ['next_check', 'post_history']);
      assert.ok(publicHistory.post_history.length);
      assert.ok(!('content_hash' in publicHistory.post_history[0]));
      const endpoint = base + '/posts/81007/captures';
      const submit = { method: 'POST', headers, body: JSON.stringify({ id }) };
      assert.equal((await fetch(endpoint, { ...submit, headers: {} })).status, 401);
      assert.equal(
        (await fetch(endpoint, { ...submit, body: JSON.stringify({ id, html: 'fake' }) })).status,
        400,
      );
      const dir = mkdtempSync(join(tmpdir(), 'retention-'));
      try {
        process.env.CENSOR_FILE_PATH = join(dir, 'rules.json');
        for (const rules of [
          { postIds: [81007], topicIds: [] },
          { postIds: [], topicIds: [81007] },
        ]) {
          writeFileSync(process.env.CENSOR_FILE_PATH, JSON.stringify(rules));
          invalidateCensorJSONCache();
          assert.equal((await fetch(endpoint, submit)).status, 404);
          assert.equal((await fetch(base + '/posts/81007/timeline', { headers })).status, 404);
          assert.equal((await fetch(base + '/posts/81007/history')).status, 404);
          const search = await fetch(
            base + '/posts/authors?scope=any&status=deleted&topic_id=81007',
          );
          assert.equal(search.status, 200);
          assert.equal(
            ((await search.json()) as { data: { total_results: number } }).data.total_results,
            0,
          );
        }
      } finally {
        process.env.CENSOR_FILE_PATH = 'censor.json.example';
        invalidateCensorJSONCache();
        rmSync(dir, { recursive: true });
      }
      assert.equal((await fetch(endpoint, submit)).status, 202);
      assert.equal(await requestArchive(crypto.randomUUID(), 81007, 'b'.repeat(64)), 429);
      html = page(81007, 'B', [
        [81013, 'neighbouring reply'],
        [81014, 'second reply'],
      ]);
      await dispatchCaptures();
      await dispatchCaptures();
      assert.equal(await queue.getWaitingCount(), 1);
      const worker = new Worker(FORUM_SCRAPER_QUEUE_NAME, (job) => capturePost(job.data.id), {
        connection: getRedisConfig(),
      });
      try {
        await Promise.race([
          once(worker, 'completed'),
          once(worker, 'failed').then(([, e]) => {
            throw e;
          }),
          Bun.sleep(8000).then(() => {
            throw new Error('Capture worker timed out');
          }),
        ]);
      } finally {
        await worker.close();
      }
      await capturePost(id);
      assert.equal(reads, 1);
      const result = (await fetch(endpoint, submit).then((r) => r.json())) as {
        archive_id: string;
        status: string;
      };
      assert.equal(result.status, 'existing');
      assert.equal(result.archive_id, before.archives[0].id);
      const neighbour = await current(81013);
      assert.equal(neighbour.original.content, 'neighbouring reply');
      assert.equal(
        neighbour.last_seen_at?.getTime(),
        (await current(81007)).last_seen_at?.getTime(),
      );
      assert.deepEqual(neighbour.latest, neighbour.original);
      assert.equal(neighbour.archives.length, 0);
      assert.equal((await current(81014)).archives.length, 0);
      assert.deepEqual(
        await sql(`SELECT author_uid, checked, archive, search_revision
          FROM posts WHERE post_id=81013`),
        [
          {
            author_uid: 7,
            checked: true,
            archive: false,
            search_revision: 1,
          },
        ],
      );
      assert.equal(
        (await sql('SELECT FROM posts_latest WHERE post_id IN (81013,81014)')).length,
        0,
      );
      assert.equal(
        (await sql('SELECT FROM post_search_pending WHERE post_id IN (81013,81014)')).length,
        2,
      );
      assert.equal(await queue.getDelayedCount(), 0);
      assert.equal((await current(81007)).deleted_at, null);
      assert.equal(
        (
          await fetch(base + '/posts/81007/timeline?request=' + id, {
            headers: { ...headers, 'x-archive-account': 'b'.repeat(64) },
          })
        ).status,
        404,
      );
      await checkPosts();
      const manual = async (postId: number, content: string) => {
        const request = crypto.randomUUID();
        assert.equal(await requestArchive(request, postId, 'c'.repeat(64)), 202);
        html = content;
        await capturePost(request);
        return (await timeline(postId, request, 'c'.repeat(64)))!;
      };
      const original = await manual(81003, page(81003, 'unchanged'));
      assert.equal(original.archives[0].source, 'user');
      assert.equal((await sql('SELECT FROM posts_latest WHERE post_id=81003')).length, 0);
      const captured = await manual(81011, page(81011, 'superseded pizza'));
      assert.equal(captured.latest.content, 'superseded pizza');
      assert.equal(captured.request.status, 'saved');
      const conflictPage = await manual(
        81005,
        page(81005, 'valid target', [
          [81003, 'moved neighbour'],
          [81017, 'unknown'],
        ]),
      );
      assert.equal(conflictPage.request?.status, 'failed');
      assert.equal(await timeline(81017), undefined);
      assert.equal(conflictPage.archives.length, 0);
      const failed = await manual(81012, page(81011, 'incorrect', [[81015, 'wrong topic']]));
      assert.equal(failed.request.status, 'failed');
      assert.equal(failed.archives.length, 0);
      assert.equal(await timeline(81015), undefined);
      assert.equal((await sql('SELECT FROM post_mention_inputs WHERE telegram_pending')).length, 0);
      html = '<div>outage</div>';
      await assert.rejects(scrapePostVersion(81012), /Inconclusive/);
      assert.equal((await current(81012)).deleted_at, null);
      const future = new Date(Date.now() + 10000);
      await observePage([live(81011, 'A')], { at: future, trigger: 'test' });
      await confirmDeletion(eq(posts.post_id, 81011), new Date(+future + 1), 'test');
      assert.equal((await current(81011)).archives.length, 1);
      await scrapePostVersion(81011, 81011, +future, 5);
      if (process.env.BITLIST_REPO) {
        await es.indices.refresh();
        const proc = Bun.spawn(['bun', 'src/lib/server/post-archive.integration.ts'], {
          cwd: process.env.BITLIST_REPO,
          env: { ...process.env, POST_ARCHIVE_URL: base, RETENTION_TEST_INDEX: node },
          stdout: 'inherit',
          stderr: 'inherit',
          timeout: 30000,
        });
        assert.equal(await proc.exited, 0);
      }
      // Two independently admitted requests. The slower response archives
      // its fetched text, even if an intervening update has replaced Latest.
      const first = crypto.randomUUID(),
        second = crypto.randomUUID();
      await pool.query(
        `INSERT INTO post_capture_requests(id,post_id,account) VALUES ($1,81012,'a'),($2,81012,'b')`,
        [first, second],
      );
      const time = Date.now() + 20000;
      await observePage([live(81012, 'newest')], { at: new Date(time + 3), trigger: 'test' });
      await Promise.all(
        [first, second].map((key, i) =>
          observePage([live(81012, 'older')], {
            at: new Date(time + i),
            trigger: 'manual',
            requestId: key,
            target: 81012,
          }),
        ),
      );
      const overlapping = await current(81012);
      assert.equal(overlapping.latest.content, 'newest');
      assert.equal(overlapping.archives.length, 1);
      assert.equal(+overlapping.archives[0].archived_at, time);
      assert.equal(
        (await timeline(81012, first, 'a')).request.archive_id,
        (await timeline(81012, second, 'b')).request.archive_id,
      );
      await assert.rejects(
        observePage(
          [
            live(81012, 'bad'),
            { ...live(81003, 'invalid'), topic_id: 81012 },
            { ...live(81016, 'rollback'), topic_id: 81012 },
          ],
          {
            at: new Date(time + 4),
            trigger: 'test',
          },
        ),
        /Unexpected topic/,
      );
      assert.equal((await current(81012)).latest.content, 'newest');
      assert.equal(await timeline(81016), undefined);
    } finally {
      server.close();
    }
    await es.update({
      index: 'posts_v3',
      id: '81001',
      doc: { merits_sum: 8, is_topic_starter: true },
    });
    const bulk = es.bulk.bind(es);
    let replay: Parameters<typeof es.bulk>[0];
    es.bulk = (async (params) => {
      replay = params;
      return bulk(params);
    }) as typeof es.bulk;
    await sync.syncPending();
    es.bulk = bulk;
    assert.equal((await sql('SELECT * FROM post_search_pending')).length, 0);
    const indexed = (
      await es.get<{ content: string; latest?: unknown }>({ index: 'posts_v3', id: '81013' })
    )._source;
    assert.equal(indexed.content, 'neighbouring reply');
    assert.equal(indexed.latest, undefined);
    const read = async () =>
      (
        await es.get<{
          merits_sum: number;
          is_topic_starter: boolean;
          latest: { content: string };
        }>({ index: 'posts_v3', id: '81001' })
      )._source;
    assert.equal((await read()).merits_sum, 8);
    assert.equal((await read()).is_topic_starter, true);
    const verifySearch = async (legacyReader = false) => {
      await es.indices.refresh();
      const { findPostsES } = await import('../../src/platform/elastic/posts-search.js');
      const matches = await findPostsES({ topic_id: 81001, content: 'pizza', status: 'deleted' });
      assert.equal(matches.hits.hits[0]?._source?.deleted_at, at(7).toISOString());
      assert.deepEqual(matches.hits.hits[0]?.matched_queries, ['latest']);
      assert.equal((await findPostsES({ content: 'pear -apple' })).hits.hits.length, 0);
      assert.equal(
        (await findPostsES({ content: 'pear -apple', scope: 'latest' })).hits.hits.length,
        1,
      );
      if (process.env.BITLIST_REPO)
        execFileSync('bun', ['src/lib/server/post-search.integration.ts'], {
          cwd: process.env.BITLIST_REPO,
          env: {
            ...process.env,
            RETENTION_TEST_INDEX: node,
            TEST_LEGACY_READER: String(legacyReader),
          },
          stdio: 'inherit',
          timeout: 30000,
        });
    };
    await verifySearch(true);

    // Restore both stores inside the disposable containers under separate names.
    const pg = (...args: string[]) => docker('exec', postgres, ...args);
    pg('pg_dump', '-U', 'postgres', '-Fc', '-f', '/tmp/retention.dump', 'postgres');
    pg('createdb', '-U', 'postgres', 'restored');
    pg('pg_restore', '-U', 'postgres', '--exit-on-error', '-d', 'restored', '/tmp/retention.dump');
    const retained = `SELECT json_agg(a ORDER BY id)::text FROM post_archives a`;
    assert.equal(
      pg('psql', '-U', 'postgres', '-At', '-d', 'restored', '-c', retained),
      pg('psql', '-U', 'postgres', '-At', '-d', 'postgres', '-c', retained),
    );
    const snapshot = { repository: 'rehearsal', snapshot: 'before-rebuild' };
    await es.snapshot.createRepository({
      name: snapshot.repository,
      repository: { type: 'fs', settings: { location: '/tmp/retention-snapshots' } },
    });
    await es.snapshot.create({
      ...snapshot,
      indices: ['posts_v3', 'posts_history'],
      include_global_state: false,
      wait_for_completion: true,
    });
    await es.snapshot.restore({
      ...snapshot,
      rename_pattern: '(.+)',
      rename_replacement: 'restored_$1',
      include_aliases: false,
      include_global_state: false,
      wait_for_completion: true,
    });
    for (const index of ['posts_v3', 'posts_history']) {
      assert.equal(
        (await es.count({ index: 'restored_' + index })).count,
        (await es.count({ index })).count,
      );
    }
    assert.deepEqual(
      (await es.get({ index: 'restored_posts_v3', id: '81001' }))._source,
      await read(),
    );

    await sql(`INSERT INTO topics(post_id,topic_id,notification_pending) VALUES(81001,81001,false);
      INSERT INTO merits(amount,sender,sender_uid,receiver,receiver_uid,date,post_id,topic_id,checked)
      VALUES(3,'Donor',81,'Author',7,now(),81001,81001,true)`);
    await es.indices.delete({ index: 'posts_v3' });
    await sync.execute(true);
    await verifySearch();
    assert.equal((await read()).merits_sum, 3);
    assert.equal((await read()).is_topic_starter, true);
    await es.delete({ index: 'posts_v3', id: '81001' });
    await update(81001, 'dinner tonight', 10);
    await es.indices.putSettings({ index: 'posts_v3', settings: { 'index.blocks.write': true } });
    await sync.syncPending();
    assert.equal((await sql('SELECT FROM post_search_pending WHERE post_id=81001')).length, 1);
    await es.indices.putSettings({ index: 'posts_v3', settings: { 'index.blocks.write': false } });
    await sql('UPDATE post_search_pending SET retry_at=now()');
    await sync.syncPending();
    assert.equal((await read()).merits_sum, 3);
    assert.equal((await read()).is_topic_starter, true);
    // Replay an old, successful bulk after reversion.
    await es.update({ index: 'posts_v3', id: '81001', doc: { merits_sum: 10 } });
    await bulk(replay);
    assert.equal((await read()).merits_sum, 10);
    assert.equal((await read()).latest, undefined);
    assert.equal((await current(81001)).deleted_at, null);
    // Each new neighbour has one immutable original, even on overlapping reads.
    const opener = live(82001, 'first');
    const reply = { ...live(82002, 'reply'), topic_id: opener.topic_id };
    const fresh = await observePage([opener], {
      at: at(8),
      trigger: 'recent',
      target: 82001,
      opening: { post_id: 82001, topic_id: 82001 },
    });
    assert.equal(fresh?.discovered.length, 1);
    await observePage([reply], { at: at(8), trigger: 'recent', target: 82002 });
    const next = { ...reply, post_id: 82003, content: 'neighbour', edited: at(3) };
    const full = [{ ...opener, content: 'changed' }, reply, next];
    const readsOfPage = await Promise.all(
      [full, full.toReversed()].map((rows) =>
        observePage(rows, { at: at(9), trigger: 'merit', target: 82002 }),
      ),
    );
    assert.equal(
      readsOfPage.reduce((n, r) => n + r!.neighbours, 0),
      1,
    );
    assert.equal(readsOfPage.flatMap((r) => r!.discovered).length, 1);
    assert.equal((await current(82003)).original.content, 'neighbour');
    assert.equal((await current(82003)).last_edit_date?.getTime(), +at(3));
    assert.equal((await current(82003)).archives.length, 0);
    assert.equal((await sql('SELECT FROM post_mention_inputs WHERE post_id=82003')).length, 0);
    await observePage([reply, { ...next, content: 'edited' }], {
      at: new Date(+at(9) + 1),
      trigger: 'deadline-5',
      target: 82002,
    });
    assert.equal((await current(82003)).original.content, 'neighbour');
    assert.equal((await current(82003)).latest.content, 'edited');
    assert.equal((await current(82003)).archives.length, 0);
    assert.equal((await current(82001)).archives.length, 0);
    assert.equal((await current(82001)).original.content, 'first');
    assert.equal((await current(82001)).latest.content, 'changed');
    assert.equal((await confirmDeletion(eq(posts.topic_id, 82001), at(10), 'modlog')).length, 3);
    assert.equal((await current(82001)).latest.content, 'changed');
    assert.equal((await current(82002)).last_seen_at?.getTime(), +at(9) + 1);

    // A fresh automatic neighbour qualifies before the feed, exactly once.
    const now = new Date().toUTCString();
    html = page(83001, 'opening', [[83002, 'just posted @AliceListener', now]]);
    await scrapeTopicOp(83001);
    assert.equal((await current(83002)).original.content, 'just posted @AliceListener');
    const alertCount = async () =>
      (await sql("SELECT FROM telegram_outbox WHERE job_id = 'post-42-83002'")).length;
    await checkPosts();
    assert.equal(await alertCount(), 1);
    const newer = new Date(Date.now() + 60_000);
    await observePage([{ ...live(83002, 'just posted @AliceListener'), topic_id: 83001 }], {
      trigger: 'deadline-5',
      at: newer,
    });
    assert.equal(await queue.getDelayedCount(), 0);
    html = `<div class="tborder"><table></table><table><tr><td></td><td><span>${now}</span></td></tr></table></div>
      <div id="bodyarea"><table><tr><td class="middletext"><div></div><div><b><a href="?topic=83001.msg83002#msg83002">Red</a></b></div><div>${now}</div></td></tr>
      <tr><td class="catbg"><span class="middletext"><a>Starter</a><a href="?action=profile;u=7">Author</a></span></td></tr>
      <tr><td><div class="post">just posted @AliceListener</div></td></tr></table><table><tr><td>footer</td></tr></table></div>`;
    await scrapeRecentPosts();
    for (const minutes of [5, 30, 10080])
      assert.ok(await queue.getJob('rescrape-83002-' + minutes + 'm'));
    await checkPosts();
    await scrapeRecentPosts();
    await checkPosts();
    assert.equal(await alertCount(), 1);
    assert.equal((await current(83002)).last_seen_at?.getTime(), +newer);
    html = page(84001, 'opening', [
      [84002, 'merited'],
      [84003, 'unknown'],
    ]);
    await discoverPost(84002, 84001);
    assert.equal((await current(84003)).original.content, 'unknown');
    html = page(84001, 'opening', [
      [84002, 'merited'],
      [84003, 'unknown'],
      [84004, 'later'],
    ]);
    await scrapePostVersion(84002, 84001, undefined, 30);
    assert.equal((await current(84004)).original.content, 'later');
    html = page(84001, 'opening', [[84005, 'alongside a missing reply']]);
    assert.equal((await discoverPost(84999)).post, null);
    assert.equal(await timeline(84005), undefined);
    assert.equal((await discoverPost(84999, 84001)).post, null);
    assert.equal((await current(84005)).original.content, 'alongside a missing reply');
    html = page(85001, 'preview', [[85002, 'other reply']]);
    const preview = await scrapePost(85001);
    assert.equal(await timeline(85002), undefined);
    assert.equal((await saveImportedPage(preview)).length, 2);
    assert.equal((await current(85002)).original.content, 'other reply');
    assert.equal((await saveImportedPage(preview)).length, 0);
    html = page(86001, 'valid', [[86002, 'broken', 'not a date']]);
    await assert.rejects(discoverPost(86001, 86001), /Malformed post/);
    assert.equal(await timeline(86001), undefined);
    assert.equal(await timeline(86002), undefined);
    assert.equal(await queue.getDelayedCount(), 3);
    const recent = { ...live(87001, 'fresh @AliceListener'), date: new Date(Date.now() - 120_000) };
    const delayed = { ...recent, post_id: 87002 };
    const old = { ...live(87003, 'old @BobListener'), topic_id: 87001 };
    const observed = new Date();
    await observePage([recent, { ...delayed, content: 'newer body' }, old], {
      trigger: 'import',
      at: observed,
    });
    await checkPosts();
    const jobsFor = async (id: number) =>
      (await sql(`SELECT job_id FROM telegram_outbox WHERE job_id LIKE 'post-%-${id}'`)).length;
    assert.equal(await jobsFor(87001), 0);
    await observePage([recent, { ...old, content: old.content + ' typo' }], {
      trigger: 'deadline-10080',
      target: 87003,
      at: new Date(+observed + 1),
    });
    await observePage([delayed], { trigger: 'recent', target: 87002, at: new Date(+observed - 1) });
    await checkPosts();
    assert.equal(await jobsFor(87001), 1);
    assert.equal(await jobsFor(87002), 1);
    assert.equal(await jobsFor(87003), 0);
    assert.equal((await current(87002)).latest.content, 'newer body');
    const { checkModLogs } = await import('../../src/domain/modlog/checker.js');
    // Expired actions must update status without creating an outbox notification.
    await sql(`UPDATE users SET enable_modlogs=true,user_id=7 WHERE telegram_id=42;
      INSERT INTO modlog(type,user_id,topic_id,created_at,alert_since)
        VALUES ('remove_topic',7,82001,now()-interval '3 days',now()-interval '3 days'),
               ('remove_topic',7,83001,now()-interval '5 minutes',now()-interval '6 minutes')`);
    await sql(`INSERT INTO modlog(type,user_id,post_id,created_at)VALUES
      ('delete_reply',7,87004,now()),('delete_reply',7,83002,now()-interval '2 days')`);
    await checkModLogs();
    assert.equal(
      (await sql("SELECT FROM telegram_outbox WHERE recipe='sendRemovedTopicNotification'")).length,
      0,
    );
    const deleted = { ...recent, post_id: 87004 };
    await observePage([deleted], { trigger: 'merit', at: new Date(+observed - 100) });
    assert.ok((await current(87004)).deleted_at);
    await observePage([deleted], { trigger: 'merit', at: new Date(Date.now() + 1_000) });
    assert.equal((await current(87004)).deleted_at, null);
    assert.equal(await queue.getDelayedCount(), 3);
    html = page(88001, 'verified', [[88002, 'neighbour']]);
    const absent = await scrapePost(88999, 88001);
    await saveImportedPage(absent, { knownTopic: 88001, originals: new Map([[88001, 'before']]) });
    assert.equal((await current(88001)).original.content, 'before');
    assert.equal((await current(88001)).latest.content, 'verified');
    assert.equal((await current(88002)).original.content, 'neighbour');
    const opening = { post_id: 89001, topic_id: 89001 };
    const importedOpener = { ...recent, ...opening };
    const pendingTopic = async () =>
      (await sql('SELECT notification_pending FROM topics WHERE topic_id=89001'))[0]
        .notification_pending;
    await observePage([importedOpener], { at: observed, trigger: 'import', opening });
    await checkPosts();
    assert.equal(await pendingTopic(), null);
    assert.equal(await jobsFor(89001), 0);
    await observePage([importedOpener], { at: observed, trigger: 'recent', opening });
    assert.equal(await pendingTopic(), true);
    await checkPosts();
    assert.equal(await pendingTopic(), false);
    await observePage([importedOpener], { at: observed, trigger: 'recent', opening });
    assert.equal(await pendingTopic(), false);
    console.log('Retention rehearsal passed');
  } finally {
    await Promise.allSettled([queue.close(), closeCache(), pool.end(), es.close()]);
  }
}
withTestServices(rehearse).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
