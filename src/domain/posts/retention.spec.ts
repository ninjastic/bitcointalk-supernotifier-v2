import { expect, test } from 'bun:test';
import { fingerprint, overrides } from './copy';
import { reconstruct } from './import-history';
import type { PostVersion } from '##/platform/db/types';

const original = { title: 'Red', content: 'Apple' };
const at = new Date('2026-01-01T22:00:00Z');
function edit(
  id: string,
  title: string | null,
  content: string | null,
  seconds: number,
): PostVersion {
  return {
    id,
    post_id: 1,
    new_title: title,
    new_content: content,
    deleted: false,
    checked: true,
    created_at: new Date(+at + 1000 * seconds),
    edit_date: null,
    updated_at: at,
  };
}

test('sparse fields retain clears, title-only changes and separate first and last observations', () => {
  const b = edit('b', 'Blue', null, 1);
  const c = edit('c', null, '', 2);
  const later = edit('later', null, 'Apple', 3);
  const fold = reconstruct(original, [b, c, later], []);
  expect(fold.distinct.size).toBe(2);
  expect(fold.latest).toEqual({ title: 'Blue', content: 'Apple' });
  expect(fold.seen).toEqual(later.created_at);
  expect([...fold.distinct.values()][0]).toMatchObject({ at: b.created_at, aliases: [1, 3] });
  expect([...fold.distinct.values()][1].copy.content).toBe('');
  expect(overrides(original, { title: 'Red', content: '' }, at, at)).toEqual({
    title: null,
    content: '',
  });
  expect(() => reconstruct(original, [b, { ...c, created_at: b.created_at }], [])).toThrow(
    'Ambiguous',
  );
});

test('rejects observations before publication and preserves encoded image paths', () => {
  expect(() =>
    reconstruct({ ...original, date: at }, [edit('early', null, 'Impossible', -1)], []),
  ).toThrow('Invalid time');
  const image = (path: string) => ({
    title: original.title,
    content:
      '<img class="userimg" src="https://ip.bitcointalk.org/?u=' +
      encodeURIComponent('https://example.org/' + path) +
      '">',
  });
  expect(fingerprint(image('a%2Fb'), at)).not.toEqual(fingerprint(image('a/b'), at));
});

test('proxy tokens and forum date rendering do not create new archive IDs', () => {
  const source = {
    title: 'A',
    content:
      '<div class="quoteheader"><b>Today</b> at 10:00</div><img class="userimg" src="https://ip.bitcointalk.org/?u=https%3A%2F%2Fexample.com%2Fa.jpg&amp;token=1">',
  };
  const rendered = {
    ...source,
    content: source.content
      .replace('<b>Today</b> at', 'January 01, 2026,')
      .replace('token=1', 'token=2'),
  };
  expect(fingerprint(source, at)).toBe(fingerprint(rendered, at));
  const titleChange = edit('title', 'B', null, 86400);
  const sameBody = edit('body', null, rendered.content, 86401);
  const fold = reconstruct({ ...source, created_at: at }, [titleChange, sameBody], []);
  expect(fold.distinct.size).toBe(1);
  expect(fold.receipts['version:title']).toBe(fingerprint({ ...source, title: 'B' }, at));
  expect(overrides(source, rendered, at, at)).toEqual({ title: null, content: null });
  expect(fingerprint(source, at)).not.toBe(fingerprint({ ...source, title: 'B' }, at));
});
