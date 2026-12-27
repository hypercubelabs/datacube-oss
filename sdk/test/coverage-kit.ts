// Coverage measure of SDK and CLI (DAT-98, E4): a fake server responds any route with a generic body and notes each
// request; the test calls all methods of SDK (or all commands of CLI) and crosses what was requested with
// (1) the OpenAPI contract (`operations`), to find the wrong way, and (2) the routes released for token, to measure the coverage.
import { createServer } from 'node:http';
import { operations } from '../src/generated/operations.ts';
import { apiTokenRoutes } from '../../platform/api/src/api-token-routes.ts';

export interface Hit { method: string; path: string; ifMatch: boolean }
export interface Route { method: string; path: string; re: RegExp }

const compile = (method: string, path: string): Route => ({
  method, path, re: new RegExp(`^${path.split(/(\{[^}]+\})/).map(p => (p.startsWith('{') ? '[^/]+' : p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('')}$`),
});

/** OpenAPI contract routes (what the server promises). */
export const contract: Route[] = Object.values(operations).map(o => compile(o.method, o.path));

/**
 * * Routes that a personal token can use: the list released (api-token-routes.ts) minus borders that
 * assertApiRoute (platform/api/src/api-token-policy.ts) always refuses, and minus the binary HS2 transport of JDBC/ODBC drivers.
 */
export const tokenRoutes: Route[] = apiTokenRoutes
  .filter(([method, path]) => !(
    path.includes('/internal/') || /\/action-proposals\/[^/]+\/approval$/.test(path) || (method === 'POST' && path === '/v1/action-invocations')
    || /\/memories\/[^/]+\/(approve|reject)$/.test(path) || /^\/v1\/workspace-(users|groups|invitations)(\/|$)/.test(path)
    || (method !== 'GET' && /^\/v1\/(access-tokens|service-principals|api-credentials|oauth-clients)(\/|$)/.test(path))
    || path === '/v1/compute-pools/{id}/sql'
  ))
  .map(([method, path]) => compile(method, path));

/** The most specific route (less parameters) that matches the request. */
export function routeOf(routes: Route[], hit: { method: string; path: string }): Route | undefined {
  return routes.filter(r => r.method === hit.method && r.re.test(hit.path)).sort((a, b) => a.path.split('{').length - b.path.split('{').length)[0];
}

export function coverage(hits: Hit[]): { covered: Set<string>; total: number; missing: string[] } {
  const covered = new Set<string>();
  for (const hit of hits) { const r = routeOf(tokenRoutes, hit); if (r) covered.add(`${r.method} ${r.path}`); }
  return { covered, total: tokenRoutes.length, missing: tokenRoutes.map(r => `${r.method} ${r.path}`).filter(k => !covered.has(k)) };
}

const item = {
  name: 'c', id: 'x', path: 'd', kind: 'file', state: 'succeeded', revision: 1, tagsRevision: 1, ref: { tenantId: 't', workspaceId: 'w', kind: 'k', id: 'x', version: 'v1' },
  publishedVersion: { ref: { tenantId: 't', workspaceId: 'w', kind: 'object-type', id: 'x', version: 'v1' } }, securable: 'catalog:a',
};
/** Body that serves for almost every reading: list of an item, feature with `ref`, revision, final status and a task with execution. */
const generic = {
  ...item, items: [item], nextCursor: null, tasks: [{ taskId: 't', execution: { id: 'e' } }], application: { revision: 1, ref: item.ref }, cells: [], document: { cells: [], sql: '' },
  root: { ref: item.ref }, page: {}, comments: [], tags: [], versions: { items: [] },
};

/** False server: responds 200 with generic body and ETag "1"; `/files` and `/export` return bytes. */
export async function startRecorder(): Promise<{ url: string; hits: Hit[]; close(): Promise<void> }> {
  const hits: Hit[] = [];
  const server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://x');
      hits.push({ method: req.method ?? '', path: url.pathname, ifMatch: typeof req.headers['if-match'] === 'string' });
      if (/\/(files|export)$/.test(url.pathname) && req.method === 'GET') { res.writeHead(200, { 'content-type': 'application/octet-stream', etag: '"1"' }); res.end('ok'); return; }
      res.writeHead(200, { 'content-type': 'application/json', etag: '"1"' });
      res.end(JSON.stringify(generic));
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };
  return { url: `http://127.0.0.1:${address.port}`, hits, close: () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }) };
}
