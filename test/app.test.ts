import type { VercelRequest, VercelResponse } from '@vercel/node';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import type { Queryable } from '../src/types.js';

function responseMock(): VercelResponse & { statusCodeValue?: number; bodyValue?: unknown } {
  const headers = new Map<string, string>();
  const response = {
    status(code: number) { response.statusCodeValue = code; return response; },
    json(body: unknown) { response.bodyValue = body; return response; },
    end() { return response; },
    setHeader(name: string, value: string | number | readonly string[]) { headers.set(name, String(value)); return response; },
    getHeader(name: string) { return headers.get(name); }
  } as unknown as VercelResponse & { statusCodeValue?: number; bodyValue?: unknown };
  return response;
}

const noRowsDb: Queryable = {
  async query() { return { rows: [], rowCount: 0, command: '', oid: 0, fields: [] }; }
};

const config = {
  allowedOrigins: new Set(['http://127.0.0.1:4000']),
  setupToken: 'setup-token',
  ipHashSecret: 'ip-secret',
  turnstileSecret: 'turnstile-secret'
};

function request(method: string, path: string[], extra: Partial<VercelRequest> = {}): VercelRequest {
  return { method, query: { path }, headers: {}, body: {}, ...extra } as unknown as VercelRequest;
}

describe('HTTP security boundary', () => {
  it('rejects an origin outside the exact allowlist before database access', async () => {
    const response = responseMock();
    await createApp({ db: noRowsDb, config })(request('GET', ['classes', 'shuoshuo'], { headers: { origin: 'https://evil.example' } }), response);
    expect(response.statusCodeValue).toBe(403);
  });

  it('requires an administrator session for creating talks', async () => {
    const response = responseMock();
    await createApp({ db: noRowsDb, config })(request('POST', ['classes', 'shuoshuo'], { body: { atContentMd: 'hello' } }), response);
    expect(response.statusCodeValue).toBe(401);
  });

  it('requires the setup token for state-changing setup routes', async () => {
    const response = responseMock();
    await createApp({ db: noRowsDb, config })(request('POST', ['setup', 'init']), response);
    expect(response.statusCodeValue).toBe(401);
  });

  it('answers preflight only for an allowed local origin', async () => {
    const response = responseMock();
    await createApp({ db: noRowsDb, config })(request('OPTIONS', [], { headers: { origin: 'http://127.0.0.1:4000' } }), response);
    expect(response.statusCodeValue).toBe(204);
    expect(response.getHeader('Access-Control-Allow-Origin')).toBe('http://127.0.0.1:4000');
  });

  it('reports an uninitialized database without applying schema', async () => {
    const missingDb: Queryable = { async query() { throw Object.assign(new Error('missing'), { code: '42P01' }); } };
    const response = responseMock();
    await createApp({ db: missingDb, config })(request('GET', ['setup', 'status']), response);
    expect(response.bodyValue).toEqual({ initialized: false, locked: false });
  });

  it('strips anti-abuse fields and persists only an IP digest for anonymous comments', async () => {
    const calls: Array<{ text: string; values?: unknown[] }> = [];
    const client = {
      async query(text: string, values?: unknown[]) {
        calls.push({ text, values });
        if (text.includes('count(*) filter')) return { rows: [{ ten_minutes: '0', one_day: '0' }], rowCount: 1 };
        if (text.includes('returning object_id')) return {
          rows: [{ object_id: 'comment-id', data: JSON.parse(String(values?.[2])), created_at: new Date(0), updated_at: new Date(0) }], rowCount: 1
        };
        return { rows: [], rowCount: 0 };
      },
      release() {}
    };
    const db = {
      async query() { return { rows: [], rowCount: 0, command: '', oid: 0, fields: [] }; },
      async connect() { return client; }
    } as unknown as Queryable;
    const response = responseMock();
    const fetcher = async () => new Response(JSON.stringify({ success: true }), { status: 200 });
    await createApp({ db, config, fetcher: fetcher as typeof fetch })(request('POST', ['classes', 'atComment'], {
      headers: { 'x-forwarded-for': '203.0.113.7' },
      body: {
        atId: 'talk-id', nick: 'guest', commentContent: 'hello', email: '0123456789abcdef0123456789abcdef',
        _turnstileToken: 'verified', _idempotencyKey: '0123456789abcdef', _honeypot: ''
      }
    }), response);
    expect(response.statusCodeValue).toBe(201);
    const persistedJson = calls.find(call => call.text.includes('insert into momentide_comments'))?.values?.[2] as string;
    expect(persistedJson).not.toContain('_turnstileToken');
    expect(persistedJson).not.toContain('_idempotencyKey');
    expect(calls.some(call => (JSON.stringify(call.values) || '').includes('203.0.113.7'))).toBe(false);
    expect(calls.some(call => call.text === 'commit')).toBe(true);
  });
});
