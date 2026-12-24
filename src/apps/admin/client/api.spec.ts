import { describe, expect, test } from 'bun:test';
import {
  currentPage,
  explainLink,
  fmtSince,
  jumpTarget,
  parseHash,
  parsePostId,
  routeParams,
  routeWith,
} from './api';

describe('admin navigation', () => {
  test('resolves post links, user identifiers and queue jobs', () => {
    expect(jumpTarget('https://bitcointalk.org/index.php?topic=123.msg456#msg456')).toBe(
      '#post/456',
    );
    expect(jumpTarget('tg:-123')).toBe('#users/-123');
    expect(jumpTarget('uid:987')).toBe('#users?query=987');
    expect(jumpTarget('@alice')).toBe('#users?query=alice');
    expect(jumpTarget('scraper:job:123/a')).toBe('#queues/scraper/failed?job=123%2Fa');
    expect(parsePostId('0')).toBe('');
    expect(parsePostId('2147483648')).toBe('');
    expect(parsePostId('https://bitcointalk.org/index.php?topic=123.0')).toBe('');
  });
  test('keeps filters separate from IDs and restores pagination', () => {
    const base = routeParams('#users?query=a%2Fb&blocked=false&page=2');
    const path = routeWith('#users/-10', { page: 3 }, base);
    expect(parseHash(path)).toEqual({ tab: 'users', userId: '-10' });
    expect(routeParams(path).get('query')).toBe('a/b');
    expect(currentPage(routeParams(path))).toBe(3);
    expect(currentPage(base)).toBe(2);
    expect(currentPage(routeParams('#users?page=-4'))).toBe(1);
    expect(parseHash('#logs/checker?query=42').logService).toBe('checker');
    expect(parseHash('#queues/scraper/active?job=abc').jobState).toBe('active');
  });
  test('links an individual merit receipt to the correct evaluation', () => {
    const path = explainLink(
      { type: 'merit', telegram_id: '-10', metadata: { merit_id: 'abc' } },
      45,
    );
    expect(parseHash(path)).toEqual({
      tab: 'explain',
      postId: '45',
      explainMode: 'merit',
      explainUser: '-10',
    });
    expect(routeParams(path).get('meritId')).toBe('abc');
  });
  test('relative timestamps stay stable within a minute', () => {
    const now = Date.now();
    expect(fmtSince(now - 15000)).toBe('just now');
    expect(fmtSince(now - 80000)).toBe('1m ago');
    expect(fmtSince(now - 110000)).toBe('1m ago');
    expect(fmtSince(now - 8000000)).toBe('2h ago');
    expect(fmtSince('bad date')).toBe('—');
  });
});
