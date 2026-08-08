import pg from 'pg';
import type { Queryable } from './types.js';

let sharedPool: pg.Pool | undefined;

export function getDatabase(env: NodeJS.ProcessEnv = process.env): Queryable {
  if (!sharedPool) {
    const required = ['PG_HOST', 'PG_PORT', 'PG_DB', 'PG_USER', 'PG_PASSWORD'] as const;
    for (const key of required) if (!env[key]) throw new Error(`Missing environment variable ${key}`);
    sharedPool = new pg.Pool({
      host: env.PG_HOST,
      port: Number(env.PG_PORT),
      database: env.PG_DB,
      user: env.PG_USER,
      password: env.PG_PASSWORD,
      ssl: env.PG_SSL === 'false' ? false : { rejectUnauthorized: false },
      max: 5,
      idleTimeoutMillis: 10_000
    });
  }
  return sharedPool;
}

