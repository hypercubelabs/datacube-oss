// Running route testing world: two tenants with python-sandbox engine, pool, runtime and functions, people and service
// accounts in the actual PostgreSQL, the IdP test in process and API mounted with a controllable execution clock.
import { randomBytes } from 'node:crypto';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { createTestDb } from '@datacube/db/pg-helpers';
import type { TestDb } from '@datacube/db/pg-helpers';
import type { Database } from '@datacube/db';
import type { Principal } from '@datacube/contracts-ts';
import { createIdentityService, grantMembership } from '@datacube/identity';
import { TestIdp } from '@datacube/identity/testing';
import type { TokenSpec } from '@datacube/identity/testing';
import { publishPolicy } from '@datacube/policy';
import { createSearchService } from '@datacube/search';
import { createRunsService } from '@datacube/runs';
import type { RunsConfig, RunsService } from '@datacube/runs';
import { adminContext, publishFunction, seedPythonEngine } from '@datacube/runs/testing';
import type { SeededEngine } from '@datacube/runs/testing';
import { buildApp } from '../../src/index.ts';

export const A = 'tenant-a';
export const B = 'tenant-b';
export const WS = 'ws-1';

const installer = (tenantId: string): Principal => adminContext(tenantId, WS).actor;

export interface Reply {
  status: number;
  body: any;
  raw: string;
  headers: Record<string, any>;
}

export interface RunsWorld {
  testDb: TestDb;
  app: Database;
  idp: TestIdp;
  fastify: FastifyInstance;
  runs: RunsService;
  /** The execution service clock (lease, deadlines); the signature of the tokens follows the actual clock. */
  clock: { current: Date };
  unexpected: unknown[];
  seeded: Record<string, SeededEngine>;
  user(sub: string, tenant?: string): Promise<string>;
  service(sub?: string, tenant?: string): Promise<string>;
  token(spec: TokenSpec): Promise<string>;
  req(method: 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'PUT', url: string, token: string | null, options?: { body?: unknown; headers?: Record<string, string> }): Promise<Reply>;
  advance(seconds: number): void;
  close(): Promise<void>;
}

const sum = 'def main(p, s):\n    return {"ok": True}\n';

export interface RunsWorldOptions {
  /** Real timepiece (`clock.current` is read on time) instead of controllable. Docker proofs use real. */
  realClock?: boolean;
  config?: Partial<RunsConfig>;
}

export async function buildRunsWorld(options: RunsWorldOptions = {}): Promise<RunsWorld> {
  const testDb = await createTestDb();
  const app = testDb.openApp(8);
  const idp = await TestIdp.start();
  const clock: { current: Date } = { current: new Date() };
  if (options.realClock) Object.defineProperty(clock, 'current', { get: () => new Date(), set: () => {} });
  const versionKey = randomBytes(32);
  const runs = createRunsService({ now: () => clock.current, policy: { versionKey, now: () => clock.current }, config: { leaseSeconds: 30, tenantMaxPendingRuns: 50, tenantMaxActiveRuns: 5, ...options.config } });
  const identity = createIdentityService({ config: idp.config() });
  const unexpected: unknown[] = [];
  const fastify = buildApp({
    context: { readiness: [], db: app, security: { identity, search: createSearchService({ cursorKey: randomBytes(32), policyVersionKey: versionKey }), policy: { versionKey, now: () => clock.current } }, runs },
    onError: error => unexpected.push(error),
  });
  const seeded: Record<string, SeededEngine> = {};
  for (const tenant of [A, B]) {
    await app.withTenant(tenant, async s => {
      const ctx = adminContext(tenant, WS);
      const grant = (subjectId: string, subjectKind: 'human' | 'service', groups: string[] = []) => grantMembership(s, { actor: installer(tenant), requestId: 'seed' }, { workspaceId: WS, subjectId, subjectKind, groups });
      await grant('ana', 'human', ['analysts']);
      await grant('bob', 'human');
      await grant('carol', 'human', ['analysts']);
      await grant('svc-dispatcher', 'service');
      await grant('svc-other', 'service');
      seeded[tenant] = await seedPythonEngine(s, ctx, WS, { usersCanUse: false });
      await publishFunction(s, ctx, WS, { id: 'fn-sum', source: sum });
      await publishPolicy(s, ctx, { policyId: 'analysts-execute', workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'action' }, operations: ['execute'] });
      await publishPolicy(s, ctx, { policyId: 'analysts-read-config', workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'engine' }, operations: ['read'] });
      await publishPolicy(s, ctx, { policyId: 'analysts-read-pools', workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'compute_pool' }, operations: ['read','execute'] });
    });
  }
  const call = async (promise: Promise<LightMyRequestResponse>): Promise<Reply> => {
    const response = await promise;
    let body: any;
    try { body = JSON.parse(response.body); } catch { body = undefined; }
    return { status: response.statusCode, body, raw: response.body, headers: response.headers as Record<string, any> };
  };
  return {
    testDb, app, idp, fastify, runs, clock, unexpected, seeded,
    token: spec => idp.token(spec),
    user: (sub, tenant = A) => idp.token({ sub, tenant, scope: 'datacube.read' }),
    service: (sub = 'svc-dispatcher', tenant = A) => idp.token({ sub, tenant, scope: 'datacube.internal' }),
    req: (method, url, token, options = {}) => call(fastify.inject({
      method, url,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(options.body !== undefined ? { 'content-type': 'application/json' } : {}), ...options.headers },
      ...(options.body !== undefined ? { payload: typeof options.body === 'string' ? options.body : JSON.stringify(options.body) } : {}),
    })),
    advance: seconds => { clock.current = new Date(clock.current.getTime() + seconds * 1000); },
    async close() {
      await fastify.close();
      await idp.stop();
      await testDb.drop();
    },
  };
}
