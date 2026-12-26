import { afterEach, describe, expect, jest, test } from 'bun:test';

import { db } from '##/platform/db/client';

import * as scraper from '##/platform/queues/forum-scraper';
import * as posts from './posts';
import {
  schedulePostRescrapes,
  cancelScheduledPostRescrapes,
  generatePostNewEditedVersion,
  getLatestPostVersion,
} from './versions';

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
      }),
    ).toEqual({
      post_id: 1,
      edit_date: null,
      new_content: '<div class="quoteheader">January 01, 2026, 10:00</div>Updated',
    });
  });
});

test('schedules deterministic rescrapes relative to the original post, including overdue work', async () => {
  jest.spyOn(Date, 'now').mockReturnValue(600000);
  const add = jest.spyOn(scraper, 'addForumScraperJob').mockResolvedValue({} as never);
  await schedulePostRescrapes(42, 13, new Date(0));
  for (const minutes of [5, 30, 10080]) {
    expect(add).toHaveBeenCalledWith(
      'scrapePostForChanges',
      { post_id: 42, topic_id: 13, dueAt: minutes * 60000, minutes },
      false,
      {
        jobId: `rescrape-42-${minutes}m`,
        delay: Math.max(0, minutes * 60000 - 600000),
      },
    );
  }
  expect(add).toHaveBeenCalledTimes(3);
});
test('cancels delayed and waiting rescrapes only', async () => {
  const remove = jest.fn();
  const states = ['waiting', 'active', 'delayed', 'completed', 'failed'];
  const getJob = jest.fn(async (id: string) => {
    const state = states.shift();
    return state ? { getState: async () => state, remove: () => remove(id) } : undefined;
  });
  jest.spyOn(scraper, 'getForumScraperQueue').mockReturnValue({ getJob } as never);
  await cancelScheduledPostRescrapes([1, 2]);
  expect(getJob).toHaveBeenCalledTimes(6);
  expect(remove.mock.calls).toEqual([['rescrape-1-5m'], ['rescrape-1-10080m']]);
});

test('a worker claiming a waiting rescrape does not interrupt cancellation', async () => {
  const remove = jest
    .fn()
    .mockRejectedValueOnce(new Error('Could not remove job'))
    .mockResolvedValue(undefined);
  const getJob = jest.fn(async () => ({ getState: async () => 'waiting', remove }));
  jest.spyOn(scraper, 'getForumScraperQueue').mockReturnValue({ getJob } as never);
  await cancelScheduledPostRescrapes([1, 2]);
  expect(remove).toHaveBeenCalledTimes(6);
});
