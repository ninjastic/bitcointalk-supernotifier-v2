// Imported by the integration runner only after configuring disposable PostgreSQL and Redis.
import {
  createTrackedPhrase,
  findTrackedPhrasesByTelegramId,
  getTrackedPhrases,
} from '##/domain/tracking/tracked-phrases';
import { saveTrackedUser } from '##/domain/tracking/tracked-users';
import { batchSaveTrackedBoards, saveTrackedBoard } from '##/domain/tracking/tracked-boards';
import assert from 'node:assert/strict';
import { telegramTopicRegressions } from './telegram-topic-regressions';
import { addIgnoredTopic, removeIgnoredTopic } from '##/domain/tracking/ignored-topics';
import { QueueEvents, Worker } from 'bullmq';
import { listAdminNotifications } from '##/domain/admin/notifications';
import { db, pool } from '##/platform/db/client';
import { getRedisConfig } from '##/platform/cache/cache';
import { api } from '##/platform/forum/http';
import {
  getForumScraperQueue,
  getForumScraperQueueEvents,
  FORUM_SCRAPER_QUEUE_NAME,
} from '##/platform/queues/forum-scraper';
import {
  getTelegramQueue,
  telegramBackoff,
  TELEGRAM_QUEUE_NAME,
} from '##/platform/queues/telegram';
import { checkPosts } from '##/domain/posts/checkers/checker';
import {
  createNotification,
  notificationDedupeKey,
  NotificationType,
} from '##/domain/notifications/notifications';
import { findOnePostByPostId } from '##/domain/posts/posts';
import { savePostVersion } from '##/domain/posts/versions';
import { createAdvancedMatch } from '##/domain/tracking/advanced-matches';
import { scrapePostVersion } from '##/domain/posts/scraper/post-scraper';
import {
  addTrackedTopic,
  createTrackedTopicUser,
  findTrackedTopicUsers,
  restoreTrackedTopic,
  removeTrackedTopic,
} from '##/domain/tracking/tracked-topics';
import { addIgnoredUser, removeIgnoredUser } from '##/domain/users/ignored-users';
import { checkMerits } from '##/domain/merits/checker';
import { scrapeRecentMerits } from '##/domain/merits/scraper';
import { checkModLogs } from '##/domain/modlog/checker';
import { scrapeModLog } from '##/domain/modlog/scraper';
import { dispatchNotifications } from '##/domain/notifications/outbox';
import { setupConversation } from '##/apps/telegram/conversations/setupConversation';
import { findUserByTelegramId } from '##/domain/users/users';
import { runTelegramJob } from '##/apps/telegram/send';
import { sendApiNotification } from '##/apps/telegram/notifications/send-api-notification';
import { sendTrackedTopicNotification } from '##/apps/telegram/notifications/send-tracked-topic-notification';
import Checker, { retryStillFresh } from '##/apps/simplex/checker';
import { handleChatMessage, handlers } from '##/apps/simplex/handlers';
import Db from '##/apps/simplex/db';

async function setupPreferences() {
  await pool.query(`
    INSERT INTO posts(post_id, topic_id, title, author, author_uid, content, date)
    VALUES (43, 13, 'Reply', 'Author', 10, 'Text', now()),
           (44, 13, 'Reply', 'Shared', 21, 'Text', now()),
           (45, 13, 'Reply', 'shared', 22, 'Text', now()),
           (46, 13, 'Reply', 'Guest', -1, 'Text', now())
  `);
  for (const { choice, inputs, username, uid } of [
    { choice: 'direct', inputs: ['  aUthor  '], username: 'aUthor', uid: 10 },
    { choice: 'all', inputs: ['Shared', '22'], username: 'Shared', uid: 22 },
    {
      choice: 'direct',
      inputs: ['Guest', '/start', 'Listener', '0', '22x', '222'],
      username: 'Listener',
      uid: 222,
    },
  ]) {
    const callbacks = [
      'setup-confirm:yes',
      'setup-mentions:yes',
      'setup-mention-type:' + choice,
      'setup-merits:no',
    ];
    const replies: string[] = [];
    const ctx = {
      session: { onlyDirectMentions: false, username: '', userId: 0 },
      chat: { id: 701 },
      from: { id: 701 },
      reply: async (text: string) => {
        replies.push(text);
        return { message_id: 42, chat: { id: 701 } };
      },
      api: { deleteMessage: async () => {}, editMessageText: async () => {} },
    };
    const convo = {
      form: { text: async () => inputs.shift() },
      external: async (fn: (ctx: unknown) => unknown) => fn(ctx),
      waitForCallbackQuery: async (pattern: RegExp) => {
        const data = callbacks.shift();
        assert.match(data, pattern);
        return { callbackQuery: { data }, answerCallbackQuery: async () => {} };
      },
    };
    await setupConversation(convo as never, ctx as never);
    assert.equal(inputs.length, 0);
    assert.equal(callbacks.length, 0);
    assert.ok(replies.some((text) => text.includes(`action=profile;u=${uid}"`)));
    assert.equal(ctx.session.username, username);
    assert.equal(ctx.session.userId, uid);
    assert.equal(ctx.session.onlyDirectMentions, choice === 'direct');
    const saved = await findUserByTelegramId('701');
    assert.equal(saved.username, username);
    assert.equal(saved.user_id, uid);
    assert.equal(saved.enable_topics, false);
    assert.equal(saved.enable_only_direct_mentions, choice === 'direct');
  }
  await pool.query('DELETE FROM posts WHERE post_id BETWEEN 43 AND 46');
}

async function concurrentTracking() {
  const telegram_id = '42';
  const expected = ['already_tracked', 'created'];
  await findTrackedPhrasesByTelegramId(telegram_id);
  await getTrackedPhrases();
  const phrases = await Promise.all(
    [' Bitcoin ', 'BITCOIN'].map((phrase) => createTrackedPhrase({ telegram_id, phrase })),
  );
  assert.deepEqual(phrases.map((r) => r.status).toSorted(), expected);
  const saved = await findTrackedPhrasesByTelegramId(telegram_id);
  assert.equal(saved.length, 1);
  assert.ok(['Bitcoin', 'BITCOIN'].includes(saved[0].phrase));
  assert.ok((await getTrackedPhrases()).some((row) => row.id === saved[0].id));
  assert.equal(
    (await createTrackedPhrase({ telegram_id: '701', phrase: 'bitcoin' })).status,
    'created',
  );
  const users = await Promise.all(
    ['Sam', 'sam'].map((username) => saveTrackedUser({ telegram_id, username, only_topics: true })),
  );
  assert.deepEqual(users.map((r) => r.status).toSorted(), expected);
  const parent = { telegram_id, board_id: 1 };
  const boards = await Promise.all([saveTrackedBoard(parent), saveTrackedBoard(parent)]);
  assert.deepEqual(boards.map((r) => r.status).toSorted(), expected);
  await pool.query("INSERT INTO boards (board_id, name) VALUES (12345, 'Child')");
  const batch = await batchSaveTrackedBoards([parent, { telegram_id, board_id: 12345 }]);
  assert.equal(batch.status, 'created');
  assert.deepEqual(
    batch.item.map((row) => row.board_id),
    [12345],
  );
  await addTrackedTopic(13, telegram_id);
  const topicAuthors = await Promise.all(
    [' Alice ', 'alice'].map((username) =>
      createTrackedTopicUser({ telegram_id, topic_id: 13, username }),
    ),
  );
  assert.deepEqual(topicAuthors.map((r) => r.status).toSorted(), expected);
  const savedTopicAuthors = await findTrackedTopicUsers({ telegram_id, tracked_topic_id: 13 });
  assert.equal(savedTopicAuthors.length, 1);
  assert.ok(['Alice', 'alice'].includes(savedTopicAuthors[0].username));
  const removed = await removeTrackedTopic(13, telegram_id);
  assert.deepEqual(removed.authors, [savedTopicAuthors[0].username]);
  assert.equal((await findTrackedTopicUsers({ telegram_id })).length, 0);
  await restoreTrackedTopic(telegram_id, 13, removed.post_id, removed.authors);
  assert.equal(
    (await findTrackedTopicUsers({ telegram_id }))[0].username,
    savedTopicAuthors[0].username,
  );
}

async function subscriptions() {
  const ids = ['801', '802', '803', '804', '805', '806'];
  const worker = new Worker(
    FORUM_SCRAPER_QUEUE_NAME,
    async () => ({ post: { post_id: 42, topic_id: 13 } }),
    { connection: getRedisConfig() },
  );
  try {
    await worker.waitUntilReady();
    await pool.query(
      `INSERT INTO users(telegram_id, alternative_usernames, enable_mentions, enable_merits)
       SELECT unnest($1::bigint[]), '{}', false, false`,
      [ids],
    );

    const results = await Promise.all([...ids, ids[0]].map((id) => addTrackedTopic(13, id)));
    assert.equal(results.filter((r) => r.status === 'created').length, ids.length);
    assert.equal(results.filter((r) => r.status === 'already_tracked').length, 1);
    assert.equal((await addTrackedTopic(13, ids[0])).status, 'already_tracked');
    assert.deepEqual(
      (await pool.query('SELECT telegram_id FROM tracked_topics WHERE topic_id=13')).rows
        .map((row) => row.telegram_id)
        .toSorted(),
      ids,
    );
    await Promise.all(ids.slice(3).map((id) => removeTrackedTopic(13, id)));
    assert.deepEqual(
      (await pool.query('SELECT telegram_id FROM tracked_topics WHERE topic_id=13')).rows
        .map((row) => row.telegram_id)
        .toSorted(),
      ids.slice(0, 3),
    );
    await Promise.all(ids.map((id) => addIgnoredTopic(13, id)));
    await Promise.all(ids.slice(0, 3).map((id) => removeIgnoredTopic(13, id)));
    assert.deepEqual(
      (await pool.query('SELECT telegram_id FROM ignored_topics WHERE topic_id=13')).rows
        .map((row) => row.telegram_id)
        .toSorted(),
      ids.slice(3),
    );
    await Promise.all(ids.map((id) => addIgnoredUser('Muted', id)));
    await Promise.all(ids.slice(0, 3).map((id) => removeIgnoredUser('Muted', id)));
    assert.deepEqual(
      (await pool.query("SELECT telegram_id FROM ignored_users WHERE username='Muted'")).rows
        .map((row) => row.telegram_id)
        .toSorted(),
      ids.slice(3),
    );
    const created = await Promise.all(
      [...ids, ids[0]].map((id) =>
        createNotification({
          dedupe_key: notificationDedupeKey.post(id, 42),
          type: NotificationType.POST_MENTION,
          telegram_id: id,
          metadata: { post_id: 42, history: false },
        }),
      ),
    );
    assert.equal(new Set(created.map((row) => row.id)).size, ids.length);
    await pool.query('DELETE FROM notifications');
  } finally {
    await worker.close();
  }
}

async function scraping() {
  const original = api.defaults.adapter;
  const header =
    '<div id="hellomember"></div><div class="tborder"><table></table><table><tr><td></td><td><span>December 19, 2026, 05:25:33 PM</span></td></tr></table></div>';
  let html = '';
  api.defaults.adapter = async (config) => ({
    config,
    status: 200,
    statusText: 'OK',
    headers: {},
    data: Buffer.from(header + html),
  });
  try {
    const logs =
      '<div id="helpmain"><ul><li>Nuke user: <a href="?action=profile;u=8000">test</a></li></ul></div>';
    html = logs;
    assert.equal(await scrapeModLog(), 1);
    html = '';
    assert.equal(await scrapeModLog(), 0);
    html = logs;
    assert.equal(await scrapeModLog(), 0);
    assert.equal((await db.query.modlog.findFirst()).user_id, 8000);

    html =
      '<ul><li>December 19, 2026, 05:25:33 PM: 2 from <a href="?u=2000">Bob</a> for <a href="?topic=13#msg42">Topic</a></li><li>bad row</li></ul>';
    assert.equal((await scrapeRecentMerits()).length, 1);
    assert.equal((await scrapeRecentMerits()).length, 0);

    html = '<div>Temporary error</div>';
    await assert.rejects(scrapePostVersion(42), /Inconclusive/);
    assert.equal((await db.query.postsVersions.findMany()).length, 0);
    html = `<form id="quickModForm"><table class="bordercolor"><tr><td><table><tr><td><table><tr>
      <td class="td_headerandpost"><table><tr><td><div id="subject_42"><a href="?topic=13.msg42#msg42">Topic</a></div>
      <div>December 19, 2026, 05:25:33 PM</div></td></tr></table><div class="post">Hello @Listener</div></td>
      </tr></table></td></tr></table></td></tr></table></form>`;
    assert.equal((await scrapePostVersion(42))[0]?.new_content, 'Hello @Listener');
  } finally {
    api.defaults.adapter = original;
  }
}

async function checkRecipients() {
  await pool.query(`
    UPDATE advanced_matches SET only_topics=true;
    UPDATE merits SET checked=true;
    UPDATE posts SET checked=true;
    UPDATE topics SET notification_pending=false;
    INSERT INTO users(telegram_id,user_id,username,alternative_usernames,enable_mentions,enable_auto_track_topics,enable_merits,enable_modlogs)
    SELECT n,902,'Writer','{}',n%2=0,n<903,n<903,n<903 FROM generate_series(901,904) n;

    INSERT INTO tracked_boards(board_id,telegram_id) VALUES (1,804),(1,805);
    INSERT INTO posts(post_id,topic_id,title,author,author_uid,content,date,board_id)
      VALUES (2001,13,'Reply','Writer',902,'Listener',now(),1),
      (2002,21,'Opening','Writer',902,'Listener',now(),1),
      (2003,22,'Delete me','Another',8000,'Text',now(),1);
    INSERT INTO merits(amount,sender,sender_uid,receiver,receiver_uid,date,post_id,topic_id)
      VALUES (1,'Donor',888,'Writer',902,now(),2002,21);
    INSERT INTO modlog(type,user_id,alert_since) VALUES ('nuke_user',0,NULL), ('sig_ban',902,now()), ('sig_ban_removed',902,now());
  `);
  await pool.query('UPDATE users SET min_tracked_board_posts=3 WHERE telegram_id=805');
  await checkPosts();
  assert.equal((await findOnePostByPostId(2002)).checked, true);
  await pool.query(
    "INSERT INTO users(telegram_id, alternative_usernames, enable_mentions, enable_merits) VALUES (999, '{}', false, false)",
  );
  await createNotification({
    dedupe_key: notificationDedupeKey.post('999', 2002),
    type: NotificationType.TRACKED_TOPIC,
    telegram_id: '999',
    metadata: { post_id: 2002 },
  });
  await pool.query('INSERT INTO topics(topic_id,post_id) VALUES (21,2002)');
  await checkPosts();
  await checkMerits();
  await checkModLogs();
  const versions = await db.query.postsVersions.findMany();
  assert.deepEqual(
    versions.filter((v) => v.deleted).map((v) => v.post_id),
    [2003],
  );
  const pending = await db.query.telegramOutbox.findMany();
  const jobs = pending.map((item) => String(item.job_id)).toSorted();
  assert.deepEqual(
    jobs.filter((id) => id.startsWith('post-')),
    [
      'post-42-2002',
      'post-701-42',
      'post-801-2001',
      'post-802-2001',
      'post-803-2001',
      'post-804-2002',
      'post-901-2002',
      'post-902-2002',
    ],
  );
  assert.equal(
    pending.find((job) => job.job_id === 'post-42-2002')?.recipe,
    'sendAdvancedMatchNotification',
  );
  assert.equal(jobs.filter((id) => id.startsWith('merit-')).length, 2);
  assert.equal(jobs.filter((id) => id.startsWith('modlog-')).length, 4);
  const queue = getTelegramQueue();
  const add = queue.addBulk.bind(queue);
  queue.addBulk = async (entries) => {
    await add(entries.slice(0, 2));
    throw new Error('Partial queue outage');
  };
  try {
    await assert.rejects(dispatchNotifications(), /Partial queue outage/);
  } finally {
    queue.addBulk = add;
  }
  assert.equal((await db.query.telegramOutbox.findMany()).length, jobs.length);
  await dispatchNotifications();
  await checkPosts();
  await dispatchNotifications();
  assert.deepEqual((await queue.getWaiting()).map((job) => job.id).toSorted(), jobs);
  assert.equal((await db.query.telegramOutbox.findMany()).length, 0);
  await queue.drain();
  // Include the current post at an inclusive threshold above the old 100-row cap.
  await pool.query(`
    INSERT INTO posts(post_id,topic_id,title,author,author_uid,content,date,board_id,checked)
    SELECT n,33,'Title '||n,'Regular',707,'Text',now(),1,true FROM generate_series(3000,3100) n;
    INSERT INTO topics(topic_id,post_id) VALUES (33,3000);
  `);
  await pool.query('UPDATE users SET min_tracked_board_posts=101 WHERE telegram_id=804');
  await pool.query('UPDATE users SET min_tracked_board_posts=102 WHERE telegram_id=805');
  await checkPosts();
  const boardJobs = (await db.query.telegramOutbox.findMany()).filter(
    (row) => row.recipe === 'sendTrackedBoardNotification',
  );
  assert.deepEqual(
    boardJobs.map((j) => j.job_id),
    ['post-804-3000'],
  );
  await dispatchNotifications();
  await queue.drain();

  // Verify posts_versions are checked once without bumping updated_at.
  const versionStamp = '2026-01-01T12:00:00.000Z';
  const versionRow = await savePostVersion({
    post_id: 2001,
    new_content: 'Edited mention for @Listener',
    updated_at: new Date(versionStamp),
  });
  const [beforeVersion] = await pool
    .query<{ updated_at: string }>(
      'SELECT updated_at::text AS updated_at FROM posts_versions WHERE id = $1',
      [versionRow.id],
    )
    .then((res) => res.rows);
  await checkPosts();
  const [checkedVersion] = await pool
    .query<{ checked: boolean; updated_at: string }>(
      'SELECT checked, updated_at::text AS updated_at FROM posts_versions WHERE id = $1',
      [versionRow.id],
    )
    .then((res) => res.rows);
  assert.equal(checkedVersion.checked, true);
  assert.equal(checkedVersion.updated_at, beforeVersion.updated_at);
  const versionJobs = (await db.query.telegramOutbox.findMany()).map((row) => row.job_id);
  assert.ok(versionJobs.includes('post-701-2001'));
  await dispatchNotifications();
  await queue.drain();
  await checkPosts();
  assert.equal((await db.query.telegramOutbox.findMany()).length, 0);

  // Verify unblocking a user immediately enables phrase and advanced match rules.
  await pool.query(`
    INSERT INTO users(telegram_id, username, alternative_usernames, enable_mentions, enable_merits, blocked)
    VALUES (950, 'BlockedReader', '{}', false, false, true);
  `);
  await createTrackedPhrase({ telegram_id: '950', phrase: 'unblocktoken' });
  await createAdvancedMatch({
    telegram_id: '950',
    name: 'Unblock Rule',
    content_regex: 'unblockadv',
  });
  // Check rules while user 950 is blocked.
  await pool.query(`
    INSERT INTO posts(post_id,topic_id,title,author,author_uid,content,date,board_id)
    VALUES (3200,34,'Blocked','Other',708,'unblocktoken',now(),1),
           (3201,35,'Blocked2','Other',708,'unblockadv',now(),1);
  `);
  await checkPosts();
  assert.equal(
    (await db.query.telegramOutbox.findMany()).filter((row) =>
      String(row.job_id).startsWith('post-950-'),
    ).length,
    0,
  );
  await pool.query('UPDATE users SET blocked = false WHERE telegram_id = 950');
  await pool.query(`
    INSERT INTO posts(post_id,topic_id,title,author,author_uid,content,date,board_id)
    VALUES (3202,36,'Unblocked','Other',708,'unblocktoken',now(),1),
           (3203,37,'Unblocked2','Other',708,'unblockadv',now(),1);
  `);
  await checkPosts();
  const unblockedJobs = (await db.query.telegramOutbox.findMany())
    .map((row) => String(row.job_id))
    .filter((id) => id.startsWith('post-950-'))
    .toSorted();
  assert.deepEqual(unblockedJobs, ['post-950-3202', 'post-950-3203']);
  await dispatchNotifications();
  await queue.drain();
  await pool.query('DELETE FROM notifications');
}

async function delivery() {
  const queue = getTelegramQueue();
  const events = new QueueEvents(TELEGRAM_QUEUE_NAME, { connection: getRedisConfig() });
  await events.waitUntilReady();
  const attempts = new Map<string, number>();
  const bot = {
    instance: {
      api: {
        sendMessage: async (id: string) => {
          const count = (attempts.get(id) ?? 0) + 1;
          attempts.set(id, count);
          if (id === '804')
            throw Object.assign(new Error('Forbidden: bot was blocked by the user'), {
              error_code: 403,
            });
          if (id === '805') throw new Error('Request timed out');
          if (id === '801' && count === 1)
            throw Object.assign(new Error('Rate limit'), {
              error_code: 429,
              parameters: { retry_after: 1 },
            });
          if (id === '802' && count === 1)
            throw Object.assign(new Error('Unavailable'), { error_code: 503 });
          return { message_id: 80 };
        },
      },
    },
  } as never;
  const post = await findOnePostByPostId(2001);
  let tries = 0;
  const worker = new Worker(
    TELEGRAM_QUEUE_NAME,
    async (job) => {
      if (job.data.telegram_id === '803') {
        // Force the bookkeeping write to fail after the first accepted send.
        tries++;
        const originalInsert = db.insert.bind(db);
        if (tries === 1) {
          db.insert = (() => {
            throw new Error('Temporary bookkeeping failure');
          }) as typeof db.insert;
        }
        try {
          await sendTrackedTopicNotification({
            job,
            bot,
            telegramId: '803',
            post,
          });
        } finally {
          db.insert = originalInsert;
        }
        if (tries === 2) throw new Error('Lost acknowledgement after database commit');
        return;
      }
      return runTelegramJob(job, () =>
        job.data.telegram_id === '804'
          ? sendTrackedTopicNotification({ job, bot, telegramId: '804', post })
          : sendApiNotification({ job, bot, telegramId: job.data.telegram_id, message: 'test' }),
      );
    },
    { connection: getRedisConfig(), settings: { backoffStrategy: telegramBackoff } },
  );
  try {
    assert.equal(
      telegramBackoff(
        1,
        'telegram',
        Object.assign(new Error(), { parameters: { retry_after: 12 } }),
      ),
      12000,
    );
    for (const id of ['801', '802', '803', '804', '804', '805']) {
      const job = await queue.add('sendApiNotification', { telegram_id: id, message: 'test' });
      if (id === '804') {
        assert.deepEqual(await job.waitUntilFinished(events, 10000), {
          status: 'skipped',
          reason: 'user_blocked',
        });
        assert.equal(await job.getState(), 'completed');
      } else if (id === '805') {
        await assert.rejects(job.waitUntilFinished(events, 10000), /Unconfirmed/);
        assert.equal(await job.getState(), 'failed');
      } else await job.waitUntilFinished(events, 10000);
    }
    assert.deepEqual([...attempts.values()], [2, 2, 1, 1, 1]);
    assert.equal(tries, 3);
    assert.equal((await db.query.notifications.findMany()).length, 1);
    const savedNotifications = await db.query.notifications.findMany();
    assert.equal(savedNotifications[0].dedupe_key, 'post-803-2001');
    assert.equal((await findUserByTelegramId('804')).blocked, true);
  } finally {
    await Promise.all([worker.close(), events.close()]);
  }
}

async function simplex() {
  const sqlite = new Db(':memory:');
  try {
    await sqlite.ready;
    const contact = { contactId: 12 };
    const bot = {
      db: sqlite,
      connectedUsers: new Set<number>(),
      addConnectedUser: async () => {},
      sendMessage: async () => {},
    };
    const send = (text: string) =>
      handleChatMessage(
        { chatInfo: { type: 'direct', contact } } as never,
        { type: 'text', text },
        bot as never,
      );
    await handlers.contactConnected({ contact }, bot as never);
    await send(' author ');
    assert.deepEqual((await sqlite.getConversation(12)).data, {
      step: 'confirm-setup',
      forum_username: 'author',
      forum_user_uid: 10,
    });
    await send('RESET');
    await send('SimpleUser');
    await send('401.2');
    assert.equal((await sqlite.getConversation(12)).data.step, 'waiting-for-forum-uid');
    await send('401');
    await send('OK');
    assert.equal((await sqlite.getUser(12)).forum_user_uid, 401);
    assert.equal(await sqlite.getConversation(12), undefined);
    const messages: string[] = [];
    const checker = new Checker({
      db: sqlite,
      sendMessage: async (_id: number, text: string) => {
        messages.push(text);
        return { sent: true };
      },
    } as never);
    const stamp = new Date();
    for (const postId of [4002, 4001]) {
      await pool.query(
        `INSERT INTO posts(post_id,topic_id,title,author,author_uid,content,date)
        VALUES ($1,40,'Hello','Other',403,'Hello @SimpleUser',now())`,
        [postId],
      );
      await pool.query(
        `INSERT INTO merits(amount,sender,sender_uid,receiver,receiver_uid,date,post_id,topic_id)
        VALUES (2,'Other',403,'SimpleUser',401,$1,$2,40)`,
        [stamp, postId],
      );
      await checker.run();
    }
    await checker.run();
    assert.equal(messages.length, 4);
    assert.equal(messages.filter((text) => text.includes('msg4001')).length, 2);
    // Old posts cannot notify even when their local creation time is new.
    await pool.query(`INSERT INTO posts(post_id,topic_id,title,author,author_uid,content,date)
      VALUES (3999,40,'Hello','Other',403,'Hello @SimpleUser',now()-interval '7 days')`);
    await checker.run();
    assert.equal(messages.length, 4);
    assert.equal(await retryStillFresh('postNotification:12:3999'), false);
    const awards =
      await pool.query(`INSERT INTO merits(amount,sender,sender_uid,receiver,receiver_uid,date,post_id,topic_id,imported,checked)
      VALUES (2,'Other',403,'SimpleUser',401,now(),3999,40,false,false),
      (3,'Other',403,'SimpleUser',401,now()-interval '10 days',3999,40,false,false),
      (4,'Other',403,'SimpleUser',401,now(),3999,40,true,true) RETURNING id`);
    await checker.run();
    assert.equal(messages.length, 5);
    assert.equal(await retryStillFresh('meritNotification:12:' + awards.rows[0].id), true);
    assert.equal(await retryStillFresh('meritNotification:12:' + awards.rows[1].id), false);

    // Telegram can finish first. SimpleX must receive the automatic snapshot
    // and ignore a newer observation made by a manual import.
    const { observePage } = await import('../../src/domain/posts/retention.js');
    await pool.query('UPDATE post_import_state SET closed_at=now() WHERE id=1');
    process.env.POST_RETENTION = 'live';
    const row = {
      post_id: 4010,
      topic_id: 40,
      title: 'Hello',
      content: 'Hi @SimpleUser',
      author: 'Other',
      author_uid: 403,
      date: new Date(Date.now() - 60_000),
    };
    await observePage([row], { at: new Date(), trigger: 'import' });
    await checker.run();
    assert.equal(messages.length, 5);
    await observePage([row], { at: new Date(), trigger: 'merit' });
    await observePage([{ ...row, content: 'newer' }], {
      at: new Date(Date.now() + 500),
      trigger: 'import',
    });
    await checkPosts();
    await checker.run();
    await checker.run();
    assert.equal(messages.length, 6);
    assert.ok(messages[5].includes('msg4010'));
    const receipt = await pool.query(
      'SELECT telegram_pending,simplex_pending,new_content FROM post_mention_inputs WHERE post_id=4010',
    );
    assert.deepEqual(receipt.rows, [
      { telegram_pending: false, simplex_pending: false, new_content: '' },
    ]);
  } finally {
    process.env.POST_RETENTION = 'legacy';
    sqlite.close();
  }
}

async function adminNotificationLag() {
  await pool.query(`
    INSERT INTO posts(post_id, topic_id, title, author, author_uid, content, date)
    VALUES (5001, 13, 'Old post', 'Author', 10, 'Text', now() - interval '30 days');
    WITH award AS (
      INSERT INTO merits(amount, sender, sender_uid, receiver, receiver_uid, date, post_id, topic_id)
      VALUES (1, 'Sender', 20, 'Author', 10, now() - interval '5 seconds', 5001, 13)
      RETURNING id
    )
    INSERT INTO notifications(telegram_id, type, metadata)
    SELECT 42, 'merit', jsonb_build_object('post_id', 5001, 'merit_id', id) FROM award;
    INSERT INTO notifications(telegram_id, type, metadata) VALUES
      (42, 'merit', '{"post_id":5001,"merit_id":"invalid"}'),
      (42, 'post_mention', '{"post_id":5001}');
  `);
  const { items } = await listAdminNotifications({ postId: 5001 });
  assert.equal(items.length, 3);
  for (const item of items) {
    if (item.type === 'post_mention') assert.equal(item.deliveryLatencyMs, 30 * 86400000);
    else if (item.metadata.merit_id === 'invalid') assert.equal(item.deliveryLatencyMs, null);
    else assert.equal(item.deliveryLatencyMs, 5000);
  }
}

export async function notificationRegressions() {
  try {
    await telegramTopicRegressions();
    await setupPreferences();
    await subscriptions();
    await scraping();
    await checkRecipients();
    await delivery();
    await simplex();
    await concurrentTracking();
    await adminNotificationLag();
  } finally {
    await Promise.all([
      getForumScraperQueue().close(),
      getForumScraperQueueEvents().close(),
      getTelegramQueue().close(),
    ]);
  }
}
