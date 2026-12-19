import { describe, expect, test } from 'bun:test';

import { getNextPostChangeCheck } from './versions';

describe('getNextPostChangeCheck', () => {
  test('resolves to undefined without needing any cache provider', async () => {
    await expect(getNextPostChangeCheck({ post_id: 123 })).resolves.toBeUndefined();
    await expect(getNextPostChangeCheck({ post_id: Number.NaN })).resolves.toBeUndefined();
  });
});
