import type { ApiRecord } from './types.js';

export interface StoredRow extends Record<string, unknown> {
  object_id: string;
  data: Record<string, unknown>;
  created_at: Date | string;
  updated_at: Date | string;
}

export function apiRecord(row: StoredRow): ApiRecord {
  return {
    objectId: row.object_id,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
    attributes: { ...row.data }
  };
}

export function validateTalk(data: Record<string, unknown>): void {
  const content = typeof data.atContentMd === 'string' ? data.atContentMd : '';
  if (content.length < 1 || content.length > 10_000) throw new Error('Talk content must be 1-10000 characters');
}

export function validateComment(data: Record<string, unknown>): void {
  const nick = typeof data.nick === 'string' ? data.nick.trim() : '';
  const content = typeof data.commentContent === 'string' ? data.commentContent : '';
  const email = data.email;
  if (nick.length < 1 || nick.length > 32) throw new Error('Nickname must be 1-32 characters');
  if (content.length < 1 || content.length > 1000) throw new Error('Comment must be 1-1000 characters');
  if (email !== undefined && email !== '' && (typeof email !== 'string' || !/^[a-f0-9]{32}$/.test(email))) throw new Error('Email avatar hash must be lowercase MD5');
  if (typeof data.atId !== 'string' || !data.atId) throw new Error('atId is required');
}

