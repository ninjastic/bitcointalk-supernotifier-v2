import { test, expect } from 'bun:test';
import { fresh, telegramFresh, windows } from './freshness';
import { runTelegramJob } from '##/apps/telegram/send';

test('event windows are inclusive at publication and end before the deadline', () => {
  const date = new Date('2026-01-01T00:00:00Z');
  for (const kind of Object.keys(windows) as (keyof typeof windows)[]) {
    const end = +date + windows[kind];
    expect(fresh(kind, date, +date - 1)).toBe(false);
    expect(fresh(kind, date, +date)).toBe(true);
    expect(fresh(kind, date, end - 1)).toBe(true);
    expect(fresh(kind, date.toISOString(), end)).toBe(false);
  }
});

test('new merits and topic alerts use their own event windows', () => {
  const now = Date.now(),
    post = { date: new Date(now - 7 * 86400_000) };
  expect(
    telegramFresh(
      'sendMentionNotification',
      { post, created_at: new Date(), last_edit_date: new Date() },
      now,
    ),
  ).toBe(false);
  expect(
    telegramFresh('sendMeritNotification', { post, merit: { date: new Date(now) } }, now),
  ).toBe(true);
  expect(
    telegramFresh(
      'sendMeritNotification',
      { merit: { date: new Date(now - 10 * 86400_000) } },
      now,
    ),
  ).toBe(false);
  expect(
    telegramFresh('sendRemovedTopicNotification', { modLog: { created_at: new Date(now) } }, now),
  ).toBe(false);
  const topic = { date: new Date(now - 4 * 3600_000) };
  expect(telegramFresh('sendTrackedUserNotification', { post: topic, isTopic: true }, now)).toBe(
    true,
  );
  expect(telegramFresh('sendTrackedUserNotification', { post: topic, isTopic: false }, now)).toBe(
    false,
  );
});

test('the worker acknowledges an expired retry without attempting delivery', async () => {
  let attempts = 0;
  const job = {
    name: 'sendMentionNotification',
    data: { post: { date: new Date(Date.now() - windows.post - 1).toISOString() } },
    progress: 0,
    updateProgress: async () => {},
  };
  const result = await runTelegramJob(job, async () => {
    attempts++;
  });
  expect(result).toEqual({ status: 'skipped', reason: 'expired' });
  expect(attempts).toBe(0);
});
