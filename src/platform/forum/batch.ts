import logger from '##/platform/logger';
import { uptimeApi } from './http';

export async function processScrapeBatch<Row, Result>(
  source: string,
  rows: Row[],
  processRow: (row: Row) => Promise<Result | undefined>,
  heartbeat?: string,
): Promise<Result[]> {
  if (!rows.length) throw new Error(`Missing recent ${source} on forum page`);
  const inserted: Result[] = [];
  let failed = false;
  for (const row of rows) {
    try {
      const result = await processRow(row);
      if (result !== undefined) inserted.push(result);
    } catch (error) {
      // Leave failed rows uncached so the next poll retries them.
      failed = true;
      logger.error({ error, source }, 'Failed to process forum row');
    }
  }

  if (!failed && heartbeat?.trim()) {
    void uptimeApi.get(heartbeat, { timeout: 3000 }).catch(() => {
      logger.warn({ source }, 'Scraper heartbeat failed');
    });
  }
  return inserted;
}
