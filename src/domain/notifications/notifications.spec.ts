import { afterEach, describe, expect, jest, test } from 'bun:test';
import { PgDialect } from 'drizzle-orm/pg-core';

import { db } from '##/platform/db/client';

import {
  createNotification,
  findExistingNotificationKeys,
  findNotificationPost,
  getNotificationCounts,
  notificationDedupeKey,
  NotificationType,
} from './notifications';

const dialect = new PgDialect();

describe('notifications domain', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('notificationDedupeKey builds stable canonical keys', () => {
    expect(notificationDedupeKey.post('10', 99)).toBe('post-10-99');
    expect(notificationDedupeKey.merit('10', 'm-1')).toBe('merit-10-m-1');
    expect(notificationDedupeKey.modlog('ml-1', '10')).toBe('modlog-ml-1-10');
  });

  test('createNotification handles all 11 notification types', async () => {
    const returningMock = jest.fn();
    const valuesMock = jest.fn().mockReturnValue({ returning: returningMock });
    jest
      .spyOn(db, 'insert')
      .mockReturnValue({ values: valuesMock } as unknown as ReturnType<typeof db.insert>);

    const cases: Array<{ type: NotificationType; metadata: Record<string, unknown> }> = [
      { type: NotificationType.POST_MENTION, metadata: { post_id: 1, history: false } },
      { type: NotificationType.MERIT, metadata: { post_id: 1, merit_id: 'm1' } },
      { type: NotificationType.TRACKED_TOPIC, metadata: { post_id: 1 } },
      { type: NotificationType.TRACKED_BOARD, metadata: { post_id: 1, board_id: 2 } },
      { type: NotificationType.TRACKED_USER, metadata: { post_id: 1, author: 'satoshi' } },
      { type: NotificationType.TRACKED_PHRASE, metadata: { post_id: 1, phrase: 'btc' } },
      { type: NotificationType.ADVANCED_MATCH, metadata: { post_id: 1, advanced_match_id: 'am1' } },
      { type: NotificationType.AUTO_TRACK_TOPIC_REQUEST, metadata: { topic_id: 9, post_id: 1 } },
      {
        type: NotificationType.REMOVE_TOPIC,
        metadata: { topic_id: 9, user_id: 3, posts_removed_count: 5 },
      },
      { type: NotificationType.SIG_BAN, metadata: { user_id: 3 } },
      { type: NotificationType.SIG_BAN_REMOVED, metadata: { user_id: 3 } },
    ];

    expect(cases).toHaveLength(11);

    for (const c of cases) {
      returningMock.mockResolvedValueOnce([
        {
          id: 'id-1',
          telegram_id: '123',
          type: c.type,
          dedupe_key: null,
          metadata: c.metadata,
          created_at: new Date(),
          updated_at: new Date(),
        },
      ]);

      const created = await createNotification({
        type: c.type,
        telegram_id: '123',
        metadata: c.metadata as never,
      });
      expect(created.type).toBe(c.type);
      expect(created.metadata).toEqual(c.metadata as never);
    }
  });

  test('createNotification recovers existing row on id or dedupe_key conflict', async () => {
    const existingRow = {
      id: 'id-existing',
      telegram_id: '42',
      type: NotificationType.POST_MENTION as const,
      dedupe_key: 'post-42-100',
      metadata: { post_id: 100, history: false },
      created_at: new Date(),
      updated_at: new Date(),
    };

    const onConflictDoNothing = jest.fn().mockReturnValue({
      returning: jest.fn().mockResolvedValue([]),
    });
    const values = jest.fn().mockReturnValue({ onConflictDoNothing });
    jest.spyOn(db, 'insert').mockReturnValue({ values } as unknown as ReturnType<typeof db.insert>);

    let capturedWhere: unknown;
    const limit = jest.fn().mockResolvedValue([existingRow]);
    const where = jest.fn().mockImplementation((expr) => {
      capturedWhere = expr;
      return { limit };
    });
    const from = jest.fn().mockReturnValue({ where });
    jest.spyOn(db, 'select').mockReturnValue({ from } as unknown as ReturnType<typeof db.select>);

    const result = await createNotification({
      id: 'id-new',
      dedupe_key: 'post-42-100',
      type: NotificationType.POST_MENTION,
      telegram_id: '42',
      metadata: { post_id: 100, history: false },
    });

    expect(result).toEqual(existingRow);
    expect(values).toHaveBeenCalledWith(expect.objectContaining({ dedupe_key: 'post-42-100' }));
    expect(onConflictDoNothing).toHaveBeenCalledTimes(1);
    const compiled = dialect.sqlToQuery(capturedWhere as never);
    expect(compiled.sql).toContain('"notifications"."id" = $1');
    expect(compiled.sql).toContain('"notifications"."dedupe_key" = $2');
    expect(compiled.params).toEqual(['id-new', 'post-42-100']);
  });

  test('findExistingNotificationKeys short-circuits empty input, deduplicates, and chunks IN queries', async () => {
    const selectSpy = jest.spyOn(db, 'select');
    expect(await findExistingNotificationKeys([])).toEqual(new Set());
    expect(selectSpy).not.toHaveBeenCalled();

    const paramsSizes: number[] = [];
    const where = jest.fn().mockImplementation(async (expr) => {
      const compiled = dialect.sqlToQuery(expr);
      paramsSizes.push(compiled.params.length);
      return paramsSizes.length === 1
        ? [{ dedupe_key: 'post-1-0' }, { dedupe_key: null }]
        : [{ dedupe_key: 'post-1-500' }];
    });
    const from = jest.fn().mockReturnValue({ where });
    selectSpy.mockReturnValue({ from } as unknown as ReturnType<typeof db.select>);

    const keys = Array.from({ length: 505 }, (_, i) => `post-1-${i}`);
    keys.push('post-1-0', 'post-1-1');

    const result = await findExistingNotificationKeys(keys);
    expect(paramsSizes).toEqual([500, 5]);
    expect(result).toEqual(new Set(['post-1-0', 'post-1-500']));
  });

  test('reply and button lookups both require a post alert in the current chat', async () => {
    const where = jest.fn().mockReturnValue({ limit: async () => [] });
    const query = { from: () => query, innerJoin: () => query, leftJoin: () => query, where };
    jest.spyOn(db, 'select').mockReturnValue(query as never);
    const id = crypto.randomUUID();
    await findNotificationPost('701', 15);
    await findNotificationPost('702', id);
    const [reply, callback] = where.mock.calls.map(([expr]) => dialect.sqlToQuery(expr));
    for (const { sql } of [reply, callback]) {
      expect(sql).toContain('"notifications"."telegram_id" = $1');
      expect(sql).toContain("? 'telegram_message_id'");
    }
    expect(reply.sql).toContain("->>'telegram_message_id' = $2");
    expect(reply.params).toEqual(['701', '15']);
    expect(callback.sql).toContain('"notifications"."id" = $2');
    expect(callback.params).toEqual(['702', id]);
  });

  test('getNotificationCounts groups merit vs non-merit notification types', async () => {
    const groupBy = jest.fn().mockResolvedValue([
      { type: NotificationType.MERIT, count: 4 },
      { type: NotificationType.POST_MENTION, count: 7 },
      { type: NotificationType.TRACKED_TOPIC, count: 3 },
    ]);
    const from = jest.fn().mockReturnValue({ groupBy });
    jest.spyOn(db, 'select').mockReturnValue({ from } as unknown as ReturnType<typeof db.select>);

    expect(await getNotificationCounts()).toEqual({ mentions: 10, merits: 4, total: 14 });
  });
});
