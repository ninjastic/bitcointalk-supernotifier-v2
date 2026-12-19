import { afterEach, describe, expect, jest, test } from 'bun:test';
import { PgDialect } from 'drizzle-orm/pg-core';

import { db } from '##/platform/db/client';

import { findPosts, findPostsFromList, markPostsChecked } from './posts';

const dialect = new PgDialect();

describe('posts domain', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('findPosts lowercases author instead of passing legacy object param', async () => {
    let capturedWhere: unknown;
    const orderByMock = jest.fn().mockReturnValue(
      Object.assign(Promise.resolve([]), {
        limit: jest.fn().mockResolvedValue([]),
      }),
    );
    const whereMock = jest.fn().mockImplementation((expr) => {
      capturedWhere = expr;
      return { orderBy: orderByMock };
    });
    const fromMock = jest.fn().mockReturnValue({ where: whereMock, orderBy: orderByMock });
    jest
      .spyOn(db, 'select')
      .mockReturnValue({ from: fromMock } as unknown as ReturnType<typeof db.select>);

    await findPosts({ author: 'SaToShI', limit: 10 });

    const compiled = dialect.sqlToQuery(capturedWhere as never);
    expect(compiled.sql).toContain('lower("posts"."author") = $1');
    expect(compiled.params).toEqual(['satoshi']);
  });

  test('markPostsChecked short-circuits on empty array and uses IN clause for non-empty', async () => {
    const updateSpy = jest.spyOn(db, 'update');
    await markPostsChecked([]);
    expect(updateSpy).not.toHaveBeenCalled();

    let capturedWhere: unknown;
    const whereMock = jest.fn().mockImplementation(async (expr) => {
      capturedWhere = expr;
    });
    const setMock = jest.fn().mockReturnValue({ where: whereMock });
    updateSpy.mockReturnValue({ set: setMock } as unknown as ReturnType<typeof db.update>);

    await markPostsChecked([101, 102]);
    expect(setMock).toHaveBeenCalledWith({ checked: true });
    const compiled = dialect.sqlToQuery(capturedWhere as never);
    expect(compiled.sql).toContain('in ($1, $2)');
    expect(compiled.params).toEqual([101, 102]);
  });

  test('findPostsFromList short-circuits on empty array and queries by inArray', async () => {
    const selectSpy = jest.spyOn(db, 'select');
    expect(await findPostsFromList([])).toEqual([]);
    expect(selectSpy).not.toHaveBeenCalled();

    let capturedWhere: unknown;
    const whereMock = jest.fn().mockImplementation(async (expr) => {
      capturedWhere = expr;
      return [{ post_id: 7 }];
    });
    const fromMock = jest.fn().mockReturnValue({ where: whereMock });
    selectSpy.mockReturnValue({ from: fromMock } as unknown as ReturnType<typeof db.select>);

    const rows = await findPostsFromList([7, 8]);
    expect(rows).toHaveLength(1);
    const compiled = dialect.sqlToQuery(capturedWhere as never);
    expect(compiled.sql).toContain('in ($1, $2)');
    expect(compiled.params).toEqual([7, 8]);
  });
});
