import { expect, jest, test } from 'bun:test';
import * as fs from 'node:fs';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createSponsorPicker } from './sponsors';

test('reloads sponsor lists without interrupting per-recipient rotation', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sponsors-'));
  try {
    const file = join(dir, 'sponsors.json');
    let time = 0;
    const pick = createSponsorPicker(file, () => time);
    expect(pick('telegram', '1')).toBe('');
    expect(pick('simplex', 1)).toBe('');

    writeFileSync(file, JSON.stringify({ telegram: [' A ', 'B'], simplex: ['C'] }));
    expect(pick('telegram', '1')).toBe('');
    time += 5000;
    expect(pick('telegram', '1')).toBe('A');
    expect(pick('telegram', '2')).toBe('A');
    expect(pick('telegram', '1')).toBe('B');
    expect(pick('simplex', 1)).toBe('C');

    for (const invalid of ['{', '{"telegram":[],"simplex":[" "]}']) {
      writeFileSync(file, invalid);
      time += 5000;
      expect(pick('simplex', 1)).toBe('C');
    }

    writeFileSync(file, JSON.stringify({ telegram: ['D'], simplex: [] }));
    time += 5000;
    expect(pick('simplex', 1)).toBe('');
    expect(pick('telegram', '1')).toBe('D');

    rmSync(file);
    time += 5000;
    expect(pick('telegram', '1')).toBe('');
    expect(pick('simplex', 1)).toBe('');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('skips re-reading sponsors file when mtimeMs and size are unchanged', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sponsors-mtime-'));
  const readSpy = jest.spyOn(fs, 'readFileSync');
  try {
    const file = join(dir, 'sponsors.json');
    let time = 0;
    writeFileSync(file, JSON.stringify({ telegram: ['A'], simplex: [] }));
    const pick = createSponsorPicker(file, () => time);

    expect(pick('telegram', '1')).toBe('A');
    expect(readSpy).toHaveBeenCalledTimes(1);

    time += 5000;
    expect(pick('telegram', '1')).toBe('A');
    expect(readSpy).toHaveBeenCalledTimes(1);

    writeFileSync(file, JSON.stringify({ telegram: ['AB'], simplex: [] }));
    time += 5000;
    expect(pick('telegram', '1')).toBe('AB');
    expect(readSpy).toHaveBeenCalledTimes(2);
  } finally {
    readSpy.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  }
});
