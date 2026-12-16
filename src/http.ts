import type { IncomingMessage, ServerResponse } from 'node:http';

// Structural contract shared by the Vercel handler, local adapter and tests.
// Only the platform-provided helpers used by this service are required.
export interface VercelRequest extends Pick<IncomingMessage, 'headers' | 'method' | 'url'> {
  query: Record<string, string | string[] | undefined>;
  body?: unknown;
}

export interface VercelResponse extends Pick<ServerResponse, 'setHeader' | 'end'> {
  status(code: number): VercelResponse;
  json(value: unknown): void;
}
