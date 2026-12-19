import { sql, type SQLWrapper } from 'drizzle-orm';

// Legacy cursors contain only a timestamp. Replay their boundary once to
// include any rows previously skipped by a batch ending in the middle of a tie.
export function afterCursor(
  time: SQLWrapper,
  id: SQLWrapper,
  last: string,
  lastId?: string | number,
  zoned = false,
) {
  const stamp = zoned ? sql`${last}::timestamptz` : sql`${last}::timestamp`;
  return lastId === undefined
    ? sql`${time} >= ${stamp}`
    : sql`(${time},${id}) > (${stamp},${lastId})`;
}
