import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';

const root = path.resolve(import.meta.dirname, '..');
const workspace = path.resolve(root, '..', '..');
const envPath = path.join(root, '.env.local');
const sqlPath = path.join(root, 'sql', 'migrations', '002_blog_api_nikki.sql');
const payloadPath = path.join(workspace, 'migration', 'nikki', 'artifacts', 'nikki-import.json');
const dryRun = process.argv.includes('--dry-run');
const reportPath = path.join(
  workspace, 'migration', 'nikki', 'artifacts',
  dryRun ? 'nikki-db-dry-run-report.json' : 'nikki-db-migration-report.json'
);

function loadEnv(file) {
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([^#=\s]+)\s*=\s*(.*)$/);
    if (match) process.env[match[1]] = match[2].trim();
  }
}

function quoteIdentifier(value) {
  return `"${String(value).replaceAll('"', '""')}"`;
}

async function tableExists(client, table) {
  const result = await client.query('select to_regclass($1) is not null as exists', [`public.${table}`]);
  return result.rows[0].exists;
}

async function fingerprint(client, table) {
  if (!await tableExists(client, table)) return null;
  const name = quoteIdentifier(table);
  const result = await client.query(
    `select count(*)::integer as count,
            coalesce(md5(string_agg(row_hash,'' order by row_hash)),md5('')) as hash
     from (select md5(row_to_json(t)::text) as row_hash from ${name} t) rows`
  );
  return result.rows[0];
}

async function protectedFingerprints(client) {
  const tables = await client.query(
    `select tablename from pg_catalog.pg_tables
     where schemaname='public' and (
       tablename like 'wl\\_%' escape '\\'
       or tablename in ('momentide_talks','momentide_comments','momentide_comment_rate_limits')
     ) order by tablename`
  );
  const result = {};
  for (const { tablename } of tables.rows) result[tablename] = await fingerprint(client, tablename);
  return result;
}

function assertSame(label, before, after) {
  if (JSON.stringify(before) !== JSON.stringify(after)) {
    throw new Error(`${label} changed unexpectedly; transaction will be rolled back`);
  }
}

loadEnv(envPath);
const migrationSql = fs.readFileSync(sqlPath, 'utf8');
const payload = JSON.parse(fs.readFileSync(payloadPath, 'utf8'));
if (payload.formatVersion !== 1 || !Array.isArray(payload.items) || !Array.isArray(payload.taxonomy)) {
  throw new Error('Unsupported or malformed Nikki payload');
}
if (payload.items.length !== 19_381) throw new Error(`Expected 19381 items, found ${payload.items.length}`);

const calculatedContentHash = crypto.createHash('sha256')
  .update(JSON.stringify(payload.items, Object.keys(payload.items[0] || {}).sort()))
  .digest('hex');
const migrationChecksum = crypto.createHash('sha256').update(migrationSql).digest('hex');
const client = new pg.Client({
  host: process.env.PG_HOST,
  port: Number(process.env.PG_PORT),
  database: process.env.PG_DB,
  user: process.env.PG_USER,
  password: process.env.PG_PASSWORD,
  ssl: process.env.PG_SSL === 'false' ? false : { rejectUnauthorized: false }
});

const startedAt = new Date().toISOString();
try {
  await client.connect();
  await client.query('begin');
  const protectedBefore = await protectedFingerprints(client);
  const oldAdmins = await fingerprint(client, 'momentide_users');
  const oldSessions = await fingerprint(client, 'momentide_sessions');

  await client.query(migrationSql);
  const previous = await client.query('select checksum from blog_schema_migrations where version=$1', ['002_blog_api_nikki']);
  if (previous.rows[0] && previous.rows[0].checksum !== migrationChecksum) {
    throw new Error('Migration 002 was previously applied with a different checksum');
  }

  const batchSize = 500;
  for (let offset = 0; offset < payload.items.length; offset += batchSize) {
    const batch = payload.items.slice(offset, offset + batchSize);
    await client.query(
      `insert into nikki_items(
         legacy_object_id,item,wardrobe_item,name,category,suit,source,star,gesture,
         types,styles,elements,colors,remark,legacy_created_at,legacy_updated_at
       )
       select x.legacy_object_id,x.item,x.wardrobe_item,x.name,x.category,x.suit,x.source,x.star,x.gesture,
              x.types,x.styles,x.elements,x.colors,x.remark,x.legacy_created_at,x.legacy_updated_at
       from jsonb_to_recordset($1::jsonb) as x(
         legacy_object_id text,item integer,wardrobe_item integer,name text,category text,suit text,source text,
         star smallint,gesture boolean,types text[],styles text[],elements text[],colors text[],remark text,
         legacy_created_at timestamptz,legacy_updated_at timestamptz
       )
       on conflict(legacy_object_id) do update set
         item=excluded.item,wardrobe_item=excluded.wardrobe_item,name=excluded.name,category=excluded.category,
         suit=excluded.suit,source=excluded.source,star=excluded.star,gesture=excluded.gesture,
         types=excluded.types,styles=excluded.styles,elements=excluded.elements,colors=excluded.colors,
         remark=excluded.remark,legacy_created_at=excluded.legacy_created_at,legacy_updated_at=excluded.legacy_updated_at`,
      [JSON.stringify(batch.map(item => ({
        legacy_object_id: item.legacyObjectId, item: item.item, wardrobe_item: item.wardrobeItem,
        name: item.name, category: item.category, suit: item.suit, source: item.source, star: item.star,
        gesture: item.gesture, types: item.types, styles: item.styles, elements: item.elements,
        colors: item.colors, remark: item.remark, legacy_created_at: item.legacyCreatedAt,
        legacy_updated_at: item.legacyUpdatedAt
      })))]
    );
  }

  await client.query(
    `insert into nikki_taxonomy(kind,value,sort_order,source,flagged,active)
     select x.kind,x.value,x.sort_order,x.source,x.flagged,true
     from jsonb_to_recordset($1::jsonb) as x(kind text,value text,sort_order integer,source text,flagged boolean)
     on conflict(kind,value) do update set
       sort_order=excluded.sort_order,active=true,
       source=case when nikki_taxonomy.source='admin' then 'admin' else excluded.source end,
       flagged=nikki_taxonomy.flagged or excluded.flagged`,
    [JSON.stringify(payload.taxonomy.map(entry => ({
      kind: entry.kind, value: entry.value, sort_order: entry.sortOrder, source: entry.source, flagged: entry.flagged
    })))]
  );
  await client.query(`select setval(pg_get_serial_sequence('nikki_items','item'),(select max(item) from nikki_items),true)`);
  await client.query(
    `insert into blog_schema_migrations(version,checksum) values($1,$2)
     on conflict(version) do nothing`, ['002_blog_api_nikki', migrationChecksum]
  );

  const verification = await client.query(
    `select count(*)::integer as items,
            count(distinct legacy_object_id)::integer as legacy_ids,
            count(distinct item)::integer as item_numbers,
            min(item)::integer as min_item,max(item)::integer as max_item,
            count(*) filter(where deleted_at is not null)::integer as deleted
     from nikki_items where legacy_object_id is not null`
  );
  const metrics = verification.rows[0];
  if (metrics.items !== 19_381 || metrics.legacy_ids !== 19_381 || metrics.item_numbers !== 19_381 || metrics.min_item !== 0 || metrics.max_item !== 19_380 || metrics.deleted !== 0) {
    throw new Error(`Nikki verification failed: ${JSON.stringify(metrics)}`);
  }
  const taxonomy = await client.query('select count(*)::integer as total,count(*) filter(where flagged)::integer as flagged from nikki_taxonomy');
  const protectedAfter = await protectedFingerprints(client);
  assertSame('Waline/Momentide protected data', protectedBefore, protectedAfter);
  if (oldAdmins) assertSame('administrator data', oldAdmins, await fingerprint(client, 'blog_admins'));
  if (oldSessions) assertSame('session data', oldSessions, await fingerprint(client, 'blog_sessions'));

  if (dryRun) await client.query('rollback');
  else await client.query('commit');
  const report = {
    mode: dryRun ? 'dry-run-rolled-back' : 'committed',
    startedAt,
    completedAt: new Date().toISOString(),
    sourceContentSha256: payload.contentSha256,
    localDiagnosticHash: calculatedContentHash,
    migrationChecksum,
    verification: metrics,
    taxonomy: taxonomy.rows[0],
    protectedTables: protectedAfter
  };
  fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  await client.query('rollback').catch(() => {});
  console.error(JSON.stringify({ migrated: false, message: String(error?.message || error).replace(/password=[^\s]+/gi, 'password=***') }, null, 2));
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
