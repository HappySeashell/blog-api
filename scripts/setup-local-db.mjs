import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';

const root = path.resolve(import.meta.dirname, '..');
const workspace = path.resolve(root, '..', '..');
const envPath = path.join(root, '.env.local');
const importPath = path.join(workspace, 'migration', 'momentide', 'artifacts', 'momentide-import.json');
const reportPath = path.join(workspace, 'migration', 'momentide', 'artifacts', 'database-import-report.json');
const schemaPath = path.join(root, 'sql', 'schema.sql');

function loadEnv(file) {
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([^#=\s]+)\s*=\s*(.*)$/);
    if (match) process.env[match[1]] = match[2].trim();
  }
}

function connectionOptions() {
  return {
    host: process.env.PG_HOST,
    port: Number(process.env.PG_PORT),
    database: process.env.PG_DB,
    user: process.env.PG_USER,
    password: process.env.PG_PASSWORD,
    ssl: process.env.PG_SSL === 'false' ? false : { rejectUnauthorized: false }
  };
}

async function walineSnapshot(client) {
  const found = await client.query(
    `select tablename from pg_catalog.pg_tables
     where schemaname='public' and tablename like 'wl\\_%' escape '\\'
     order by tablename`
  );
  const snapshot = {};
  for (const { tablename } of found.rows) {
    if (!/^wl_[a-z0-9_]+$/i.test(tablename)) throw new Error('Unexpected Waline table name');
    const identifier = `"${tablename}"`;
    const rows = await client.query(
      `select count(*)::int as count,
              md5(coalesce(string_agg(row_text, '|' order by row_text), '')) as data_hash
       from (select row_to_json(t)::text as row_text from public.${identifier} t) rows`
    );
    const columns = await client.query(
      `select column_name, data_type, is_nullable, coalesce(column_default, '') as column_default
       from information_schema.columns
       where table_schema='public' and table_name=$1
       order by ordinal_position`,
      [tablename]
    );
    snapshot[tablename] = {
      count: rows.rows[0].count,
      dataHash: rows.rows[0].data_hash,
      schema: columns.rows
    };
  }
  return snapshot;
}

loadEnv(envPath);
const migration = JSON.parse(fs.readFileSync(importPath, 'utf8'));
const schema = fs.readFileSync(schemaPath, 'utf8');
const pool = new pg.Pool({ ...connectionOptions(), max: 2 });
const client = await pool.connect();

let before;
try {
  before = await walineSnapshot(client);
  await client.query('begin');
  await client.query(schema);

  for (const talk of migration.talks) {
    await client.query(
      `insert into momentide_talks(object_id,data,created_at,updated_at)
       values($1,$2::jsonb,$3,$4)
       on conflict(object_id) do update set
         data=excluded.data,created_at=excluded.created_at,updated_at=excluded.updated_at`,
      [talk.objectId, JSON.stringify(talk.attributes), talk.createdAt, talk.updatedAt]
    );
  }

  let orphans = 0;
  for (const comment of migration.comments) {
    const atId = String(comment.attributes.atId || '');
    const parent = await client.query('select 1 from momentide_talks where object_id=$1', [atId]);
    if (!parent.rowCount) {
      orphans += 1;
      continue;
    }
    await client.query(
      `insert into momentide_comments(object_id,talk_object_id,data,created_at,updated_at)
       values($1,$2,$3::jsonb,$4,$5)
       on conflict(object_id) do update set
         talk_object_id=excluded.talk_object_id,data=excluded.data,
         created_at=excluded.created_at,updated_at=excluded.updated_at`,
      [comment.objectId, atId, JSON.stringify(comment.attributes), comment.createdAt, comment.updatedAt]
    );
  }
  if (orphans) throw new Error(`Migration contains ${orphans} orphan comments`);

  const counts = await client.query(
    `select
       (select count(*)::int from momentide_talks) as talks,
       (select count(*)::int from momentide_comments) as comments,
       (select count(*)::int from momentide_comments c left join momentide_talks t
        on t.object_id=c.talk_object_id where t.object_id is null) as orphans`
  );
  if (counts.rows[0].talks !== migration.talks.length ||
      counts.rows[0].comments !== migration.comments.length ||
      counts.rows[0].orphans !== 0) {
    throw new Error(`Count verification failed: ${JSON.stringify(counts.rows[0])}`);
  }
  await client.query('commit');

  const after = await walineSnapshot(client);
  const walineUnchanged = JSON.stringify(before) === JSON.stringify(after);
  if (!walineUnchanged) throw new Error('Waline baseline changed during Momentide import');

  const setup = await client.query('select setup_locked, completed_at from momentide_setup_state where singleton=true');
  const report = {
    generatedAt: new Date().toISOString(),
    imported: counts.rows[0],
    walineUnchanged,
    walineTables: Object.fromEntries(Object.entries(after).map(([name, value]) => [name, { count: value.count }])),
    setupLocked: setup.rows[0]?.setup_locked === true,
    administratorCreated: false
  };
  fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  await client.query('rollback').catch(() => {});
  console.error(JSON.stringify({ success: false, code: error?.code ?? 'UNKNOWN', message: String(error?.message ?? error) }, null, 2));
  process.exitCode = 1;
} finally {
  client.release();
  await pool.end();
}
