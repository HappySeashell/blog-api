import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';

const root = path.resolve(import.meta.dirname, '..');
const envPath = path.join(root, '.env.local');

function loadEnv(file) {
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([^#=\s]+)\s*=\s*(.*)$/);
    if (match) process.env[match[1]] = match[2].trim();
  }
}

loadEnv(envPath);

const client = new pg.Client({
  host: process.env.PG_HOST,
  port: Number(process.env.PG_PORT),
  database: process.env.PG_DB,
  user: process.env.PG_USER,
  password: process.env.PG_PASSWORD,
  ssl: process.env.PG_SSL === 'false' ? false : { rejectUnauthorized: false }
});

try {
  await client.connect();
  const connection = await client.query(
    'select current_database() as database, current_user as username, current_setting(\'server_version\') as version'
  );
  const tables = await client.query(
    `select tablename from pg_catalog.pg_tables
     where schemaname = 'public' and (
       tablename like 'wl\\_%' escape '\\'
       or tablename like 'momentide\\_%' escape '\\'
       or tablename like 'blog\\_%' escape '\\'
       or tablename like 'nikki\\_%' escape '\\'
     )
     order by tablename`
  );
  console.log(JSON.stringify({
    connected: true,
    database: connection.rows[0].database,
    username: connection.rows[0].username,
    postgresVersion: connection.rows[0].version,
    relevantTables: tables.rows.map(row => row.tablename)
  }, null, 2));
} catch (error) {
  console.error(JSON.stringify({
    connected: false,
    code: error?.code ?? 'UNKNOWN',
    message: String(error?.message ?? error).replace(/password=[^\s]+/gi, 'password=***')
  }, null, 2));
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
