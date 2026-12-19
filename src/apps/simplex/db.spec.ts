import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import Db, { LastCheckedType, NotificationType } from './db';

describe('SimpleX Db (bun:sqlite Drizzle)', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const cleanup = cleanups.pop();
      if (cleanup) await cleanup();
    }
  });

  async function createTestDb(filename = ':memory:'): Promise<Db> {
    const db = new Db(filename);
    await db.ready;
    cleanups.push(async () => {
      db.close();
    });
    return db;
  }

  test('initializes tables and handles user CRUD with returning(*)', async () => {
    const db = await createTestDb();

    await db.createUser({
      contact_id: 10,
      forum_username: 'satoshi',
      forum_user_uid: 3,
      enable_mentions: true,
      enable_merits: false,
      only_direct: true,
    });

    const user = await db.getUser(10);
    expect(user).toBeDefined();
    expect(user?.forum_username).toBe('satoshi');
    expect(user?.forum_user_uid).toBe(3);

    const updated = await db.updateUser(10, { forum_username: 'hal', enable_merits: true });
    expect(updated.forum_username).toBe('hal');
    expect(Boolean(updated.enable_merits)).toBe(true);

    const users = await db.getUsers({ contact_id: 10 });
    expect(users).toHaveLength(1);

    await db.deleteUser(10);
    const deleted = await db.getUser(10);
    expect(Boolean(deleted?.enable_mentions)).toBe(false);
    expect(Boolean(deleted?.enable_merits)).toBe(false);
    expect(deleted?.deleted_at).not.toBeNull();
  });

  test('handles conversations, tracked/ignored entries, last_checked, and notifications', async () => {
    const db = await createTestDb();

    await db.createConversation({
      contact_id: 7,
      data: { step: 'ask_user', forum_username: 'alice', forum_user_uid: 99 },
    });
    expect((await db.getConversation(7))?.data.forum_username).toBe('alice');

    await db.updateConversation(7, { step: 'done', forum_username: 'bob', forum_user_uid: 100 });
    expect((await db.getConversation(7))?.data.forum_username).toBe('bob');

    await db.deleteConversation(7);
    expect(await db.getConversation(7)).toBeUndefined();

    await db.createTrackedPhrase({ contact_id: 7, phrase: 'Bitcoin' });
    expect((await db.getTrackedPhrase(7, 'bitcoin'))?.phrase).toBe('bitcoin');
    expect(await db.getTrackedPhrases({ contact_id: 7 })).toHaveLength(1);
    await db.deleteTrackedPhrase(7, 'BITCOIN');
    expect(await db.getTrackedPhrases({ contact_id: 7 })).toHaveLength(0);

    await db.createTrackedTopic({ contact_id: 7, topic_id: 555 });
    expect(await db.getTrackedTopic(7, 555)).toBeDefined();
    expect(await db.getTrackedTopics({ contact_id: 7 })).toHaveLength(1);
    await db.deleteTrackedTopic(7, 555);
    expect(await db.getTrackedTopics({ contact_id: 7 })).toHaveLength(0);

    await db.createIgnoredTopic({ contact_id: 7, topic_id: 666 });
    expect(await db.getIgnoredTopic(7, 666)).toBeDefined();
    expect(await db.getIgnoredTopics({ contact_id: 7 })).toHaveLength(1);
    await db.deleteIgnoredTopic(7, 666);
    expect(await db.getIgnoredTopics({ contact_id: 7 })).toHaveLength(0);

    await db.createTrackedUser({ contact_id: 7, username: 'TryNinja' });
    expect((await db.getTrackedUser(7, 'tryninja'))?.username).toBe('tryninja');
    expect(await db.getTrackedUsers({ contact_id: 7 })).toHaveLength(1);
    await db.deleteTrackedUser(7, 'TRYNINJA');
    expect(await db.getTrackedUsers({ contact_id: 7 })).toHaveLength(0);

    await db.createIgnoredUser({ contact_id: 7, username: 'Spammer' });
    expect((await db.getIgnoredUser(7, 'spammer'))?.username).toBe('spammer');
    expect(await db.getIgnoredUsers({ contact_id: 7 })).toHaveLength(1);
    await db.deleteIgnoredUser(7, 'SPAMMER');
    expect(await db.getIgnoredUsers({ contact_id: 7 })).toHaveLength(0);

    const lastPost = await db.getLastChecked({ type: LastCheckedType.POST_ID });
    expect(lastPost?.key).toBe('0');
    await db.updateLastChecked({ type: LastCheckedType.POST_ID, key: '42' });
    expect((await db.getLastChecked({ type: LastCheckedType.POST_ID }))?.key).toBe('42');

    await db.createNotification({
      contact_id: 7,
      type: NotificationType.MENTION,
      key: 'post:123',
      message: 'hello',
      sent: false,
    });

    const unsent = await db.getNotifications(
      { sent: false, contact_id: 7, createdWithinHours: 48 },
      'asc',
    );
    expect(unsent).toHaveLength(1);

    await db.updateNotification(unsent[0].id, { sent: true });
    const remaining = await db.getNotifications({ sent: false, contact_id: 7 });
    expect(remaining).toHaveLength(0);
  });

  test('enables WAL journal mode on file-backed SQLite database', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'supernotifier-simplex-db-'));
    const dbPath = path.join(tmpDir, 'test.db');

    const db = new Db(dbPath);
    await db.ready;
    cleanups.push(async () => {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    const row = db.sqlite.query('PRAGMA journal_mode;').get() as { journal_mode?: string } | null;
    expect(row?.journal_mode).toBe('wal');
  });
});
