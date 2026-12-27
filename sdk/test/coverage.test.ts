// SDK contract and coverage: Every method of all service is called against the fake server that takes down the requests.
// It is not possible if a method asks for a path outside the OpenAPI contract, if a script that the server checks is left without If-Match,
// or if the coverage of the routes released to token falls below the floor.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { WorkspaceClient, operations } from '../src/index.ts';
import { contract, coverage, routeOf, startRecorder, tokenRoutes } from './coverage-kit.ts';
import type { Hit } from './coverage-kit.ts';

/** Floor cover (routes released to token with method in SDK). Only climbs. */
const SDK_FLOOR = 403;
/** Writings where OpenAPI lists If-Match but the server does not check; SDK does not command. */
const IF_MATCH_NOT_CHECKED = new Set([
  'POST /v1/data-classification/detections/{id}/exclude', 'PUT /v1/data-classification/detections/{id}/review', 'DELETE /v1/group-nesting/{parent}/{child}',
  'POST /v1/tag-automations/{id}/run', 'POST /v1/data-classification/scans', 'POST /v1/dropped-tables/{id}/restore',
  // Optional If-Match on server: without it, it is worth the current state.
  'POST /v1/trash/{id}/restore', 'POST /v1/assets/{id}/trash',
  // Refused to token by rule; SDK only shows refusal.
  'DELETE /v1/access-tokens/{id}',
  // The server has no id reading: caller informs `etag` (test does not inform).
  'DELETE /v1/policies/{id}',
]);
/** Arguments attempted in each method: simple ids, names with points, volume path and bytes. */
const PATTERNS: unknown[][] = [
  ['a', 'b', 'c', 'd', 'e'],
  ['a.b', 'b', 'c'],
  ['a.b.c', 'b', 'c'],
  ['dc:/Volumes/a/b/c/z', new Uint8Array([1])],
  ['dc:/Volumes/a/b/c/d', 'dc:/Volumes/a/b/c/e'],
  ['query', 'a', 'b', 'c', 'd'],
  ['a', 'b', { version: 'v1', securable: 'catalog:a' }],
  ['a', { version: 'v1', securable: 'catalog:a' }],
  ['x', 'x', 'approve', {}],
  ['x', 'x', 'reject', {}],
  [{ statement: 'select * from a.b.c', datasets: [] }],
  ['x', 'x', 'x', 'x'],
  ['x', { version: 'v1', securable: 'catalog:a' }],
  ['x', ['t']],
];

const requiresIfMatch = new Set(Object.values(operations).filter(o => (o.headers as readonly string[]).includes('If-Match')).map(o => `${o.method} ${o.path}`));

let server: Awaited<ReturnType<typeof startRecorder>>;
const perMethod = new Map<string, Hit[]>();

before(async () => {
  server = await startRecorder();
  const w = new WorkspaceClient({ host: server.url, token: 'dcpat.t.c.segredo', env: {}, retry: { maxRetries: 0 } });
  for (const [name, service] of Object.entries(w)) {
    if (!service || typeof service !== 'object' || ['config', 'apiClient', 'lakeview'].includes(name)) continue;
    for (const method of Object.getOwnPropertyNames(Object.getPrototypeOf(service))) {
      const fn = (service as Record<string, unknown>)[method];
      if (method === 'constructor' || typeof fn !== 'function') continue;
      for (const args of PATTERNS) {
        const start = server.hits.length;
        try {
          const out = (fn as (...a: unknown[]) => unknown).apply(service, [...args, { etag: undefined }]);
          const settle = out && typeof (out as AsyncIterable<unknown>)[Symbol.asyncIterator] === 'function'
            ? (async () => { for await (const _ of out as AsyncIterable<unknown>) break; })()
            : Promise.resolve(out).then(async v => {
              const r = v as { wait?: (o: object) => Promise<unknown>; result?: () => Promise<unknown> } | undefined;
              if (r && typeof r.wait === 'function') await r.wait({ timeoutMs: 50 }).catch(() => {});
              if (r && typeof r.result === 'function') await r.result().catch(() => {});
            });
          await Promise.race([settle.catch(() => {}), new Promise(resolve => setTimeout(resolve, 500))]);
        } catch { /* argument that is not useful for this method */ }
        const list = perMethod.get(`${name}.${method}`) ?? [];
        list.push(...server.hits.slice(start));
        perMethod.set(`${name}.${method}`, list);
      }
    }
  }
});

after(async () => { await server?.close(); });

test('all SDK request is a OpenAPI contract route', () => {
  const outside = [...perMethod].flatMap(([method, hits]) => hits.filter(h => !routeOf(contract, h)).map(h => `${method}: ${h.method} ${h.path}`));
  assert.deepEqual([...new Set(outside)], []);
});

test('writing that the server checks takes If-Match', () => {
  const missing: string[] = [];
  for (const [method, hits] of perMethod) for (const h of hits) {
    if (h.method === 'GET' || h.ifMatch) continue;
    const r = routeOf(contract, h);
    if (!r) continue;
    const key = `${r.method} ${r.path}`;
    if (IF_MATCH_NOT_CHECKED.has(key)) continue;
    if (requiresIfMatch.has(key)) missing.push(`${method}: ${key}`);
  }
  assert.deepEqual([...new Set(missing)], []);
});

test(`SDK coverage: at least ${SDK_FLOOR} routes released for token`, () => {
  const { covered, total, missing } = coverage([...perMethod.values()].flat());
  process.stdout.write(`# SDK cobre ${covered.size} de ${total} rotas liberadas para token (${Math.round((100 * covered.size) / total)}%)\n`);
  if (process.env.DATACUBE_COVERAGE_HITS) writeFileSync(process.env.DATACUBE_COVERAGE_HITS, JSON.stringify([...perMethod.values()].flat()));
  if (process.env.DATACUBE_COVERAGE_MISSING) process.stdout.write(`${missing.map(m => `#   falta ${m}`).join('\n')}\n`);
  assert.ok(covered.size >= SDK_FLOOR, `coverage dropped: ${covered.size} < ${SDK_FLOOR}`);
  assert.ok(tokenRoutes.length > 400);
});
