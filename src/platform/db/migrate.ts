import 'dotenv/config';
import path from 'node:path';
import { migrate } from 'drizzle-orm/node-postgres/migrator';

import { closeDatabase, connectDatabase, db } from './client';

export async function runMigrations(): Promise<void> {
  const migrationsFolder = path.resolve(process.cwd(), 'drizzle');
  await connectDatabase();
  try {
    await migrate(db, { migrationsFolder });
  } finally {
    await closeDatabase();
  }
}

if (require.main === module) {
  runMigrations()
    .then(() => {
      console.log('Drizzle migrations applied successfully.');
    })
    .catch((error) => {
      console.error('Failed to apply Drizzle migrations:', error);
      process.exit(1);
    });
}
