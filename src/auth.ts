import { createHash, pbkdf2Sync, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Queryable, SessionUser } from './types.js';

const ITERATIONS = 310_000;

export function hashPassword(password: string, salt: string): string {
  return pbkdf2Sync(password, Buffer.from(salt, 'base64url'), ITERATIONS, 32, 'sha256').toString('base64url');
}

export function createPassword(password: string): { hash: string; salt: string } {
  const salt = randomBytes(16).toString('base64url');
  return { hash: hashPassword(password, salt), salt };
}

export function verifyPassword(password: string, salt: string, expected: string): boolean {
  const actual = Buffer.from(hashPassword(password, salt), 'base64url');
  const target = Buffer.from(expected, 'base64url');
  return actual.length === target.length && timingSafeEqual(actual, target);
}

export function tokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export async function createSession(db: Queryable, userId: string): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await db.query('insert into momentide_sessions(user_id, token_hash, expires_at) values($1,$2,now()+interval \'7 days\')', [userId, tokenHash(token)]);
  return token;
}

export async function sessionUser(db: Queryable, token: string | undefined): Promise<SessionUser | null> {
  if (!token) return null;
  const result = await db.query<{ id: string; username: string; attributes: Record<string, unknown> }>(
    `select u.id, u.username, u.attributes from momentide_sessions s
     join momentide_users u on u.id=s.user_id
     where s.token_hash=$1 and s.revoked_at is null and s.expires_at>now()`,
    [tokenHash(token)]
  );
  return result.rows[0] || null;
}

