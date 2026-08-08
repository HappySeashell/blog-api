import { randomUUID } from 'node:crypto';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { createPassword, createSession, sessionUser, tokenHash, verifyPassword } from './auth.js';
import { loadConfig, type Config } from './config.js';
import { getDatabase } from './db.js';
import { apiRecord, type StoredRow, validateComment, validateTalk } from './records.js';
import { SCHEMA_SQL } from './schema.js';
import { cleanAttributes, clientIp, hashIp, objectId, verifyTurnstile } from './security.js';
import type { Handler, Queryable, SessionUser } from './types.js';

interface AppDependencies {
  db?: Queryable;
  config?: Config;
  fetcher?: typeof fetch;
}

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

function send(res: VercelResponse, status: number, body: unknown): void {
  res.status(status).json(body);
}

function header(req: VercelRequest, name: string): string | undefined {
  const value = req.headers[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}

function requestPath(req: VercelRequest): string[] {
  const path = req.query.path;
  if (Array.isArray(path)) return path.flatMap(part => part.split('/')).filter(Boolean);
  if (typeof path === 'string') return path.split('/').filter(Boolean);
  const url = new URL(req.url || '/api', 'http://local');
  return url.pathname.replace(/^\/api\/?/, '').split('/').filter(Boolean);
}

function bodyObject(req: VercelRequest, limit: number): Record<string, unknown> {
  const raw = typeof req.body === 'string' ? req.body : JSON.stringify(req.body ?? {});
  if (Buffer.byteLength(raw, 'utf8') > limit) throw new HttpError(413, 'Request body too large');
  try {
    const parsed = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body ?? {});
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
    return parsed as Record<string, unknown>;
  } catch {
    throw new HttpError(400, 'Invalid JSON body');
  }
}

function setupAuthorized(req: VercelRequest, config: Config): void {
  const supplied = header(req, 'x-momentide-setup');
  if (!config.setupToken || supplied !== config.setupToken) throw new HttpError(401, 'Invalid setup token');
}

async function isSetupLocked(db: Queryable): Promise<boolean> {
  try {
    const result = await db.query<{ setup_locked: boolean }>('select setup_locked from momentide_setup_state where singleton=true');
    return result.rows[0]?.setup_locked === true;
  } catch (error) {
    if ((error as { code?: string }).code === '42P01') return false;
    throw error;
  }
}

async function setupStatus(db: Queryable): Promise<{ initialized: boolean; locked: boolean }> {
  try {
    const result = await db.query<{ setup_locked: boolean }>('select setup_locked from momentide_setup_state where singleton=true');
    return { initialized: true, locked: result.rows[0]?.setup_locked === true };
  } catch (error) {
    if ((error as { code?: string }).code === '42P01') return { initialized: false, locked: false };
    throw error;
  }
}

async function requireSetupOpen(db: Queryable): Promise<void> {
  if (await isSetupLocked(db)) throw new HttpError(410, 'Setup is permanently locked');
}

async function currentUser(req: VercelRequest, db: Queryable): Promise<SessionUser | null> {
  return sessionUser(db, header(req, 'x-lc-session'));
}

async function requireAdmin(req: VercelRequest, db: Queryable): Promise<SessionUser> {
  const user = await currentUser(req, db);
  if (!user) throw new HttpError(401, 'Administrator session required');
  return user;
}

function loginUser(user: SessionUser, sessionToken: string): Record<string, unknown> {
  return {
    objectId: user.id,
    username: user.username,
    sessionToken,
    attributes: { ...user.attributes, username: user.username }
  };
}

const classConfig = {
  shuoshuo: { table: 'momentide_talks', allowed: new Set(['objectId', 'createdAt', 'updatedAt', 'isPinned', 'authorId', 'authorName']) },
  atComment: { table: 'momentide_comments', allowed: new Set(['objectId', 'createdAt', 'updatedAt', 'atId', 'nick', 'authorId']) }
} as const;

function parseInteger(value: string | string[] | undefined, fallback: number, minimum: number, maximum: number): number {
  const raw = Array.isArray(value) ? value[0] : value;
  const parsed = raw === undefined ? fallback : Number(raw);
  if (!Number.isInteger(parsed) || parsed < minimum || parsed > maximum) throw new HttpError(400, 'Invalid pagination value');
  return parsed;
}

function queryString(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

async function listRecords(req: VercelRequest, res: VercelResponse, db: Queryable, className: keyof typeof classConfig): Promise<void> {
  const info = classConfig[className];
  const limit = parseInteger(req.query.limit, 100, 1, 1000);
  const skip = parseInteger(req.query.skip, 0, 0, 1_000_000);
  const values: unknown[] = [];
  const conditions = ['hidden_at is null'];
  const whereText = queryString(req.query.where);
  if (whereText) {
    let where: Record<string, unknown>;
    try { where = JSON.parse(whereText) as Record<string, unknown>; } catch { throw new HttpError(400, 'Invalid where query'); }
    for (const [key, value] of Object.entries(where)) {
      if (!info.allowed.has(key)) throw new HttpError(400, `Unsupported where field: ${key}`);
      values.push(value);
      if (key === 'objectId') conditions.push(`object_id=$${values.length}`);
      else if (key === 'createdAt') conditions.push(`created_at=$${values.length}`);
      else conditions.push(`data->>'${key}'=$${values.length}`);
    }
  }
  const orderText = queryString(req.query.order) || '-createdAt';
  const order = orderText.split(',').map(item => {
    const descending = item.startsWith('-');
    const field = descending ? item.slice(1) : item;
    if (!info.allowed.has(field) || !['createdAt', 'updatedAt', 'isPinned'].includes(field)) throw new HttpError(400, `Unsupported order field: ${field}`);
    const expression = field === 'createdAt' ? 'created_at' : field === 'updatedAt' ? 'updated_at' : `(data->>'isPinned')::boolean`;
    return `${expression} ${descending ? 'desc' : 'asc'} nulls last`;
  }).join(', ');
  values.push(limit, skip);
  const result = await db.query<StoredRow>(
    `select object_id,data,created_at,updated_at from ${info.table} where ${conditions.join(' and ')} order by ${order} limit $${values.length - 1} offset $${values.length}`,
    values
  );
  send(res, 200, { results: result.rows.map(apiRecord) });
}

async function createComment(req: VercelRequest, res: VercelResponse, db: Queryable, config: Config, fetcher: typeof fetch): Promise<void> {
  const incoming = bodyObject(req, 64 * 1024);
  const user = await currentUser(req, db);
  const token = typeof incoming._turnstileToken === 'string' ? incoming._turnstileToken : '';
  const idempotency = typeof incoming._idempotencyKey === 'string' ? incoming._idempotencyKey : '';
  const honeypot = typeof incoming._honeypot === 'string' ? incoming._honeypot : '';
  let executor: Pick<Queryable, 'query'> = db;
  let client: Awaited<ReturnType<NonNullable<Queryable['connect']>>> | undefined;
  if (!user && db.connect) {
    client = await db.connect();
    executor = client;
    await client.query('begin');
  }
  try {
    if (!user) {
      if (honeypot) throw new HttpError(400, 'Comment rejected');
      if (!/^[A-Za-z0-9_-]{16,128}$/.test(idempotency)) throw new HttpError(400, 'Valid idempotency key required');
      const ip = clientIp(req.headers);
      if (!await verifyTurnstile(token, ip, config, fetcher)) throw new HttpError(400, 'Turnstile verification failed');
      const ipDigest = hashIp(ip, config.ipHashSecret);
      await executor.query('select pg_advisory_xact_lock(hashtext($1))', [ipDigest]);
      const previous = await executor.query<StoredRow>('select object_id,data,created_at,updated_at from momentide_comments where idempotency_key=$1', [idempotency]);
      if (previous.rows[0]) {
        if (client) await client.query('commit');
        send(res, 200, apiRecord(previous.rows[0]));
        return;
      }
      const recent = await executor.query<{ ten_minutes: string; one_day: string }>(
        `select count(*) filter(where created_at>now()-interval '10 minutes')::text as ten_minutes,
                count(*) filter(where created_at>now()-interval '1 day')::text as one_day
         from momentide_comment_rate_limits where ip_hash=$1`, [ipDigest]
      );
      if (Number(recent.rows[0]?.ten_minutes || 0) >= 5 || Number(recent.rows[0]?.one_day || 0) >= 30) throw new HttpError(429, 'Comment rate limit exceeded');
      await executor.query('insert into momentide_comment_rate_limits(ip_hash) values($1)', [ipDigest]);
    }
    const data = cleanAttributes(incoming);
    validateComment(data);
    const id = objectId();
    const result = await executor.query<StoredRow>(
      `insert into momentide_comments(object_id,talk_object_id,data,idempotency_key)
       values($1,$2,$3::jsonb,$4) returning object_id,data,created_at,updated_at`,
      [id, data.atId, JSON.stringify(data), user ? null : idempotency]
    );
    if (client) await client.query('commit');
    send(res, 201, apiRecord(result.rows[0]!));
  } catch (error) {
    if (client) await client.query('rollback');
    throw error;
  } finally {
    client?.release();
  }
}

async function createRecord(req: VercelRequest, res: VercelResponse, db: Queryable, config: Config, fetcher: typeof fetch, className: keyof typeof classConfig): Promise<void> {
  if (className === 'atComment') return createComment(req, res, db, config, fetcher);
  await requireAdmin(req, db);
  const data = cleanAttributes(bodyObject(req, 64 * 1024));
  validateTalk(data);
  const result = await db.query<StoredRow>(
    'insert into momentide_talks(object_id,data) values($1,$2::jsonb) returning object_id,data,created_at,updated_at',
    [objectId(), JSON.stringify(data)]
  );
  send(res, 201, apiRecord(result.rows[0]!));
}

async function mutateRecord(req: VercelRequest, res: VercelResponse, db: Queryable, className: keyof typeof classConfig, id: string): Promise<void> {
  await requireAdmin(req, db);
  const info = classConfig[className];
  if (req.method === 'DELETE') {
    const result = await db.query(`update ${info.table} set hidden_at=now(),updated_at=now() where object_id=$1 returning object_id`, [id]);
    if (!result.rowCount) throw new HttpError(404, 'Object not found');
    send(res, 200, {});
    return;
  }
  const incoming = bodyObject(req, 64 * 1024);
  const hidden = incoming._hidden;
  const data = cleanAttributes(incoming);
  if (className === 'atComment' && ('email' in data || 'commentContent' in data || 'nick' in data)) {
    const existing = await db.query<{ data: Record<string, unknown> }>(`select data from ${info.table} where object_id=$1`, [id]);
    if (!existing.rows[0]) throw new HttpError(404, 'Object not found');
    validateComment({ ...existing.rows[0].data, ...data });
  }
  const result = await db.query<StoredRow>(
    `update ${info.table} set data=data||$2::jsonb, hidden_at=case when $3::boolean then now() when $4::boolean then null else hidden_at end,
      updated_at=now() where object_id=$1 returning object_id,data,created_at,updated_at`,
    [id, JSON.stringify(data), hidden === true, hidden === false]
  );
  if (!result.rows[0]) throw new HttpError(404, 'Object not found');
  send(res, 200, apiRecord(result.rows[0]));
}

function migrationRecord(raw: unknown): { objectId: string; createdAt: string; updatedAt: string; attributes: Record<string, unknown> } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new HttpError(400, 'Invalid migration record');
  const source = raw as Record<string, unknown>;
  const objectIdValue = String(source.objectId || '');
  if (!objectIdValue) throw new HttpError(400, 'Migration record objectId is required');
  const attributes = source.attributes && typeof source.attributes === 'object'
    ? { ...(source.attributes as Record<string, unknown>) }
    : Object.fromEntries(Object.entries(source).filter(([key]) => !['objectId', 'createdAt', 'updatedAt', 'ACL'].includes(key)));
  return {
    objectId: objectIdValue,
    createdAt: String(source.createdAt || new Date().toISOString()),
    updatedAt: String(source.updatedAt || source.createdAt || new Date().toISOString()),
    attributes
  };
}

async function setupRoute(req: VercelRequest, res: VercelResponse, db: Queryable, config: Config, action: string | undefined): Promise<void> {
  if (req.method === 'GET' && action === 'status') {
    send(res, 200, await setupStatus(db));
    return;
  }
  if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed');
  setupAuthorized(req, config);
  if (action !== 'init') await requireSetupOpen(db);
  if (action === 'init') {
    if (await isSetupLocked(db)) throw new HttpError(410, 'Setup is permanently locked');
    await db.query(SCHEMA_SQL);
    send(res, 200, { initialized: true });
  } else if (action === 'admin') {
    const body = bodyObject(req, 64 * 1024);
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!/^[A-Za-z0-9_.-]{3,32}$/.test(username) || password.length < 12 || password.length > 128) throw new HttpError(400, 'Username or password does not meet requirements');
    const passwordData = createPassword(password);
    const attributes = body.attributes && typeof body.attributes === 'object' && !Array.isArray(body.attributes) ? body.attributes : {};
    await db.query(
      `insert into momentide_users(username,password_hash,password_salt,attributes) values($1,$2,$3,$4::jsonb)
       on conflict(username) do update set password_hash=excluded.password_hash,password_salt=excluded.password_salt,attributes=excluded.attributes,updated_at=now()`,
      [username, passwordData.hash, passwordData.salt, JSON.stringify(attributes)]
    );
    send(res, 200, { username });
  } else if (action === 'migrate') {
    const body = bodyObject(req, 2 * 1024 * 1024);
    const talks = Array.isArray(body.talks) ? body.talks.map(migrationRecord) : [];
    const comments = Array.isArray(body.comments) ? body.comments.map(migrationRecord) : [];
    if (!db.connect) throw new HttpError(500, 'Database transaction support is required');
    const client = await db.connect();
    try {
      await client.query('begin');
      for (const talk of talks) {
        validateTalk(talk.attributes);
        await client.query(
        `insert into momentide_talks(object_id,data,created_at,updated_at) values($1,$2::jsonb,$3,$4)
         on conflict(object_id) do update set data=excluded.data,created_at=excluded.created_at,updated_at=excluded.updated_at`,
        [talk.objectId, JSON.stringify(talk.attributes), talk.createdAt, talk.updatedAt]
      );
      }
      const talkIds = new Set(talks.map(talk => talk.objectId));
      let orphans = 0;
      for (const comment of comments) {
        validateComment(comment.attributes);
        const atId = String(comment.attributes.atId);
        if (!talkIds.has(atId)) {
          const found = await client.query('select 1 from momentide_talks where object_id=$1', [atId]);
          if (!found.rowCount) { orphans += 1; continue; }
        }
        await client.query(
          `insert into momentide_comments(object_id,talk_object_id,data,created_at,updated_at) values($1,$2,$3::jsonb,$4,$5)
           on conflict(object_id) do update set talk_object_id=excluded.talk_object_id,data=excluded.data,created_at=excluded.created_at,updated_at=excluded.updated_at`,
          [comment.objectId, atId, JSON.stringify(comment.attributes), comment.createdAt, comment.updatedAt]
        );
      }
      if (orphans) throw new HttpError(400, `Migration contains ${orphans} orphan comments`);
      await client.query('commit');
      send(res, 200, { talks: talks.length, comments: comments.length, orphans });
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally {
      client.release();
    }
  } else if (action === 'complete') {
    const counts = await db.query<{ talks: string; comments: string }>(
      'select (select count(*) from momentide_talks)::text talks,(select count(*) from momentide_comments)::text comments'
    );
    await db.query('update momentide_setup_state set setup_locked=true,completed_at=now() where singleton=true');
    send(res, 200, { locked: true, talks: Number(counts.rows[0]?.talks || 0), comments: Number(counts.rows[0]?.comments || 0) });
  } else {
    throw new HttpError(404, 'Setup route not found');
  }
}

export function createApp(dependencies: AppDependencies = {}): Handler {
  const db = dependencies.db || getDatabase();
  const config = dependencies.config || loadConfig();
  const fetcher = dependencies.fetcher || fetch;
  return async (req: VercelRequest, res: VercelResponse): Promise<void> => {
    const origin = header(req, 'origin');
    if (origin) {
      if (!config.allowedOrigins.has(origin)) { send(res, 403, { error: 'Origin not allowed' }); return; }
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-LC-Session, X-Momentide-Setup');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
    }
    if (req.method === 'OPTIONS') { res.status(204).end(); return; }
    const path = requestPath(req);
    try {
      if (path[0] === 'setup') return await setupRoute(req, res, db, config, path[1]);
      if (path[0] === 'login' && req.method === 'POST') {
        const body = bodyObject(req, 64 * 1024);
        const username = typeof body.username === 'string' ? body.username : '';
        const password = typeof body.password === 'string' ? body.password : '';
        const result = await db.query<{ id: string; username: string; password_hash: string; password_salt: string; attributes: Record<string, unknown> }>(
          'select id,username,password_hash,password_salt,attributes from momentide_users where username=$1', [username]
        );
        const row = result.rows[0];
        if (!row || !verifyPassword(password, row.password_salt, row.password_hash)) throw new HttpError(401, 'Username or password mismatch');
        const token = await createSession(db, row.id);
        send(res, 200, loginUser({ id: row.id, username: row.username, attributes: row.attributes }, token));
        return;
      }
      if (path[0] === 'logout' && req.method === 'POST') {
        const token = header(req, 'x-lc-session');
        if (token) await db.query('update momentide_sessions set revoked_at=now() where token_hash=$1', [tokenHash(token)]);
        send(res, 200, {});
        return;
      }
      if (path[0] === 'users' && path[1] === 'me' && req.method === 'GET') {
        const user = await requireAdmin(req, db);
        send(res, 200, loginUser(user, header(req, 'x-lc-session') || ''));
        return;
      }
      if (path[0] === 'classes') {
        const className = path[1] as keyof typeof classConfig;
        if (!classConfig[className]) throw new HttpError(404, 'Class not found');
        if (!path[2] && req.method === 'GET') return await listRecords(req, res, db, className);
        if (!path[2] && req.method === 'POST') return await createRecord(req, res, db, config, fetcher, className);
        if (path[2] && (req.method === 'PUT' || req.method === 'DELETE')) return await mutateRecord(req, res, db, className, path[2]);
      }
      send(res, 404, { error: 'Route not found', requestId: randomUUID() });
    } catch (error) {
      const status = error instanceof HttpError ? error.status : (error as { code?: string }).code === '23503' ? 400 : 500;
      const message = error instanceof HttpError || status === 400 ? (error as Error).message : 'Internal server error';
      if (status === 500) console.error('Momentide request failed', error instanceof Error ? error.message : 'unknown error');
      send(res, status, { error: message });
    }
  };
}
