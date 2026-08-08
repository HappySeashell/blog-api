import type { VercelRequest, VercelResponse } from '@vercel/node';
import { sessionUser } from './auth.js';
import type { Queryable, SessionUser } from './types.js';

class NikkiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

interface NikkiRow extends Record<string, unknown> {
  id: string;
  legacy_object_id: string | null;
  item: number;
  wardrobe_item: number;
  name: string;
  category: string;
  suit: string;
  source: string;
  star: number;
  gesture: boolean;
  types: string[];
  styles: string[];
  elements: string[];
  colors: string[];
  remark: string;
  legacy_created_at: Date | string | null;
  legacy_updated_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
  deleted_at: Date | string | null;
}

interface ItemInput {
  wardrobeItem: number;
  name: string;
  category: string;
  suit: string;
  source: string;
  star: number;
  gesture: boolean;
  types: string[];
  styles: string[];
  elements: string[];
  colors: string[];
  remark: string;
}

function send(res: VercelResponse, status: number, body: unknown): void {
  res.status(status).json(body);
}

function header(req: VercelRequest, name: string): string | undefined {
  const value = req.headers[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}

function token(req: VercelRequest): string | undefined {
  const authorization = header(req, 'authorization');
  if (authorization?.startsWith('Bearer ')) return authorization.slice(7).trim();
  return header(req, 'x-lc-session');
}

async function requireAdmin(req: VercelRequest, db: Queryable): Promise<SessionUser> {
  const user = await sessionUser(db, token(req));
  if (!user) throw new NikkiError(401, 'Administrator session required');
  return user;
}

function bodyObject(req: VercelRequest): Record<string, unknown> {
  const raw = typeof req.body === 'string' ? req.body : JSON.stringify(req.body ?? {});
  if (Buffer.byteLength(raw, 'utf8') > 64 * 1024) throw new NikkiError(413, 'Request body too large');
  try {
    const value = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value as Record<string, unknown>;
  } catch {
    throw new NikkiError(400, 'Invalid JSON body');
  }
}

function queryValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function queryList(value: string | string[] | undefined): string[] {
  const values = Array.isArray(value) ? value : value ? [value] : [];
  return [...new Set(values.flatMap(entry => entry.split(',')).map(entry => entry.trim()).filter(Boolean))];
}

function tokens(value: string | undefined): string[] {
  return [...new Set((value || '').trim().split(/\s+/).filter(Boolean))].slice(0, 10);
}

function integer(value: string | undefined, fallback: number, min: number, max: number): number {
  const result = value === undefined ? fallback : Number(value);
  if (!Number.isInteger(result) || result < min || result > max) throw new NikkiError(400, 'Invalid integer parameter');
  return result;
}

function itemRecord(row: NikkiRow): Record<string, unknown> {
  return {
    id: row.id,
    legacyObjectId: row.legacy_object_id,
    item: Number(row.item),
    wardrobeItem: Number(row.wardrobe_item),
    name: row.name,
    category: row.category,
    suit: row.suit,
    source: row.source,
    star: Number(row.star),
    gesture: row.gesture,
    types: row.types || [],
    styles: row.styles || [],
    elements: row.elements || [],
    colors: row.colors || [],
    remark: row.remark,
    legacyCreatedAt: row.legacy_created_at ? new Date(row.legacy_created_at).toISOString() : null,
    legacyUpdatedAt: row.legacy_updated_at ? new Date(row.legacy_updated_at).toISOString() : null,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
    deletedAt: row.deleted_at ? new Date(row.deleted_at).toISOString() : null
  };
}

function text(value: unknown, name: string, min: number, max: number, optional = false): string {
  if (optional && (value === undefined || value === null)) return '';
  if (typeof value !== 'string') throw new NikkiError(400, `${name} must be text`);
  const result = value.trim();
  if (result.length < min || result.length > max) throw new NikkiError(400, `${name} length is invalid`);
  return result;
}

function textArray(value: unknown, name: string): string[] {
  if (!Array.isArray(value)) throw new NikkiError(400, `${name} must be an array`);
  const result = [...new Set(value.map(entry => text(entry, name, 1, 40)))];
  if (result.length > 64) throw new NikkiError(400, `${name} contains too many values`);
  return result;
}

function itemInput(body: Record<string, unknown>): ItemInput {
  const wardrobeItem = Number(body.wardrobeItem);
  const star = Number(body.star);
  if (!Number.isInteger(wardrobeItem) || wardrobeItem < 1 || wardrobeItem > 1_000_000) throw new NikkiError(400, 'wardrobeItem is invalid');
  if (!Number.isInteger(star) || star < 1 || star > 6) throw new NikkiError(400, 'star must be 1-6');
  if (typeof body.gesture !== 'boolean') throw new NikkiError(400, 'gesture must be boolean');
  return {
    wardrobeItem,
    name: text(body.name, 'name', 1, 100),
    category: text(body.category, 'category', 1, 80),
    suit: text(body.suit ?? '', 'suit', 0, 200, true),
    source: text(body.source, 'source', 1, 300),
    star,
    gesture: body.gesture,
    types: textArray(body.types ?? [], 'types'),
    styles: textArray(body.styles ?? [], 'styles'),
    elements: textArray(body.elements ?? [], 'elements'),
    colors: textArray(body.colors ?? [], 'colors'),
    remark: text(body.remark ?? '', 'remark', 0, 1000, true)
  };
}

function addParameter(values: unknown[], value: unknown): string {
  values.push(value);
  return `$${values.length}`;
}

function listSql(req: VercelRequest, includeDeleted: boolean): { where: string; values: unknown[]; limit: number; cursor?: number } {
  const values: unknown[] = [];
  const conditions = includeDeleted ? ['true'] : ['deleted_at is null'];
  const category = queryList(req.query.category);
  if (category.length) conditions.push(`category = any(${addParameter(values, category)}::text[])`);
  for (const [parameter, column] of [['type', 'types'], ['element', 'elements'], ['color', 'colors']] as const) {
    const selected = queryList(req.query[parameter]);
    if (selected.length) conditions.push(`${column} @> ${addParameter(values, selected)}::text[]`);
  }
  for (const parameter of ['stylePrimary', 'styleSecondary'] as const) {
    const selected = queryList(req.query[parameter]);
    if (selected.length) conditions.push(`styles && ${addParameter(values, selected)}::text[]`);
  }
  const gesture = queryValue(req.query.gesture);
  if (gesture !== undefined) {
    if (!['true', 'false'].includes(gesture)) throw new NikkiError(400, 'gesture must be true or false');
    conditions.push(`gesture=${addParameter(values, gesture === 'true')}`);
  }
  const nameTokens = tokens(queryValue(req.query.name));
  for (const term of nameTokens) conditions.push(`name ilike ${addParameter(values, `%${term}%`)}`);
  const suitTokens = tokens(queryValue(req.query.suit));
  for (const term of suitTokens) conditions.push(`suit ilike ${addParameter(values, `%${term}%`)}`);
  const fullTokens = tokens(queryValue(req.query.q));
  if (fullTokens.length) {
    const nameParts: string[] = [];
    const remarkParts: string[] = [];
    for (const term of fullTokens) {
      nameParts.push(`name ilike ${addParameter(values, `%${term}%`)}`);
      remarkParts.push(`remark ilike ${addParameter(values, `%${term}%`)}`);
    }
    conditions.push(`((${nameParts.join(' and ')}) or (${remarkParts.join(' and ')}))`);
  }
  const status = queryValue(req.query.status);
  if (status === 'incomplete') conditions.push("cardinality(colors)=0 or cardinality(styles)=0 or cardinality(types)=0");
  else if (status && status !== 'all') throw new NikkiError(400, 'Unknown status filter');
  const cursorText = queryValue(req.query.cursor);
  const cursor = cursorText === undefined ? undefined : integer(cursorText, 0, 0, 2_000_000_000);
  if (cursor !== undefined) conditions.push(`item < ${addParameter(values, cursor)}`);
  const limit = integer(queryValue(req.query.limit), 24, 1, 50);
  return { where: conditions.join(' and '), values, limit, cursor };
}

async function listItems(req: VercelRequest, db: Queryable, includeDeleted = false): Promise<Record<string, unknown>> {
  const filter = listSql(req, includeDeleted);
  const countValues = filter.cursor === undefined ? filter.values : filter.values.slice(0, -1);
  const countWhere = filter.cursor === undefined ? filter.where : filter.where.replace(/ and item < \$\d+$/, '');
  const count = await db.query<{ total: string }>(`select count(*)::text as total from nikki_items where ${countWhere}`, countValues);
  const rows = await db.query<NikkiRow>(
    `select * from nikki_items where ${filter.where} order by item desc limit ${filter.limit}`,
    filter.values
  );
  const results = rows.rows.map(itemRecord);
  const last = rows.rows.at(-1);
  return {
    results,
    total: Number(count.rows[0]?.total || 0),
    nextCursor: rows.rows.length === filter.limit && last ? Number(last.item) : null
  };
}

async function facets(db: Queryable): Promise<Record<string, unknown>> {
  const taxonomy = await db.query<{ kind: string; value: string; sort_order: number; source: string; flagged: boolean }>(
    `select kind,value,sort_order,source,flagged from nikki_taxonomy where active=true order by kind,sort_order,value`
  );
  const categories = await db.query<{ name: string; amount: string }>(
    `select category as name,count(*)::text as amount from nikki_items where deleted_at is null group by category order by category`
  );
  const colors = await db.query<{ name: string; amount: string }>(
    `select color as name,count(*)::text as amount from nikki_items cross join lateral unnest(colors) color
     where deleted_at is null group by color order by color`
  );
  const grouped: Record<string, Array<Record<string, unknown>>> = {};
  for (const row of taxonomy.rows) (grouped[row.kind] ||= []).push({ value: row.value, source: row.source, flagged: row.flagged });
  return {
    taxonomy: grouped,
    statistics: {
      categories: categories.rows.map(row => ({ name: row.name, amount: Number(row.amount) })),
      colors: colors.rows.map(row => ({ name: row.name, amount: Number(row.amount) }))
    }
  };
}

async function addTaxonomy(client: Pick<Queryable, 'query'>, input: ItemInput): Promise<void> {
  const entries: Array<[string, string]> = [
    ['category', input.category],
    ...input.types.map(value => ['type', value] as [string, string]),
    ...input.styles.map(value => ['style', value] as [string, string]),
    ...input.elements.map(value => ['element', value] as [string, string]),
    ...input.colors.map(value => ['color', value] as [string, string])
  ];
  for (const [kind, value] of entries) {
    await client.query(
      `insert into nikki_taxonomy(kind,value,source,active) values($1,$2,'admin',true)
       on conflict(kind,value) do update set active=true`,
      [kind, value]
    );
  }
}

async function createItem(req: VercelRequest, db: Queryable, admin: SessionUser): Promise<Record<string, unknown>> {
  const input = itemInput(bodyObject(req));
  if (!db.connect) throw new NikkiError(500, 'Database transaction support is required');
  const client = await db.connect();
  try {
    await client.query('begin');
    const inserted = await client.query<NikkiRow>(
      `insert into nikki_items(wardrobe_item,name,category,suit,source,star,gesture,types,styles,elements,colors,remark)
       values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning *`,
      [input.wardrobeItem,input.name,input.category,input.suit,input.source,input.star,input.gesture,input.types,input.styles,input.elements,input.colors,input.remark]
    );
    const row = inserted.rows[0]!;
    await addTaxonomy(client, input);
    await client.query(
      `insert into nikki_item_revisions(item_id,admin_id,action,before_data,after_data)
       values($1,$2,'create',null,$3::jsonb)`,
      [row.id, admin.id, JSON.stringify(itemRecord(row))]
    );
    await client.query('commit');
    return { item: itemRecord(row) };
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally { client.release(); }
}

async function updateItem(req: VercelRequest, db: Queryable, admin: SessionUser, id: string): Promise<Record<string, unknown>> {
  const body = bodyObject(req);
  const expectedUpdatedAt = text(body.expectedUpdatedAt, 'expectedUpdatedAt', 20, 40);
  const input = itemInput(body);
  if (!db.connect) throw new NikkiError(500, 'Database transaction support is required');
  const client = await db.connect();
  try {
    await client.query('begin');
    const existing = await client.query<NikkiRow>('select * from nikki_items where id=$1 for update', [id]);
    const before = existing.rows[0];
    if (!before) throw new NikkiError(404, 'Item not found');
    if (new Date(before.updated_at).toISOString() !== new Date(expectedUpdatedAt).toISOString()) throw new NikkiError(409, 'Item was modified by another session');
    const updated = await client.query<NikkiRow>(
      `update nikki_items set wardrobe_item=$2,name=$3,category=$4,suit=$5,source=$6,star=$7,gesture=$8,
       types=$9,styles=$10,elements=$11,colors=$12,remark=$13,updated_at=now()
       where id=$1 returning *`,
      [id,input.wardrobeItem,input.name,input.category,input.suit,input.source,input.star,input.gesture,input.types,input.styles,input.elements,input.colors,input.remark]
    );
    const after = updated.rows[0]!;
    await addTaxonomy(client, input);
    await client.query(
      `insert into nikki_item_revisions(item_id,admin_id,action,before_data,after_data)
       values($1,$2,'update',$3::jsonb,$4::jsonb)`,
      [id,admin.id,JSON.stringify(itemRecord(before)),JSON.stringify(itemRecord(after))]
    );
    await client.query('commit');
    return { item: itemRecord(after) };
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally { client.release(); }
}

async function setDeleted(db: Queryable, admin: SessionUser, id: string, restore: boolean): Promise<Record<string, unknown>> {
  if (!db.connect) throw new NikkiError(500, 'Database transaction support is required');
  const client = await db.connect();
  try {
    await client.query('begin');
    const existing = await client.query<NikkiRow>('select * from nikki_items where id=$1 for update', [id]);
    const before = existing.rows[0];
    if (!before) throw new NikkiError(404, 'Item not found');
    const updated = await client.query<NikkiRow>(
      `update nikki_items set deleted_at=${restore ? 'null' : 'now()'},updated_at=now() where id=$1 returning *`, [id]
    );
    const after = updated.rows[0]!;
    await client.query(
      `insert into nikki_item_revisions(item_id,admin_id,action,before_data,after_data)
       values($1,$2,$3,$4::jsonb,$5::jsonb)`,
      [id,admin.id,restore ? 'restore' : 'delete',JSON.stringify(itemRecord(before)),JSON.stringify(itemRecord(after))]
    );
    await client.query('commit');
    return { item: itemRecord(after) };
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally { client.release(); }
}

async function adminRoute(req: VercelRequest, res: VercelResponse, db: Queryable, path: string[]): Promise<void> {
  const admin = await requireAdmin(req, db);
  if (path[0] !== 'items') throw new NikkiError(404, 'Admin route not found');
  if (!path[1] && req.method === 'GET') { send(res, 200, await listItems(req, db, queryValue(req.query.includeDeleted) === 'true')); return; }
  if (!path[1] && req.method === 'POST') { send(res, 201, await createItem(req, db, admin)); return; }
  const id = path[1];
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) throw new NikkiError(400, 'Invalid item id');
  if (path[2] === 'history' && req.method === 'GET') {
    const history = await db.query<{ id: string; action: string; before_data: unknown; after_data: unknown; created_at: Date | string; username: string }>(
      `select r.id,r.action,r.before_data,r.after_data,r.created_at,a.username
       from nikki_item_revisions r join blog_admins a on a.id=r.admin_id
       where r.item_id=$1 order by r.created_at desc limit 100`, [id]
    );
    send(res, 200, { results: history.rows.map(row => ({ id: row.id, action: row.action, before: row.before_data, after: row.after_data, createdAt: new Date(row.created_at).toISOString(), administrator: row.username })) });
    return;
  }
  if (path[2] === 'restore' && req.method === 'POST') { send(res, 200, await setDeleted(db, admin, id, true)); return; }
  if (!path[2] && req.method === 'PUT') { send(res, 200, await updateItem(req, db, admin, id)); return; }
  if (!path[2] && req.method === 'DELETE') { send(res, 200, await setDeleted(db, admin, id, false)); return; }
  throw new NikkiError(405, 'Method not allowed');
}

async function publicRoute(req: VercelRequest, res: VercelResponse, db: Queryable, path: string[]): Promise<void> {
  if (req.method !== 'GET') throw new NikkiError(405, 'Method not allowed');
  if (path[0] === 'facets') { send(res, 200, await facets(db)); return; }
  if (path[0] !== 'items') throw new NikkiError(404, 'Nikki route not found');
  if (path[1] === 'random') {
    const result = await db.query<NikkiRow>('select * from nikki_items where deleted_at is null order by random() limit 1');
    send(res, 200, { item: result.rows[0] ? itemRecord(result.rows[0]) : null });
    return;
  }
  if (path[1]) {
    const result = await db.query<NikkiRow>('select * from nikki_items where id=$1 and deleted_at is null', [path[1]]);
    if (!result.rows[0]) throw new NikkiError(404, 'Item not found');
    send(res, 200, { item: itemRecord(result.rows[0]) });
    return;
  }
  send(res, 200, await listItems(req, db));
}

export async function handleNikkiRoute(req: VercelRequest, res: VercelResponse, db: Queryable, path: string[]): Promise<boolean> {
  const isPublic = path[0] === 'nikki';
  const isAdmin = path[0] === 'admin' && path[1] === 'nikki';
  if (!isPublic && !isAdmin) return false;
  try {
    if (isAdmin) await adminRoute(req, res, db, path.slice(2));
    else await publicRoute(req, res, db, path.slice(1));
  } catch (error) {
    const status = error instanceof NikkiError ? error.status : (error as { code?: string }).code === '23505' ? 409 : 500;
    if (status === 500) console.error('Nikki request failed', error instanceof Error ? error.message : 'unknown error');
    send(res, status, { error: status === 500 ? 'Internal server error' : (error as Error).message });
  }
  return true;
}
