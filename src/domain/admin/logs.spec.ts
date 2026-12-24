import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  type AdminLogEntry,
  createLogTailer,
  normalizeLogServices,
  parseLogLine,
  readRecentLogs,
} from './logs';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'supernotifier-logs-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('admin logs', () => {
  test('parseLogLine extracts Pino fields and falls back on non-JSON lines', () => {
    const jsonLine = JSON.stringify({
      level: 30,
      time: '2026-12-24T12:00:00.000Z',
      pid: 123,
      msg: 'Mention notification was sent',
      telegram_id: '9001',
      post_id: 61775766,
      jobId: 'post-9001-61775766',
      jobName: 'sendMentionNotification',
    });

    const parsed = parseLogLine('telegram', jsonLine);
    expect(parsed.raw).toBe(false);
    expect(parsed.levelName).toBe('info');
    expect(parsed.postId).toBe(61775766);
    expect(parsed.telegramId).toBe('9001');
    expect(parsed.jobId).toBe('post-9001-61775766');
    expect(parsed.jobName).toBe('sendMentionNotification');
    expect(parsed.msg).toBe('Mention notification was sent');

    const raw = parseLogLine('scraper', 'plain stdout message');
    expect(raw.raw).toBe(true);
    expect(raw.levelName).toBe('info');
    expect(raw.msg).toBe('plain stdout message');
  });

  test('normalizeLogServices enforces allowlist and blocks traversal names', () => {
    expect(normalizeLogServices('telegram,../secret,unknown,checker')).toEqual([
      'telegram',
      'checker',
    ]);
    expect(normalizeLogServices('../etc/passwd')).toEqual([]);
  });

  test('readRecentLogs filters by service, minLevel, and query', () => {
    const dir = makeTempDir();
    fs.writeFileSync(
      path.join(dir, 'checker.log'),
      [
        JSON.stringify({
          level: 20,
          time: '2026-12-24T12:00:01.000Z',
          msg: 'Starting checkPosts',
        }),
        JSON.stringify({
          level: 30,
          time: '2026-12-24T12:00:02.000Z',
          msg: 'checkPosts committed notification batch',
          postIds: [12345],
        }),
      ].join('\n') + '\n',
    );
    fs.writeFileSync(
      path.join(dir, 'telegram.log'),
      [
        JSON.stringify({
          level: 40,
          time: '2026-12-24T12:00:03.000Z',
          msg: 'Retry failed',
          post_id: 12345,
          telegram_id: '9001',
        }),
      ].join('\n') + '\n',
    );

    const warnOnly = readRecentLogs({
      logsDir: dir,
      services: 'checker,telegram',
      minLevel: 'warn',
    });
    expect(warnOnly.entries).toHaveLength(1);
    expect(warnOnly.entries[0].service).toBe('telegram');

    const byQuery = readRecentLogs({ logsDir: dir, services: 'all', query: '12345' });
    expect(byQuery.entries).toHaveLength(2);
    expect(byQuery.entries.map((e) => e.service)).toEqual(['checker', 'telegram']);
    expect(byQuery.files.find((f) => f.service === 'checker')?.exists).toBe(true);
    expect(byQuery.files.find((f) => f.service === 'simplex')?.exists).toBe(false);
  });

  test('createLogTailer streams appended lines and resets cleanly after truncation', async () => {
    const dir = makeTempDir();
    const logPath = path.join(dir, 'telegram.log');
    fs.writeFileSync(
      logPath,
      JSON.stringify({ level: 30, time: '2026-12-24T12:00:00.000Z', msg: 'initial line' }) + '\n',
    );

    const received: AdminLogEntry[] = [];
    const tailer = createLogTailer({
      logsDir: dir,
      services: ['telegram'],
      pollIntervalMs: 50,
      onEntry: (entry) => received.push(entry),
    });

    try {
      await new Promise((r) => setTimeout(r, 80));
      fs.appendFileSync(
        logPath,
        JSON.stringify({ level: 30, time: '2026-12-24T12:00:01.000Z', msg: 'appended line' }) +
          '\n',
      );
      await new Promise((r) => setTimeout(r, 150));
      expect(received.map((e) => e.msg)).toEqual(['appended line']);

      // Simulate log rotation / truncation
      fs.writeFileSync(
        logPath,
        JSON.stringify({ level: 40, time: '2026-12-24T12:00:02.000Z', msg: 'after truncate' }) +
          '\n',
      );
      await new Promise((r) => setTimeout(r, 150));
      expect(received.map((e) => e.msg)).toContain('after truncate');
    } finally {
      tailer.close();
    }
  });
});
