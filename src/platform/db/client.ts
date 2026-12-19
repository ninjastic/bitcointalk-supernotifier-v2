import 'dotenv/config';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';

import * as schema from './schema';

export interface DatabaseConfig {
  host: string | undefined;
  port: number;
  user: string | undefined;
  password: string | undefined;
  database: string | undefined;
}

export function getDatabaseConfig(): DatabaseConfig {
  return {
    host: process.env.POSTGRES_HOST,
    port: process.env.POSTGRES_PORT ? Number(process.env.POSTGRES_PORT) : 5432,
    user: process.env.POSTGRES_USER,
    password: process.env.POSTGRES_PASSWORD,
    database: process.env.POSTGRES_DB,
  };
}

export const pool = new Pool(getDatabaseConfig());

export const db = drizzle(pool, { schema });

export type Database = typeof db;

export async function connectDatabase(): Promise<Database> {
  await pool.query('SELECT 1');
  return db;
}

export async function closeDatabase(): Promise<void> {
  await pool.end();
}
