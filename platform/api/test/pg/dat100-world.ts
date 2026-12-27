import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createTestDb } from '@datacube/db/pg-helpers';
import { createCatalogService, ensureWorkspaceHome } from '@datacube/catalog';
import { FakeSnapshotPublisher } from '@datacube/catalog/testing';
import { createIdentityService, grantMembership } from '@datacube/identity';
import { TestIdp } from '@datacube/identity/testing';
import { publishPolicy } from '@datacube/policy';
import { createSearchService } from '@datacube/search';
import { createOntologyService } from '@datacube/ontology';
import { createRunsService } from '@datacube/runs';
import { adminContext } from '@datacube/runs/testing';
import { searchRevalidators } from '../../src/search-revalidators.ts';
import { searchFilters } from '../../src/search-filters.ts';
import { searchPopularity } from '../../src/search-popularity.ts';
import { createActionsService } from '@datacube/actions';
import { buildApp } from '../../src/index.ts';
import type { Schedulable } from '@datacube/jobs';

export const A = 'dat100-a', B = 'dat100-b', WS = 'ws-1';
export const cells = [{ id: 'md', kind: 'markdown', source: '# Análise <script>alert(1)</script>' }, { id: 'py', kind: 'code', language: 'python', source: 'print("olá")' }, { id: 'sql', kind: 'code', language: 'sql', source: 'SELECT 1' }];
export async function dat100World(extra: { secrets?: import('@datacube/secrets').SecretsService; managedOauth?: import('../../src/module.ts').ApiContext['managedOauth']; openSharingOidc?: import('../../src/module.ts').ApiContext['openSharingOidc']; openSharingConsumer?: import('../../src/module.ts').ApiContext['openSharingConsumer']; notifications?: import('@datacube/notifications').NotificationsService; sharingReader?:import('@datacube/storage').SnapshotReader;sqlGateway?:{origin:string};modelsFactory?: (db: import('@datacube/db').Database, key: Uint8Array) => import('@datacube/ai-router').ModelRouter; storageFactory?: (catalog: import('@datacube/catalog').CatalogService, key: Uint8Array) => import('@datacube/storage').BoundStorage } = {}, options: { scheduler?: boolean } = {}) {
  const db = await createTestDb(), app = db.openApp(4), idp = await TestIdp.start();
  // scheduler: Connects the Jobs scheduler (like DATACUBE_JOBS_SYSTEM_DATABASE_URL in an installation) to save schedules and triggers.
  const previousScheduler = process.env.DATACUBE_JOBS_SYSTEM_DATABASE_URL;
  if (options.scheduler) process.env.DATACUBE_JOBS_SYSTEM_DATABASE_URL = db.systemUrl;
  const key = randomBytes(32), policy = { versionKey: key }, unexpected: unknown[] = [];
  const catalog = createCatalogService({ cursorKey: key, policy, publisher: new FakeSnapshotPublisher() });
  const {storageFactory, modelsFactory, ...services} = extra, storage = storageFactory?.(catalog, key), models = modelsFactory?.(app, key);
  const schedulables: Schedulable[] = [];
  const api = buildApp({ context: { readiness: [], db: app, ...(models ? { models } : {}), schedulables, runs: createRunsService({ policy, ...(extra.secrets ? { secrets: extra.secrets } : {}) }), ...services, security: {
    identity: createIdentityService({ config: idp.config() }), policy, catalog,...(storage?{storage}:{}),...(extra.sharingReader?{sharingReader:extra.sharingReader}:{}),
    ontology: createOntologyService({ catalog, cursorKey: key, policy }), search: createSearchService({ cursorKey: key, policyVersionKey: key, revalidate: searchRevalidators(catalog, createActionsService({ ontology: createOntologyService({ catalog, cursorKey: key, policy }), policy }), key),filters:searchFilters(catalog,policy),popularity:searchPopularity(catalog,policy,key) }),
  } }, onError: e => unexpected.push(e) });
  // The modules read the variable when registering (in the first request): it returns to the value of before only in close().
  const restoreScheduler = () => { if (options.scheduler) { if (previousScheduler === undefined) delete process.env.DATACUBE_JOBS_SYSTEM_DATABASE_URL; else process.env.DATACUBE_JOBS_SYSTEM_DATABASE_URL = previousScheduler; } };
  let home = '';
  for (const [tenant, ws] of [[A, WS], [A, 'ws-2'], [B, WS]]) await app.withTenant(tenant!, async s => {
    const ctx = adminContext(tenant!, ws!);
    for (const subjectId of ['ana', 'bob', 'admin']) await grantMembership(s, ctx, { workspaceId: ws!, subjectId, subjectKind: 'human', groups: subjectId === 'admin' ? ['admin'] : [] });
    await ensureWorkspaceHome(s, ws!, { subjectId: 'ana', email: 'ana@example.invalid' }, { principal: ctx.actor, requestId: 'dat100' });
    const rows = await s.query<{ asset_id: string }>("SELECT asset_id FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND workspace_role='home' AND owner_subject_id='ana'", [tenant, ws]);
    if (tenant === A && ws === WS) home = rows.rows[0]!.asset_id;
    for (const kind of ['file', 'project', 'notebook', 'app', 'query', 'tess_agent', 'automation', 'catalog', 'schema', 'connector', 'dataset']) await publishPolicy(s, ctx, {
      policyId: `ana-${kind}`, workspaceId: ws!, subject: { kind: 'human', id: 'ana' }, resource: { kind }, operations: ['create', 'read', 'write', 'execute'], allowedColumns: ['id'],
    });
  });
  let serial = 0;
  async function call(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body?: unknown, who: string | null = 'ana', headers: Record<string, string> = {}, tenant = A, workspace = WS) {
    const token = who ? await idp.token({ sub: who, tenant, workspace, scope: 'datacube.read',claims:{auth_time:Math.floor(Date.now()/1000)} }) : null;
    return api.inject({ method, url, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'idempotency-key': `dat100-${++serial}`, ...headers }, ...(body === undefined ? {} : { payload: body as object }) });
  }
  async function notebook(name = 'Análise') {
    const r = await call('POST', '/v1/notebooks', { name, parentId: home, language: 'python', cells });
    assert.equal(r.statusCode, 201, r.body); return r.json();
  }
  return { db, app, api, idp, catalog, policy, schedulables, home, call, notebook, async close() { try { await api.close(); await idp.stop(); await db.drop(); } finally { restoreScheduler(); } assert.deepEqual(unexpected, []); } };
}
export type Dat100World = Awaited<ReturnType<typeof dat100World>>;
