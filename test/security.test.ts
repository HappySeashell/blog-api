import { describe, expect, it, vi } from 'vitest';
import { createPassword, hashPassword, tokenHash, verifyPassword } from '../src/auth.js';
import { validateComment, validateTalk } from '../src/records.js';
import { cleanAttributes, hashIp, verifyTurnstile } from '../src/security.js';

describe('credentials', () => {
  it('uses a random salt and verifies PBKDF2 hashes', () => {
    const first = createPassword('a sufficiently long password');
    const second = createPassword('a sufficiently long password');
    expect(first.salt).not.toBe(second.salt);
    expect(verifyPassword('a sufficiently long password', first.salt, first.hash)).toBe(true);
    expect(verifyPassword('wrong password', first.salt, first.hash)).toBe(false);
    expect(hashPassword('a sufficiently long password', first.salt)).toBe(first.hash);
  });

  it('hashes session tokens before persistence', () => {
    expect(tokenHash('secret')).toMatch(/^[a-f0-9]{64}$/);
    expect(tokenHash('secret')).not.toContain('secret');
  });
});

describe('comment privacy and validation', () => {
  it('strips private anti-abuse fields', () => {
    expect(cleanAttributes({ nick: 'A', _turnstileToken: 'token', _idempotencyKey: 'key', _honeypot: '' }))
      .toEqual({ nick: 'A' });
  });

  it('accepts only an MD5 avatar hash, never a raw email', () => {
    const valid = { nick: '访客', commentContent: 'hello', atId: 'talk', email: '0123456789abcdef0123456789abcdef' };
    expect(() => validateComment(valid)).not.toThrow();
    expect(() => validateComment({ ...valid, email: 'visitor@example.com' })).toThrow(/MD5/);
  });

  it('enforces content limits', () => {
    expect(() => validateTalk({ atContentMd: '' })).toThrow();
    expect(() => validateComment({ nick: '', commentContent: 'x', atId: 'talk' })).toThrow();
    expect(() => validateComment({ nick: 'x', commentContent: 'x'.repeat(1001), atId: 'talk' })).toThrow();
  });
});

describe('anti-abuse helpers', () => {
  it('creates a stable keyed IP digest without exposing the IP', () => {
    const digest = hashIp('203.0.113.7', 'local-test-secret');
    expect(digest).toBe(hashIp('203.0.113.7', 'local-test-secret'));
    expect(digest).not.toContain('203.0.113.7');
  });

  it('requires Turnstile success', async () => {
    const okFetch = vi.fn(async () => new Response(JSON.stringify({ success: true }), { status: 200 }));
    const failFetch = vi.fn(async () => new Response(JSON.stringify({ success: false }), { status: 200 }));
    const config = { allowedOrigins: new Set<string>(), setupToken: 'setup', ipHashSecret: 'hash', turnstileSecret: 'turnstile' };
    await expect(verifyTurnstile('token', '127.0.0.1', config, okFetch as typeof fetch)).resolves.toBe(true);
    await expect(verifyTurnstile('token', '127.0.0.1', config, failFetch as typeof fetch)).resolves.toBe(false);
  });
});

