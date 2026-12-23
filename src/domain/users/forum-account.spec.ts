import { afterEach, describe, expect, jest, test } from 'bun:test';
import { PgDialect } from 'drizzle-orm/pg-core';

import { db } from '##/platform/db/client';

import { findForumUid, parseForumUid } from './forum-account';

const dialect = new PgDialect();

describe('forum-account', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('findForumUid uses a bounded materialized lower(author) CTE and requires a unique positive UID', async () => {
    let capturedQuery: unknown;
    const executeSpy = jest.spyOn(db, 'execute').mockImplementation((async (query: unknown) => {
      capturedQuery = query;
      return { rows: [{ uid: 557798 }] };
    }) as never);

    expect(await findForumUid('TryNinja')).toBe(557798);

    const compiled = dialect.sqlToQuery(capturedQuery as never);
    expect(compiled.sql).toContain('WITH matched AS MATERIALIZED');
    expect(compiled.sql).toContain('lower("posts"."author") = $1');
    expect(compiled.sql).toContain('LIMIT 200');
    expect(compiled.sql).toContain('WHERE author_uid > 0');
    expect(compiled.sql).toContain('LIMIT 2');
    expect(compiled.params).toEqual(['tryninja']);

    executeSpy.mockResolvedValueOnce({ rows: [{ uid: 21 }, { uid: 22 }] } as never);
    expect(await findForumUid('Shared')).toBeNull();

    executeSpy.mockResolvedValueOnce({ rows: [] } as never);
    expect(await findForumUid('Missing')).toBeNull();
  });

  test('parseForumUid validates positive 32-bit integer strings', () => {
    expect(parseForumUid(' 557798 ')).toBe(557798);
    expect(parseForumUid('0')).toBeNull();
    expect(parseForumUid('-1')).toBeNull();
    expect(parseForumUid('22x')).toBeNull();
    expect(parseForumUid('2147483648')).toBeNull();
    expect(parseForumUid('')).toBeNull();
  });
});
