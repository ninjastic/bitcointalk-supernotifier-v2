import { afterEach, expect, jest, test } from 'bun:test';
import { db } from '##/platform/db/client';
import { createNotificationIgnoreIndex } from '##/platform/forum/utils';
import { telegramTrackedBoardTopicsChecker } from './tracked-board-topics';

afterEach(() => {
  jest.restoreAllMocks();
});

function check(author: string) {
  return telegramTrackedBoardTopicsChecker({
    topics: [{ post: { author, author_uid: 99, board_id: 1, title: 'MOVED: title' } } as never],
    context: {
      usersByTelegramId: new Map([['1', { telegram_id: '1', username: 'Reader' }]]),
      trackedBoardsByBoardId: new Map([[1, [{ telegram_id: '1' }]]]),
      ignoreIndex: createNotificationIgnoreIndex([
        { username: 'Muted', telegram_id: '1' } as never,
      ]),
    } as never,
  });
}
test('no board queries for self-authored or muted topics', async () => {
  const select = jest.spyOn(db, 'select');
  expect(await check('Reader')).toEqual([]);
  expect(await check('Muted')).toEqual([]);
  expect(select).not.toHaveBeenCalled();
});
test('duplicate titles from low-post authors skip spam and moved queries', async () => {
  const select = jest.spyOn(db, 'select').mockReturnValue({
    from: () => ({ where: async () => [{ total: 2, duplicate: true }] }),
  } as never);
  expect(await check('Other')).toEqual([]);
  expect(select).toHaveBeenCalledTimes(1);
});
