import { chmod, lstat, unlink } from 'node:fs/promises';
import { createServer } from 'node:http';
import { MAX_HTML_BYTES, renderDashboard } from './render.mjs';

const socket = '/renderer/dashboard.sock';
const browser = '/usr/local/bin/datacube-chromium';
const previous = await lstat(socket).catch(error => { if (error.code !== 'ENOENT') throw error; });
if (previous) {
  if (!previous.isSocket()) throw new Error('dashboard renderer address is not a socket');
  await unlink(socket);
}

let busy = false;
const server = createServer({ requestTimeout: 15000, headersTimeout: 5000 }, async (request, response) => {
  if (request.method === 'GET' && request.url === '/ready') return response.writeHead(204).end();
  if (request.method !== 'POST' || request.url !== '/render') return response.writeHead(404).end();
  if (request.headers['content-type'] !== 'text/html; charset=utf-8') return response.writeHead(415).end();
  if (busy) return response.writeHead(503).end();
  busy = true;
  try {
    let length = 0;
    const chunks = [];
    for await (const chunk of request) {
      length += chunk.length;
      if (length > MAX_HTML_BYTES) return response.writeHead(413).end();
      chunks.push(chunk);
    }
    if (!length) return response.writeHead(400).end();
    const image = await renderDashboard(browser, Buffer.concat(chunks, length));
    response.writeHead(200, { 'content-type': 'image/png', 'content-length': image.length }).end(image);
  } catch {
    if (!response.headersSent) response.writeHead(503).end();
  } finally {
    busy = false;
  }
});

await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(socket, resolve);
});
await chmod(socket, 0o600);
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => server.close());
