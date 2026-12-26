import { afterEach, describe, expect, jest, test } from 'bun:test';

import { db } from '##/platform/db/client';
import api from '##/platform/forum/http';

import { getNewModlogPrefixLength } from './parser';
import { fingerprintModlog, scrapeModLog } from './scraper';

describe('modlog scraper', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('getNewModlogPrefixLength computes overlap accurately', () => {
    expect(getNewModlogPrefixLength(['b', 'c', 'd'], ['a', 'b', 'c'])).toBe(1);
    expect(getNewModlogPrefixLength(['a', 'b'], ['a', 'b'])).toBe(0);
    expect(getNewModlogPrefixLength(['x', 'y'], ['a', 'b'])).toBe(2);
    expect(getNewModlogPrefixLength([], ['a', 'b'])).toBe(2);
  });

  test('scrapeModLog inserts only new prefix entries and upserts modlog_scrape_state id=1 in a transaction', async () => {
    const html = `
      <div id="helpmain">
        <ul>
          <li>Remove topic: <i>New Topic</i> by <a href="https://bitcointalk.org/index.php?topic=100">link</a> <a href="https://bitcointalk.org/index.php?action=profile;u=10">user</a></li>
          <li>Remove topic: <i>Old Topic</i> by <a href="https://bitcointalk.org/index.php?topic=99">link</a> <a href="https://bitcointalk.org/index.php?action=profile;u=9">user</a></li>
        </ul>
      </div>
    `;
    const observedAt = new Date('2026-12-25T10:00:00Z');
    const previous = new Date('2026-12-25T09:55:00Z');
    jest.spyOn(api, 'get').mockResolvedValue({ data: html, config: { observedAt } } as never);

    const oldFp = fingerprintModlog({
      type: 'remove_topic',
      user_id: 9,
      topic_id: 99,
      post_id: null,
      title: 'Old Topic',
    });
    const newFp = fingerprintModlog({
      type: 'remove_topic',
      user_id: 10,
      topic_id: 100,
      post_id: null,
      title: 'New Topic',
    });

    const insertCalls: Array<{ values: unknown; onConflict: unknown }> = [];
    const tx = {
      select: jest.fn().mockReturnValue({
        from: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({
            limit: jest
              .fn()
              .mockResolvedValue([{ id: 1, fingerprints: [oldFp], updated_at: previous }]),
          }),
        }),
      }),
      insert: jest.fn().mockImplementation(() => ({
        values: (vals: unknown) => {
          const call = { values: vals, onConflict: undefined as unknown };
          insertCalls.push(call);
          return Object.assign(Promise.resolve(), {
            onConflictDoUpdate: async (cfg: unknown) => {
              call.onConflict = cfg;
            },
          });
        },
      })),
    };

    jest
      .spyOn(db, 'transaction')
      .mockImplementation(async (fn) => fn(tx as unknown as Parameters<typeof fn>[0]));

    const insertedCount = await scrapeModLog();
    expect(insertedCount).toBe(1);
    expect(insertCalls).toHaveLength(2);
    expect(insertCalls[0].values).toMatchObject([{ topic_id: 100, alert_since: previous }]);
    expect(insertCalls[1].values).toMatchObject({
      id: 1,
      fingerprints: [newFp, oldFp],
      updated_at: observedAt,
    });
    expect(insertCalls[1].onConflict).toBeDefined();
  });
});
