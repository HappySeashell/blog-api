import type { VercelRequest, VercelResponse } from '../src/http.js';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import type { Queryable } from '../src/types.js';

const config = {
  allowedOrigins: new Set(['http://127.0.0.1:4000']),
  ipHashSecret: 'test-ip-secret',
  turnstileSecret: 'test-turnstile-secret'
};

function responseMock(): VercelResponse & { statusCodeValue?: number; bodyValue?: any } {
  const response = {
    status(code: number) { response.statusCodeValue = code; return response; },
    json(body: unknown) { response.bodyValue = body; return response; },
    end() { return response; },
    setHeader() { return response; }
  } as unknown as VercelResponse & { statusCodeValue?: number; bodyValue?: any };
  return response;
}

function request(method: string, path: string[], query: Record<string, string | string[]> = {}, body: unknown = {}): VercelRequest {
  return { method, query: { path, ...query }, headers: {}, body } as unknown as VercelRequest;
}

const row = {
  id: '11111111-1111-4111-8111-111111111111', legacy_object_id: 'legacy-1', item: 19380,
  wardrobe_item: 9961, name: '测试衣服', category: '连衣裙', suit: '', source: '测试', star: 5,
  gesture: false, types: ['华丽'], styles: ['优雅'], elements: ['洛丽塔'], colors: ['红'], remark: '',
  legacy_created_at: '2020-01-01T00:00:00.000Z', legacy_updated_at: '2020-01-02T00:00:00.000Z',
  created_at: '2026-08-08T00:00:00.000Z', updated_at: '2026-08-08T00:00:00.000Z', deleted_at: null
};

describe('Nikki API', () => {
  it('builds an AND-array filtered public query and returns cursor pagination', async () => {
    const calls: Array<{ text: string; values?: unknown[] }> = [];
    const db: Queryable = {
      async query(text: string, values?: unknown[]) {
        calls.push({ text, values });
        if (text.includes('count(*)')) return { rows: [{ total: '1' }], rowCount: 1 } as any;
        return { rows: [row], rowCount: 1 } as any;
      }
    };
    const response = responseMock();
    await createApp({ db, config })(request('GET', ['nikki', 'items'], { type: ['华丽', '优雅'], limit: '1' }), response);
    expect(response.statusCodeValue).toBe(200);
    expect(response.bodyValue.results[0].legacyObjectId).toBe('legacy-1');
    expect(response.bodyValue.nextCursor).toBe(19380);
    expect(calls.some(call => call.text.includes('types @>') && JSON.stringify(call.values).includes('华丽'))).toBe(true);
  });

  it('rejects administrator writes without a session', async () => {
    const db: Queryable = { async query() { return { rows: [], rowCount: 0 } as any; } };
    const response = responseMock();
    await createApp({ db, config })(request('POST', ['admin', 'nikki', 'items']), response);
    expect(response.statusCodeValue).toBe(401);
  });

  it('creates a wardrobe item, saves custom taxonomy and writes an audit revision', async () => {
    const calls: string[] = [];
    const client = {
      async query(text: string) {
        calls.push(text);
        if (text.includes('insert into nikki_items')) return { rows: [row], rowCount: 1 } as any;
        return { rows: [], rowCount: 0 } as any;
      },
      release() {}
    };
    const db = {
      async query(text: string) {
        if (text.includes('from blog_sessions')) return { rows: [{ id: 'admin-id', username: 'admin', attributes: {} }], rowCount: 1 } as any;
        return { rows: [], rowCount: 0 } as any;
      },
      async connect() { return client; }
    } as unknown as Queryable;
    const req = request('POST', ['admin', 'nikki', 'items'], {}, {
      wardrobeItem: 9961, name: '测试衣服', category: '连衣裙', suit: '', source: '测试', star: 5,
      gesture: false, types: ['自定义属性'], styles: ['优雅'], elements: ['洛丽塔'], colors: ['红'], remark: ''
    });
    req.headers.authorization = 'Bearer local-session';
    const response = responseMock();
    await createApp({ db, config })(req, response);
    expect(response.statusCodeValue).toBe(201);
    expect(calls.some(text => text.includes('insert into nikki_taxonomy'))).toBe(true);
    expect(calls.some(text => text.includes('insert into nikki_item_revisions'))).toBe(true);
    expect(calls.at(-1)).toBe('commit');
  });
});
