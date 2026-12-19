import { customType } from 'drizzle-orm/pg-core';

export const bigintString = customType<{ data: string; driverData: string }>({
  dataType() {
    return 'bigint';
  },
  fromDriver(value: string): string {
    return String(value);
  },
  toDriver(value: string): string {
    return String(value);
  },
});
