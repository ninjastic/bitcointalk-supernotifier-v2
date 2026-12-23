import { expect, test } from 'bun:test';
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
