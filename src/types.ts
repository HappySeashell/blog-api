import type { VercelRequest, VercelResponse } from '@vercel/node';
import type { PoolClient, QueryResult } from 'pg';

export interface Queryable {
  query<T extends Record<string, unknown> = Record<string, unknown>>(text: string, values?: unknown[]): Promise<QueryResult<T>>;
  connect?(): Promise<PoolClient>;
}

export type Handler = (req: VercelRequest, res: VercelResponse) => Promise<void>;

export interface SessionUser {
  id: string;
  username: string;
  attributes: Record<string, unknown>;
}

export interface ApiRecord {
  objectId: string;
  createdAt: string;
  updatedAt: string;
  attributes: Record<string, unknown>;
}

