import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Pool } from 'pg';

interface JournalEntry {
  idx: number;
  version: string;
  when: number;
  tag: string;
  breakpoints: boolean;
}

interface Journal {
  version: string;
  dialect: string;
  entries: JournalEntry[];
}

async function validateLegacySchema(pool: Pool, migrationsFolder: string) {
  const snapshot = JSON.parse(
    fs.readFileSync(path.join(migrationsFolder, 'meta', '0000_snapshot.json'), 'utf8'),
  ) as {
    tables: Record<string, { name: string; columns: Record<string, { name: string }> }>;
    enums: Record<string, { name: string; values: string[] }>;
  };
  const columns = await pool.query<{ field: string }>(`
    SELECT table_name || '.' || column_name AS field
    FROM information_schema.columns WHERE table_schema='public'`);
  const present = new Set(columns.rows.map((row) => row.field));
  // Migration 0001 adds these two columns to TypeORM installations.
  const optional = new Set(['users.enable_legacy_notifications', 'advanced_match_boards.name']);
  const missing = Object.values(snapshot.tables).flatMap((table) =>
    Object.values(table.columns)
      .map((column) => `${table.name}.${column.name}`)
      .filter((field) => !optional.has(field) && !present.has(field)),
  );
  const labels = await pool.query<{ label: string }>(`
    SELECT t.typname || '.' || e.enumlabel AS label FROM pg_enum e JOIN pg_type t ON t.oid=e.enumtypid
    WHERE t.typnamespace='public'::regnamespace`);
  const available = new Set(labels.rows.map((row) => row.label));
  for (const item of Object.values(snapshot.enums)) {
    for (const value of item.values) {
      if (!available.has(`${item.name}.${value}`)) missing.push(`${item.name}.${value}`);
    }
  }
  if (missing.length)
    throw new Error(
      `Incomplete legacy schema. Missing ${missing.slice(0, 8).join(', ')}. Use db:migrate directly for an empty database.`,
    );
}

async function main(): Promise<void> {
  const dryRun = process.argv.includes('--dry-run');
  const migrationsFolder = path.resolve(process.cwd(), 'drizzle');
  const journalPath = path.join(migrationsFolder, 'meta', '_journal.json');

  if (!fs.existsSync(journalPath)) {
    throw new Error(`Missing Drizzle journal at ${journalPath}`);
  }

  const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8')) as Journal;
  const baseline = journal.entries[0];

  if (!baseline) {
    throw new Error('No entries found in Drizzle journal');
  }

  const sqlPath = path.join(migrationsFolder, `${baseline.tag}.sql`);
  const sqlContent = fs.readFileSync(sqlPath, 'utf8');
  const hash = crypto.createHash('sha256').update(sqlContent).digest('hex');

  const pool = new Pool({
    host: process.env.POSTGRES_HOST,
    port: process.env.POSTGRES_PORT ? Number(process.env.POSTGRES_PORT) : 5432,
    user: process.env.POSTGRES_USER,
    password: process.env.POSTGRES_PASSWORD,
    database: process.env.POSTGRES_DB,
  });

  try {
    const tableCheck = await pool.query<{ exists: boolean }>(
      `SELECT EXISTS (
        SELECT 1
        FROM information_schema.tables
        WHERE table_schema = 'drizzle'
          AND table_name = '__drizzle_migrations'
      ) AS exists`,
    );

    const tableExists = Boolean(tableCheck.rows[0]?.exists);
    let alreadyRecorded = false;

    if (tableExists) {
      const existing = await pool.query<{ id: number }>(
        'SELECT id FROM drizzle.__drizzle_migrations WHERE created_at = $1 LIMIT 1',
        [baseline.when],
      );
      alreadyRecorded = existing.rows.length > 0;
    }

    if (!alreadyRecorded) {
      if (
        tableExists &&
        (await pool.query('SELECT 1 FROM drizzle.__drizzle_migrations LIMIT 1')).rows.length
      ) {
        throw new Error('Unexpected Drizzle migration history without the baseline');
      }
      await validateLegacySchema(pool, migrationsFolder);
    }
    if (dryRun) {
      console.log(
        JSON.stringify(
          {
            dryRun: true,
            tag: baseline.tag,
            created_at: baseline.when,
            hash,
            migrationsTableExists: tableExists,
            alreadyRecorded,
            action: alreadyRecorded ? 'none' : 'would_insert_baseline',
          },
          null,
          2,
        ),
      );
      return;
    }

    await pool.query('CREATE SCHEMA IF NOT EXISTS "drizzle"');
    await pool.query(
      `CREATE TABLE IF NOT EXISTS "drizzle"."__drizzle_migrations" (
        id SERIAL PRIMARY KEY,
        hash text NOT NULL,
        created_at bigint
      )`,
    );

    if (alreadyRecorded) {
      console.log(`Baseline ${baseline.tag} is already recorded.`);
      return;
    }

    await pool.query(
      'INSERT INTO "drizzle"."__drizzle_migrations" ("hash", "created_at") VALUES ($1, $2)',
      [hash, baseline.when],
    );
    console.log(`Recorded baseline ${baseline.tag} (${hash}, created_at=${baseline.when}).`);
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  console.error('drizzle-baseline failed:', error);
  process.exit(1);
});
