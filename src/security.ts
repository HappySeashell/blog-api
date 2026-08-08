import { createHmac, randomUUID } from 'node:crypto';
import type { Config } from './config.js';

export function hashIp(ip: string, secret: string): string {
  if (!secret) throw new Error('MOMENTIDE_IP_HASH_SECRET is required');
  return createHmac('sha256', secret).update(ip).digest('hex');
}

export function clientIp(headers: Record<string, string | string[] | undefined>): string {
  const forwarded = headers['x-forwarded-for'];
  const value = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  return (value || 'unknown').split(',')[0]!.trim();
}

export async function verifyTurnstile(token: string, ip: string, config: Config, fetcher: typeof fetch = fetch): Promise<boolean> {
  if (!token || !config.turnstileSecret) return false;
  const body = new URLSearchParams({ secret: config.turnstileSecret, response: token, remoteip: ip });
  const response = await fetcher('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body });
  if (!response.ok) return false;
  const result = await response.json() as { success?: boolean };
  return result.success === true;
}

export function objectId(): string {
  return randomUUID().replace(/-/g, '').slice(0, 24);
}

export function cleanAttributes(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Request body must be an object');
  const copy = { ...(value as Record<string, unknown>) };
  delete copy._turnstileToken;
  delete copy._idempotencyKey;
  delete copy._honeypot;
  delete copy.objectId;
  delete copy.createdAt;
  delete copy.updatedAt;
  return copy;
}

