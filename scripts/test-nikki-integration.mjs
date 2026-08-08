import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';

const root = path.resolve(import.meta.dirname, '..');
for (const line of fs.readFileSync(path.join(root, '.env.local'), 'utf8').split(/\r?\n/)) {
  const match = line.match(/^\s*([^#=\s]+)\s*=\s*(.*)$/);
  if (match) process.env[match[1]] = match[2].trim();
}

const client = new pg.Client({
  host: process.env.PG_HOST, port: Number(process.env.PG_PORT), database: process.env.PG_DB,
  user: process.env.PG_USER, password: process.env.PG_PASSWORD,
  ssl: process.env.PG_SSL === 'false' ? false : { rejectUnauthorized: false }
});
const api = 'http://127.0.0.1:3000/api';
const marker = `__codex_nikki_test_${Date.now()}__`;
const sessionToken = crypto.randomBytes(32).toString('base64url');
const tokenHash = crypto.createHash('sha256').update(sessionToken).digest('hex');
let sessionId;
let itemId;
let sequence;
let actions;

async function request(pathname, options = {}) {
  const response = await fetch(`${api}${pathname}`, {
    ...options,
    headers: { Authorization: `Bearer ${sessionToken}`, 'Content-Type': 'application/json', ...(options.headers || {}) },
    body: options.body ? JSON.stringify(options.body) : undefined
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${pathname} returned ${response.status}: ${body.error || 'unknown error'}`);
  return body;
}

try {
  await client.connect();
  const admin = await client.query('select id from blog_admins order by created_at limit 1');
  if (!admin.rows[0]) throw new Error('No blog administrator exists');
  sequence = (await client.query('select last_value,is_called from nikki_items_item_seq')).rows[0];
  const session = await client.query(
    `insert into blog_sessions(user_id,token_hash,expires_at) values($1,$2,now()+interval '10 minutes') returning id`,
    [admin.rows[0].id, tokenHash]
  );
  sessionId = session.rows[0].id;

  const input = {
    wardrobeItem: 999999, name: marker, category: marker, suit: '', source: '本地集成测试', star: 1,
    gesture: false, types: [marker], styles: [marker], elements: [marker], colors: [marker], remark: 'temporary'
  };
  const created = await request('/admin/nikki/items', { method: 'POST', body: input });
  itemId = created.item.id;
  const updated = await request(`/admin/nikki/items/${itemId}`, {
    method: 'PUT', body: { ...input, remark: 'updated temporary', expectedUpdatedAt: created.item.updatedAt }
  });
  if (updated.item.remark !== 'updated temporary') throw new Error('Update response did not contain the new remark');
  const hidden = await request(`/admin/nikki/items/${itemId}`, { method: 'DELETE' });
  if (!hidden.item.deletedAt) throw new Error('Soft delete did not set deletedAt');
  const restored = await request(`/admin/nikki/items/${itemId}/restore`, { method: 'POST' });
  if (restored.item.deletedAt) throw new Error('Restore did not clear deletedAt');
  const history = await request(`/admin/nikki/items/${itemId}/history`);
  actions = history.results.map(entry => entry.action);
  for (const action of ['create', 'update', 'delete', 'restore']) {
    if (!actions.includes(action)) throw new Error(`Missing ${action} audit revision`);
  }
} finally {
  if (client._connected) {
    try {
      await client.query('begin');
      if (itemId) {
        await client.query('delete from nikki_item_revisions where item_id=$1', [itemId]);
        await client.query('delete from nikki_items where id=$1 and name=$2', [itemId, marker]);
      }
      await client.query('delete from nikki_taxonomy where value=$1 and source=$2', [marker, 'admin']);
      if (sessionId) await client.query('delete from blog_sessions where id=$1', [sessionId]);
      if (sequence) await client.query('select setval(\'nikki_items_item_seq\',$1,$2)', [sequence.last_value, sequence.is_called]);
      await client.query('commit');
    } catch (cleanupError) {
      await client.query('rollback').catch(() => {});
      throw cleanupError;
    }

    const cleanup = (await client.query(
      `select
         (select count(*)::integer from nikki_items where name=$1) as items,
         (select count(*)::integer from nikki_item_revisions where item_id=$2) as revisions,
         (select count(*)::integer from nikki_taxonomy where value=$1) as taxonomy,
         (select count(*)::integer from blog_sessions where id=$3) as sessions,
         (select count(*)::integer from nikki_items where legacy_object_id is not null) as legacy_items`,
      [marker, itemId, sessionId]
    )).rows[0];
    const currentSequence = (await client.query('select last_value,is_called from nikki_items_item_seq')).rows[0];
    const sequenceRestored = String(currentSequence.last_value) === String(sequence.last_value)
      && currentSequence.is_called === sequence.is_called;
    if (cleanup.items || cleanup.revisions || cleanup.taxonomy || cleanup.sessions || cleanup.legacy_items !== 19_381 || !sequenceRestored) {
      throw new Error(`Integration cleanup verification failed: ${JSON.stringify({ ...cleanup, sequenceRestored })}`);
    }
    if (actions) console.log(JSON.stringify({
      success: true,
      actions,
      cleanup: { ...cleanup, sequenceRestored }
    }, null, 2));
  }
  await client.end().catch(() => {});
}
