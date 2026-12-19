import { sql, type SQLWrapper } from 'drizzle-orm';

export function appendRecipient(column: SQLWrapper, telegramId: string) {
  return sql`CASE WHEN ${telegramId}::bigint = ANY(${column}) THEN ${column}
    ELSE array_append(${column}, ${telegramId}::bigint) END`;
}
