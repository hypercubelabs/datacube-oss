// Real PostgreSQL test world: two tenants, each with python-sandbox engine, pool, runtime and published
// functions, and policy rules. All recorded by product functions with application role (datacube_app).
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createTestDb } from '@datacube/db/pg-helpers';
import type { TestDb } from '@datacube/db/pg-helpers';
import type { Database } from '@datacube/db';
import { Refusal } from '@datacube/contracts-ts';
import type { Budget, ExecutionRequest, Principal, ResourceRef } from '@datacube/contracts-ts';
import type { ResolvedIdentity } from '@datacube/identity';
import { grantMembership } from '@datacube/identity';
import { publishPolicy } from '@datacube/policy';
import { createRunsService } from '../../src/index.ts';
import type { CommitPublisher, Outcome, OutputCatalog, RunsConfig, RunsService, SecretCatalog, ServiceActor } from '../../src/index.ts';
import { adminContext, publishFunction, requestFor, seedPythonEngine } from '../../src/testing.ts';
import type { SeededEngine } from '../../src/testing.ts';

export const A = 'tenant-a';
export const B = 'tenant-b';
export const WS = 'ws-1';
export const worker: ServiceActor = { subjectId: 'svc-dispatcher', workerId: 'worker-1' };

export function identityOf(tenantId: string, subjectId: string, options: { groups?: string[]; workspaceId?: string; kind?: 'human' | 'service'; delegate?: string } = {}): ResolvedIdentity {
  const principal: Principal = {
    tenantId, workspaceId: options.workspaceId ?? WS, subjectId, subjectKind: options.kind ?? 'human', groups: options.groups ?? ['analysts'], purpose: 'interactive',
    sessionExpiresAt: new Date(Date.now() + 3_600_000).toISOString(), ...(options.delegate ? { delegatedSubjectId: options.delegate } : {}),
  };
  return { principal, delegate: options.delegate ? { subjectId: options.delegate, groups: [] } : null, token: { jti: null, sid: null, fingerprint: 'f'.repeat(64), expiresAt: Math.floor(Date.now() / 1000) + 3600 } };
}

export interface TenantSetup {
  seeded: SeededEngine;
  sum: ResourceRef;
  other: ResourceRef;
}

export interface World {
  testDb: TestDb;
  app: Database;
  runs: RunsService;
  clock: { current: Date };
  /** Key to the policy version of this world (other services that decide politics, such as catalogues, use the same). */
  policyKey: Buffer;
  tenants: Record<string, TenantSetup>;
  advance(seconds: number): void;
  /** Submit as `who` (default: ana, from the analysissts group) and return Outcome. */
  submit(tenant: string, key: string, request?: Partial<ExecutionRequest>, who?: ResolvedIdentity): Promise<Outcome<{ run: import('@datacube/contracts-ts').Run; replay: boolean }>>;
  /** Submit and demand acceptance. */
  accepted(tenant: string, key: string, request?: Partial<ExecutionRequest>, who?: ResolvedIdentity): Promise<import('@datacube/contracts-ts').Run>;
  claim(tenant: string, actor?: ServiceActor): ReturnType<RunsService['claim']>;
  close(): Promise<void>;
}

export function must<T>(outcome: Outcome<T>): T {
  assert.ok(outcome.ok, outcome.ok ? '' : `recusa inesperada: ${outcome.refusal.status} ${outcome.refusal.code}`);
  return outcome.value;
}

/** The operation is refused with this status and code: both as Returned Outcome (already confirmed audit) and as Launched Refusal. */
export async function refused<T>(operation: Promise<Outcome<T>>, status: number, code: string): Promise<void> {
  try {
    const outcome = await operation;
    assert.ok(!outcome.ok, 'I was hoping you\'d say no.');
    assert.deepEqual([outcome.refusal.status, outcome.refusal.code], [status, code]);
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    assert.deepEqual([error.status, error.code], [status, code]);
  }
}

export async function buildWorld(options: { config?: Partial<RunsConfig>; publisher?: CommitPublisher; secrets?: SecretCatalog; outputs?: OutputCatalog; budget?: Partial<Budget>; policyKey?: Buffer; clock?: { current: Date } } = {}): Promise<World> {
  // Computer capacity of the installation (compose defines the three; without them the intake responds 503 compute.capacity).
  // It only fills out what the test did not define: 8 GiB for 2 simultaneous runs covers the sown pools and the pool of 2 GiB of the limit test.
  process.env.DATACUBE_COMPUTE_MEMORY_BYTES ??= String(8 * 1024 ** 3);
  process.env.DATACUBE_COMPUTE_MAX_CONCURRENT_RUNS ??= '2';
  process.env.DATACUBE_MAX_PARALLEL ??= process.env.DATACUBE_COMPUTE_MAX_CONCURRENT_RUNS;
  const testDb = await createTestDb();
  const app = testDb.openApp(8);
  const clock = options.clock ?? { current: new Date('2026-10-22T12:00:00.000Z') };
  const versionKey = options.policyKey ?? randomBytes(32);
  const runs = createRunsService({
    now: () => clock.current,
    policy: { versionKey, now: () => clock.current },
    config: { leaseSeconds: 30, maxAttempts: 3, tenantMaxPendingRuns: 6, tenantMaxActiveRuns: 2, ...options.config },
    ...(options.publisher ? { publisher: options.publisher } : {}),
    ...(options.secrets ? { secrets: options.secrets } : {}),
    ...(options.outputs ? { outputs: options.outputs } : {}),
  });
  const tenants: Record<string, TenantSetup> = {};
  for (const tenant of [A, B]) {
    tenants[tenant] = await app.withTenant(tenant, async s => {
      const ctx = adminContext(tenant, WS);
      for(const subjectId of ['ana','bia','carol','dana','rita']) await grantMembership(s,ctx,{workspaceId:WS,subjectId,subjectKind:'human',groups:['analysts']});
      const seeded = await seedPythonEngine(s, ctx, WS);
      const sum = await publishFunction(s, ctx, WS, { id: 'fn-sum', source: 'def main(p, s):\n    return {"sum": 1}\n' });
      const other = await publishFunction(s, ctx, WS, { id: 'fn-other', source: 'def main(p, s):\n    return {}\n', kind: 'notebook' });
      // analysis: perform actions and notebooks, read engine and pool. Other groups: nothing (deny by default).
      await publishPolicy(s, ctx, { policyId: 'analysts-execute-actions', workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'action' }, operations: ['execute'] });
      await publishPolicy(s, ctx, { policyId: 'analysts-execute-fn-other', workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'notebook', id: 'fn-other' }, operations: ['execute'] });
      await publishPolicy(s, ctx, { policyId: 'analysts-read-engines', workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'engine' }, operations: ['read'] });
      await publishPolicy(s, ctx, { policyId: 'analysts-read-pools', workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'compute_pool' }, operations: ['read','execute'] });
      return { seeded, sum, other };
    });
  }
  const world: World = {
    testDb, app, runs, clock, policyKey: versionKey, tenants,
    advance: seconds => { clock.current = new Date(clock.current.getTime() + seconds * 1000); },
    submit: (tenant, key, request = {}, who = identityOf(tenant, 'ana')) =>
      app.withTenant(tenant, s => runs.submit(s, who, { ...requestFor(tenants[tenant]!.sum, tenants[tenant]!.seeded.runtime, { budget: options.budget ?? {} }), ...request }, { key, requestId: `req-${key}` }), { subject: who.principal.subjectId }),
    accepted: async (tenant, key, request, who) => must(await world.submit(tenant, key, request, who)).run,
    claim: (tenant, actor = worker) => app.withTenant(tenant, s => runs.claim(s, actor, { requestId: 'req-claim' })),
    close: async () => { await testDb.drop(); },
  };
  return world;
}
