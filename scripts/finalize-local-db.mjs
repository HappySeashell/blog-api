import { createHash, pbkdf2Sync, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';

const root = path.resolve(import.meta.dirname, '..');
const workspace = path.resolve(root, '..', '..');
const envPath = path.join(root, '.env.local');
const reportPath = path.join(workspace, 'migration', 'momentide', 'artifacts', 'database-import-report.json');
const ITERATIONS = 310_000;

function loadEnv(file) {
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([^#=\s]+)\s*=\s*(.*)$/);
    if (match) process.env[match[1]] = match[2].trim();
  }
}

function passwordHash(password, salt) {
  return pbkdf2Sync(password, Buffer.from(salt, 'base64url'), ITERATIONS, 32, 'sha256').toString('base64url');
}

function tokenHash(token) {
  return createHash('sha256').update(token).digest('hex');
}

function equalBase64Url(left, right) {
  const a = Buffer.from(left, 'base64url');
  const b = Buffer.from(right, 'base64url');
  return a.length === b.length && timingSafeEqual(a, b);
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
    const result = await client.query(
      `select count(*)::int as count,
              md5(coalesce(string_agg(row_text, '|' order by row_text), '')) as data_hash
       from (select row_to_json(t)::text as row_text from public.${identifier} t) rows`
    );
    snapshot[tablename] = result.rows[0];
  }
  return snapshot;
}

loadEnv(envPath);
const username = process.env.MOMENTIDE_ADMIN_USERNAME || '';
const password = process.env.MOMENTIDE_ADMIN_PASSWORD || '';
if (!/^[A-Za-z0-9_.-]{3,32}$/.test(username)) throw new Error('Administrator username does not meet requirements');
if (password.length < 12 || password.length > 128) throw new Error('Administrator password does not meet requirements');

const pool = new pg.Pool({
  host: process.env.PG_HOST,
  port: Number(process.env.PG_PORT),
  database: process.env.PG_DB,
  user: process.env.PG_USER,
  password: process.env.PG_PASSWORD,
  ssl: process.env.PG_SSL === 'false' ? false : { rejectUnauthorized: false },
  max: 2
});
const client = await pool.connect();

try {
  const walineBefore = await walineSnapshot(client);
  await client.query('begin');
  const setup = await client.query('select setup_locked from momentide_setup_state where singleton=true for update');
  if (!setup.rowCount) throw new Error('Momentide schema is not initialized');
  if (setup.rows[0].setup_locked) throw new Error('Momentide setup is already locked');

  const salt = randomBytes(16).toString('base64url');
  const hash = passwordHash(password, salt);
  const inserted = await client.query(
    `insert into momentide_users(username,password_hash,password_salt,attributes)
     values($1,$2,$3,'{}'::jsonb)
     on conflict(username) do update set
       password_hash=excluded.password_hash,password_salt=excluded.password_salt,updated_at=now()
     returning id,password_hash,password_salt`,
    [username, hash, salt]
  );
  const user = inserted.rows[0];
  if (!equalBase64Url(passwordHash(password, user.password_salt), user.password_hash)) {
    throw new Error('Password verification failed');
  }

  const sessionToken = randomBytes(32).toString('base64url');
  const session = await client.query(
    `insert into momentide_sessions(user_id,token_hash,expires_at)
     values($1,$2,now()+interval '7 days') returning id`,
    [user.id, tokenHash(sessionToken)]
  );
  const active = await client.query(
    `select 1 from momentide_sessions where id=$1 and token_hash=$2
     and revoked_at is null and expires_at>now()`,
    [session.rows[0].id, tokenHash(sessionToken)]
  );
  if (!active.rowCount) throw new Error('Session verification failed');
  await client.query('update momentide_sessions set revoked_at=now() where id=$1', [session.rows[0].id]);
  const revoked = await client.query(
    `select 1 from momentide_sessions where id=$1 and revoked_at is null and expires_at>now()`,
    [session.rows[0].id]
  );
  if (revoked.rowCount) throw new Error('Session revocation failed');
  await client.query('delete from momentide_sessions where id=$1', [session.rows[0].id]);

  const counts = await client.query(
    `select
       (select count(*)::int from momentide_talks) as talks,
       (select count(*)::int from momentide_comments) as comments,
       (select count(*)::int from momentide_users) as administrators,
       (select count(*)::int from momentide_comments c left join momentide_talks t
        on t.object_id=c.talk_object_id where t.object_id is null) as orphans`
  );
  const verified = counts.rows[0];
  if (verified.talks !== 10 || verified.comments !== 2 || verified.administrators !== 1 || verified.orphans !== 0) {
    throw new Error(`Final count verification failed: ${JSON.stringify(verified)}`);
  }

  await client.query('update momentide_setup_state set setup_locked=true,completed_at=now() where singleton=true');
  await client.query('commit');

  const walineAfter = await walineSnapshot(client);
  if (JSON.stringify(walineBefore) !== JSON.stringify(walineAfter)) throw new Error('Waline data changed during finalization');

  const security = await client.query(
    `select c.relname as table_name, c.relrowsecurity as rls_enabled,
            has_table_privilege('anon', format('public.%I',c.relname), 'select,insert,update,delete') as anon_access,
            has_table_privilege('authenticated', format('public.%I',c.relname), 'select,insert,update,delete') as authenticated_access
     from pg_class c join pg_namespace n on n.oid=c.relnamespace
     where n.nspname='public' and c.relkind='r' and c.relname like 'momentide\\_%' escape '\\'
     order by c.relname`
  );
  if (security.rows.some(row => !row.rls_enabled || row.anon_access || row.authenticated_access)) {
    throw new Error('RLS or direct table privilege verification failed');
  }
  const locked = await client.query('select setup_locked from momentide_setup_state where singleton=true');
  if (locked.rows[0]?.setup_locked !== true) throw new Error('Setup lock verification failed');

  const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
  report.finalizedAt = new Date().toISOString();
  report.setupLocked = true;
  report.administratorCreated = true;
  report.authenticationVerified = true;
  report.sessionRevocationVerified = true;
  report.walineUnchangedAfterFinalization = true;
  report.security = { rlsEnabled: true, directAnonAccess: false, directAuthenticatedAccess: false };
  fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);

  const original = fs.readFileSync(envPath, 'utf8');
  const cleaned = original
    .split(/\r?\n/)
    .filter(line => !/^\s*MOMENTIDE_ADMIN_PASSWORD\s*=/.test(line))
    .join('\n')
    .replace(/\n*$/, '\n');
  fs.writeFileSync(envPath, cleaned);

  console.log(JSON.stringify({
    finalized: true,
    talks: verified.talks,
    comments: verified.comments,
    administrators: verified.administrators,
    orphans: verified.orphans,
    setupLocked: true,
    authenticationVerified: true,
    sessionRevocationVerified: true,
    walineUnchanged: true,
    rlsVerified: true,
    directClientAccessRevoked: true,
    plaintextAdminPasswordRemoved: true
  }, null, 2));
} catch (error) {
  await client.query('rollback').catch(() => {});
  console.error(JSON.stringify({ success: false, code: error?.code ?? 'UNKNOWN', message: String(error?.message ?? error) }, null, 2));
  process.exitCode = 1;
} finally {
  client.release();
  await pool.end();
}
