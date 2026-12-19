import { afterEach, describe, expect, jest, test } from 'bun:test';
import { PgDialect } from 'drizzle-orm/pg-core';

import { db } from '##/platform/db/client';

import {
  buildMetadataPredicates,
  createNotification,
  findManyNotificationsByTelegramAndPostId,
  findManyNotificationsByType,
  findOneNotification,
  NotificationType,
} from './notifications';

const dialect = new PgDialect();

describe('notifications domain', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('buildMetadataPredicates generates parameterized metadata->>key predicates and rejects unknown keys', () => {
    const predicates = buildMetadataPredicates({
      post_id: 123,
      author: 'satoshi',
      board_id: 1,
      phrase: 'bitcoin',
      topic_id: 456,
    });

    const compiled = predicates.map((p) => dialect.sqlToQuery(p));
    expect(compiled[0].sql).toContain("metadata\"->>'post_id' = $1");
    expect(compiled[0].params).toEqual(['123']);
    expect(compiled[1].sql).toContain("metadata\"->>'author' = $1");
    expect(compiled[1].params).toEqual(['satoshi']);
    expect(compiled[2].sql).toContain("metadata\"->>'board_id' = $1");
    expect(compiled[2].params).toEqual(['1']);
    expect(compiled[3].sql).toContain("metadata\"->>'phrase' = $1");
    expect(compiled[3].params).toEqual(['bitcoin']);
    expect(compiled[4].sql).toContain("metadata\"->>'topic_id' = $1");
    expect(compiled[4].params).toEqual(['456']);

    for (const q of compiled) {
      expect(q.sql).not.toContain('@>');
    }

    expect(() => buildMetadataPredicates({ evil_key: '1; DROP TABLE users;' })).toThrow(
      'Invalid notification metadata key: evil_key',
    );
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

  test('findOneNotification and findMany helpers emit metadata->>key SQL without @>', async () => {
    const capturedSql: string[] = [];

    const limitMock = jest.fn().mockResolvedValue([]);
    const whereMock = jest.fn().mockImplementation((expr) => {
      capturedSql.push(dialect.sqlToQuery(expr).sql);
      return Object.assign(Promise.resolve([]), {
        limit: limitMock,
      });
    });
    const fromMock = jest.fn().mockReturnValue({ where: whereMock });
    jest
      .spyOn(db, 'select')
      .mockReturnValue({ from: fromMock } as unknown as ReturnType<typeof db.select>);

    await findOneNotification({
      type: NotificationType.TRACKED_PHRASE,
      telegram_id: '10',
      metadata: { post_id: 99, phrase: 'hal' },
    });

    await findManyNotificationsByType(NotificationType.TRACKED_BOARD, [
      { telegram_id: '10', metadata: { post_id: 99, board_id: 1 } },
    ]);

    await findManyNotificationsByTelegramAndPostId([{ telegram_id: '10', post_id: 99 }]);

    expect(capturedSql).toHaveLength(3);
    expect(capturedSql[0]).toContain("metadata\"->>'post_id' =");
    expect(capturedSql[0]).toContain("metadata\"->>'phrase' =");
    expect(capturedSql[1]).toContain("metadata\"->>'board_id' =");
    expect(capturedSql[2]).toContain("metadata\"->>'post_id' =");
    for (const sqlText of capturedSql) {
      expect(sqlText).not.toContain('@>');
    }
  });

  test('findMany helpers short-circuit on empty input', async () => {
    const selectSpy = jest.spyOn(db, 'select');
    expect(await findManyNotificationsByType(NotificationType.MERIT, [])).toEqual([]);
    expect(await findManyNotificationsByTelegramAndPostId([])).toEqual([]);
    expect(selectSpy).not.toHaveBeenCalled();
  });
});
