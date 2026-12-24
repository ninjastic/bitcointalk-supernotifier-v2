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
import {
  addIgnoredTopic,
  removeIgnoredTopic,
  findIgnoredTopicByTopicId,
} from '##/domain/tracking/ignored-topics';
import { QueueEvents, Worker } from 'bullmq';
import { db, pool } from '##/platform/db/client';
import { cache, getRedisConfig } from '##/platform/cache/cache';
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
import { findOnePostByPostId, setPostNotified } from '##/domain/posts/posts';
import { scrapePostVersion } from '##/domain/posts/scraper/post-scraper';
import {
  addTrackedTopic,
  ensureTrackedTopic,
  removeTrackedTopic,
  findTrackedTopicByTopicId,
} from '##/domain/tracking/tracked-topics';
import {
  addIgnoredUser,
  removeIgnoredUser,
  findIgnoredUserByUsername,
} from '##/domain/users/ignored-users';
import { checkMerits } from '##/domain/merits/checker';
import { scrapeRecentMerits } from '##/domain/merits/scraper';
import { checkModLogs } from '##/domain/modlog/checker';
import { scrapeModLog } from '##/domain/modlog/scraper';
import { dispatchNotifications } from '##/domain/notifications/outbox';
import { setupConversation } from '##/apps/telegram/conversations/setupConversation';
import { findUserByTelegramId } from '##/domain/users/users';
import { sendApiNotification } from '##/apps/telegram/notifications/send-api-notification';
import { sendTrackedTopicNotification } from '##/apps/telegram/notifications/send-tracked-topic-notification';
import Checker from '##/apps/simplex/checker';
import { handleChatMessage, handlers } from '##/apps/simplex/handlers';
import Db from '##/apps/simplex/db';

async function setupPreferences() {
  await pool.query(`
    INSERT INTO posts(post_id, topic_id, title, author, author_uid, content, date, boards, notified_to)
    VALUES (43, 13, 'Reply', 'Author', 10, 'Text', now(), '{}', '{}'),
           (44, 13, 'Reply', 'Shared', 21, 'Text', now(), '{}', '{}'),
           (45, 13, 'Reply', 'shared', 22, 'Text', now(), '{}', '{}'),
           (46, 13, 'Reply', 'Guest', -1, 'Text', now(), '{}', '{}')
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
    await ensureTrackedTopic(13);
    const results = await Promise.all([...ids, ids[0]].map((id) => addTrackedTopic(13, id)));
    assert.equal(results.filter((r) => r.status === 'created').length, ids.length);
    assert.equal(results.filter((r) => r.status === 'already_tracked').length, 1);
    assert.equal((await addTrackedTopic(13, ids[0])).status, 'already_tracked');
    assert.deepEqual((await findTrackedTopicByTopicId(13))!.tracking.toSorted(), ids);
    await Promise.all(ids.slice(3).map((id) => removeTrackedTopic(13, id)));
    assert.deepEqual((await findTrackedTopicByTopicId(13))!.tracking.toSorted(), ids.slice(0, 3));
    await Promise.all(ids.map((id) => addIgnoredTopic(13, id)));
    await Promise.all(ids.slice(0, 3).map((id) => removeIgnoredTopic(42, id)));
    assert.deepEqual((await findIgnoredTopicByTopicId(13))!.ignoring.toSorted(), ids.slice(3));
    await Promise.all(ids.map((id) => addIgnoredUser('Muted', id)));
    await Promise.all(ids.slice(0, 3).map((id) => removeIgnoredUser('Muted', id)));
    assert.deepEqual((await findIgnoredUserByUsername('Muted'))!.ignoring.toSorted(), ids.slice(3));
    await Promise.all([...ids, ids[0]].map((id) => setPostNotified(42, id)));
    assert.deepEqual((await findOnePostByPostId(42))!.notified_to.toSorted(), ['12', '13', ...ids]);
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
    INSERT INTO users(telegram_id,alternative_usernames,enable_mentions,enable_merits)
    SELECT n,'{}',false,false FROM generate_series(801,806) n;
    INSERT INTO tracked_boards(board_id,telegram_id) VALUES (1,804),(1,805);
    INSERT INTO posts(post_id,topic_id,title,author,author_uid,content,date,boards,board_id,notified_to)
      VALUES (2001,13,'Reply','Writer',902,'Listener',now(),'{}',1,'{}'),
      (2002,21,'Opening','Writer',902,'Listener',now(),'{}',1,'{}'),
      (2003,22,'Delete me','Another',8000,'Text',now(),'{}',1,'{}');
    INSERT INTO merits(amount,sender,sender_uid,receiver,receiver_uid,date,post_id,topic_id,notified_to)
      VALUES (1,'Donor',888,'Writer',902,now(),2002,21,'{}');
    INSERT INTO modlog(type,user_id,notified_to) VALUES ('nuke_user',0,'{}'), ('sig_ban',902,'{}'), ('sig_ban_removed',902,'{}');
  `);
  await cache.save('805:minTrackedBoardAuthorPostCount', 3);
  await checkPosts();
  assert.equal((await findOnePostByPostId(2002)).checked, true);
  await setPostNotified(2002, '999');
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
    INSERT INTO posts(post_id,topic_id,title,author,author_uid,content,date,boards,board_id,notified_to,checked)
    SELECT n,33,'Title '||n,'Regular',707,'Text',now(),'{}',1,'{}',true FROM generate_series(3000,3100) n;
    INSERT INTO topics(topic_id,post_id) VALUES (33,3000);
  `);
  await cache.save('804:minTrackedBoardAuthorPostCount', 101);
  await cache.save('805:minTrackedBoardAuthorPostCount', 102);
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
        await sendTrackedTopicNotification({
          job,
          bot,
          telegramId: '803',
          post: { ...post, post_id: tries === 1 ? 999999 : post.post_id },
        });
        if (tries === 2) throw new Error('Lost acknowledgement after database commit');
        return;
      }
      return sendApiNotification({ job, bot, telegramId: job.data.telegram_id, message: 'test' });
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
    for (const id of ['801', '802', '803', '804', '805']) {
      const job = await queue.add('sendApiNotification', { telegram_id: id, message: 'test' });
      if (id === '804' || id === '805') {
        await assert.rejects(
          job.waitUntilFinished(events, 10000),
          id === '804' ? /blocked/ : /Unconfirmed/,
        );
        assert.equal(await job.getState(), 'failed');
      } else await job.waitUntilFinished(events, 10000);
    }
    assert.deepEqual([...attempts.values()], [2, 2, 1, 1, 1]);
    assert.equal(tries, 3);
    assert.equal((await db.query.notifications.findMany()).length, 1);
    assert.ok((await findOnePostByPostId(2001)).notified_to.includes('803'));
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
        `INSERT INTO posts(post_id,topic_id,title,author,author_uid,content,date,boards,notified_to)
        VALUES ($1,40,'Hello','Other',403,'Hello @SimpleUser',now(),'{}','{}')`,
        [postId],
      );
      await pool.query(
        `INSERT INTO merits(amount,sender,sender_uid,receiver,receiver_uid,date,post_id,topic_id,notified_to)
        VALUES (2,'Other',403,'SimpleUser',401,$1,$2,40,'{}')`,
        [stamp, postId],
      );
      await checker.run();
    }
    await checker.run();
    assert.equal(messages.length, 4);
    assert.equal(messages.filter((text) => text.includes('msg4001')).length, 2);
  } finally {
    sqlite.close();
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
  } finally {
    await Promise.all([
      getForumScraperQueue().close(),
      getForumScraperQueueEvents().close(),
      getTelegramQueue().close(),
    ]);
  }
}
