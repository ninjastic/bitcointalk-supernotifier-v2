import { expect, test } from 'bun:test';
import { processScrapeBatch } from './batch';
import { uptimeApi } from './http';

const processRow = async (row: number) => {
  if (!row) throw new Error('Malformed row');
  return row;
};

test('heartbeats only follow a complete poll and a rejected heartbeat never stops polling', async () => {
  const original = uptimeApi.defaults.adapter;
  const timeouts: number[] = [];
  uptimeApi.defaults.adapter = async (config) => {
    timeouts.push(config.timeout!);
    throw new Error(timeouts.length === 1 ? 'HTTP 500' : 'timeout');
  };
  try {
    await expect(processScrapeBatch('test', [], processRow, '/test')).rejects.toThrow(/Missing/);
    expect(await processScrapeBatch('test', [1, 0, 2], processRow, '/test')).toEqual([1, 2]);
    await processScrapeBatch('test', [1], processRow);
    expect(timeouts).toEqual([]);
    for (let i = 0; i < 2; i++) {
      expect(await processScrapeBatch('test', [1], processRow, '/test')).toEqual([1]);
      await Bun.sleep(0);
    }
    expect(timeouts).toEqual([3000, 3000]);
  } finally {
    uptimeApi.defaults.adapter = original;
  }
});
