import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
for (const line of fs.readFileSync(path.join(root, '.env.local'), 'utf8').split(/\r?\n/)) {
  const match = line.match(/^\s*([^#=\s]+)\s*=\s*(.*)$/);
  if (match) process.env[match[1]] = match[2].trim();
}

const importedHandler = await import('../dist/api/index.js');
const handler = importedHandler.default?.default || importedHandler.default;
if (typeof handler !== 'function') throw new Error('Compiled API handler export was not found');
const host = '127.0.0.1';
const port = 3000;

const server = http.createServer(async (req, res) => {
  try {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 2 * 1024 * 1024) {
        res.writeHead(413, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'Request body too large' }));
        return;
      }
      chunks.push(chunk);
    }
    const raw = Buffer.concat(chunks).toString('utf8');
    if (raw) {
      try { req.body = JSON.parse(raw); }
      catch { req.body = raw; }
    }
    const url = new URL(req.url || '/', `http://${host}:${port}`);
    req.query = Object.fromEntries(url.searchParams.entries());
    res.status = code => { res.statusCode = code; return res; };
    res.json = body => {
      if (!res.headersSent) res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify(body));
      return res;
    };
    await handler(req, res);
  } catch (error) {
    console.error('Local server request failed', error instanceof Error ? error.message : error);
    if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
    if (!res.writableEnded) res.end(JSON.stringify({ error: 'Local server error' }));
  }
});

server.listen(port, host, () => {
  console.log(`Momentide server listening at http://${host}:${port}`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
