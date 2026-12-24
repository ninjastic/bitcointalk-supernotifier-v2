import { afterEach, describe, expect, jest, test } from 'bun:test';

import { db } from '##/platform/db/client';

import * as posts from './posts';
import { generatePostNewEditedVersion, getLatestPostVersion } from './versions';

afterEach(() => {
  jest.restoreAllMocks();
});

function mockVersionRows(
  rows: Array<{ new_title: string | null; new_content: string | null; deleted: boolean }>,
) {
  const orderBy = jest.fn().mockResolvedValue(rows);
  const where = jest.fn().mockReturnValue({ orderBy });
  const from = jest.fn().mockReturnValue({ where });
  return jest
    .spyOn(db, 'select')
    .mockReturnValue({ from } as unknown as ReturnType<typeof db.select>);
}

describe('post versions', () => {
  test('getLatestPostVersion reads versions in a single query and picks latest fields', async () => {
    const selectSpy = mockVersionRows([
      { new_title: null, new_content: 'latest content', deleted: false },
      { new_title: 'latest title', new_content: 'older content', deleted: false },
      { new_title: 'older title', new_content: null, deleted: true },
    ]);

    expect(await getLatestPostVersion(42)).toEqual({
      lastTitle: 'latest title',
      lastContent: 'latest content',
      deleted: true,
    });
    expect(selectSpy).toHaveBeenCalledTimes(1);
  });

  test('generatePostNewEditedVersion skips deleted posts and identical raw content', async () => {
    mockVersionRows([{ new_title: null, new_content: null, deleted: true }]);
    const getPostSpy = jest.spyOn(posts, 'getPost');
    expect(
      await generatePostNewEditedVersion(1, {
        post_id: 1,
        topic_id: 1,
        title: 'Title',
        author: 'Alice',
        author_uid: 10,
        content: 'Body',
        date: new Date('2026-01-01T00:00:00.000Z'),
        boards: [],
      }),
    ).toBeNull();
    expect(getPostSpy).not.toHaveBeenCalled();

    jest.restoreAllMocks();
    mockVersionRows([]);
    jest.spyOn(posts, 'getPost').mockResolvedValue({
      post_id: 1,
      title: 'Title',
      content: 'Same body',
      date: new Date('2026-01-01T00:00:00.000Z'),
    } as never);

    expect(
      await generatePostNewEditedVersion(1, {
        post_id: 1,
        topic_id: 1,
        title: 'Title',
        author: 'Alice',
        author_uid: 10,
        content: 'Same body',
        date: new Date('2026-01-01T00:00:00.000Z'),
        boards: [],
      }),
    ).toBeNull();
  });

  test('generatePostNewEditedVersion ignores Today quote formatting and detects real edits', async () => {
    mockVersionRows([]);
    jest.spyOn(posts, 'getPost').mockResolvedValue({
      post_id: 1,
      title: 'Original Title',
      content: '<div class="quoteheader"><b>Today</b> at 10:00</div>Hello',
      date: new Date('2026-01-01T12:00:00.000Z'),
    } as never);

    expect(
      await generatePostNewEditedVersion(1, {
        post_id: 1,
        topic_id: 1,
        title: 'Original Title',
        author: 'Alice',
        author_uid: 10,
        content: '<div class="quoteheader">January 01, 2026, 10:00</div>Hello',
        date: new Date('2026-01-01T12:00:00.000Z'),
        boards: [],
      }),
    ).toBeNull();

    expect(
      await generatePostNewEditedVersion(1, {
        post_id: 1,
        topic_id: 1,
        title: 'New Title',
        author: 'Alice',
        author_uid: 10,
        content: '<div class="quoteheader">January 01, 2026, 10:00</div>Hello',
        date: new Date('2026-01-01T12:00:00.000Z'),
        boards: [],
      }),
    ).toEqual({
      post_id: 1,
      edit_date: null,
      new_title: 'New Title',
    });

    expect(
      await generatePostNewEditedVersion(1, {
        post_id: 1,
        topic_id: 1,
        title: 'Original Title',
        author: 'Alice',
        author_uid: 10,
        content: '<div class="quoteheader">January 01, 2026, 10:00</div>Updated',
        date: new Date('2026-01-01T12:00:00.000Z'),
        boards: [],
      }),
    ).toEqual({
      post_id: 1,
      edit_date: null,
      new_content: '<div class="quoteheader">January 01, 2026, 10:00</div>Updated',
    });
  });
});
