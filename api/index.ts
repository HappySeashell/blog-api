import type { VercelRequest, VercelResponse } from '@vercel/node';
import { createApp } from '../src/app.js';

const app = createApp();

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  await app(req, res);
}

