// World of testing queries with real PostgreSQL: the execution world (two tenants, python-sandbox engine), the duckdb engine, the catalog with fake publisher,
// the query services and the result publisher linked to the run commit. All recorded by the product functions with the application role.
import { randomBytes } from 'node:crypto';
import type { Database } from '@datacube/db';
import { createCatalogService, unwrap } from '@datacube/catalog';
import type { CatalogService } from '@datacube/catalog';
import { FakeSnapshotPublisher } from '@datacube/catalog/testing';
import type { LogicalColumn, LogicalSchema, Principal, ResourceRef, SnapshotRef, SnapshotCommit } from '@datacube/contracts-ts';
import { publishPolicy } from '@datacube/policy';
import { noPublication } from '@datacube/runs';
import { adminContext, seedDuckdbEngine } from '@datacube/runs/testing';
import type { SeededEngine } from '@datacube/runs/testing';
import { A, B, WS, buildWorld as buildRunsWorld, identityOf, worker } from '@datacube/runs/pg-world';
import type { World as RunsWorld } from '@datacube/runs/pg-world';
import { createQueriesService, createQueryResultPublisher } from '../../src/index.ts';
import type { QueriesService } from '../../src/index.ts';
import { allowQueries } from '../../src/testing.ts';

export { A, B, WS, identityOf, worker };
export const ctx = { requestId: 'req-queries' };

export const column = (name: string, type: LogicalColumn['type'], extra: Partial<LogicalColumn> = {}): LogicalColumn => ({ name, type, nullable: false, ...extra });
export const ordersSchema: LogicalSchema = { schemaVersion: 'v1', columns: [column('id', 'integer'), column('region', 'string'), column('amount', 'decimal', { precision: 12, scale: 2 }), column('secret', 'string', { nullable: true })] };
export const customersSchema: LogicalSchema = { schemaVersion: 'v1', columns: [column('id', 'integer'), column('region', 'string')] };

export interface QueriesWorld {
  runs: RunsWorld;
  app: Database;
  catalog: CatalogService;
  queries: QueriesService;
  clock: { current: Date };
  policyKey: Buffer;
  duck: Record<string, SeededEngine>;
  /** Creates a dataset with a confirmed snapshot; returns SnapshotRef (the version is `v1`). */
  dataset(tenant: string, name: string, schema: LogicalSchema, snapshotId?: string): Promise<{ id: string; snapshot: SnapshotRef }>;
  /** `analysts` group rules (consultations and dataset reading). */
  allow(tenant: string, datasets: Array<{ id: string; columns: string[]; rowFilterDigest?: string | null }>, group?: string): Promise<void>;
  close(): Promise<void>;
}

export async function buildWorld(): Promise<QueriesWorld> {
  const clock = { current: new Date('2026-10-22T12:00:00.000Z') };
  const policyKey = randomBytes(32);
  const cursorKey = randomBytes(32);
  const catalog = createCatalogService({ cursorKey, policy: { versionKey: policyKey, now: () => clock.current }, publisher: new FakeSnapshotPublisher(), now: () => clock.current });
  const runs = await buildRunsWorld({ clock, policyKey, publisher: createQueryResultPublisher(noPublication, { catalog, policy: { versionKey: policyKey, now: () => clock.current } }), config: { tenantMaxActiveRuns: 10, tenantMaxPendingRuns: 50 } });
  const app = runs.app;
  const duck: Record<string, SeededEngine> = {};
  for (const tenant of [A, B]) {
    duck[tenant] = await app.withTenant(tenant, async s => {
      const admin = adminContext(tenant, WS);
      await publishPolicy(s, admin, { policyId: 'admins-datasets', workspaceId: WS, subject: { kind: 'group', id: 'admins' }, resource: { kind: 'dataset' }, operations: ['create', 'read', 'write'], allowedColumns: ['id', 'region', 'amount', 'secret'] });
      await publishPolicy(s, admin, { policyId: 'writer-datasets', workspaceId: WS, subject: { kind: 'service', id: 'svc-writer' }, resource: { kind: 'dataset' }, operations: ['read', 'write'], allowedColumns: ['id', 'region', 'amount', 'secret'] });
      const seeded = await seedDuckdbEngine(s, admin, WS, { maxConcurrentRuns: 50, maxQueuedRuns: 50 });
      return seeded;
    });
  }
  const queries = createQueriesService({ runs: runs.runs, catalog, policy: { versionKey: policyKey, now: () => clock.current }, now: () => clock.current });
  const principal = (subject: string, tenant: string, kind: Principal['subjectKind'], groups: string[] = []) => identityOf(tenant, subject, { groups, kind });
  const world: QueriesWorld = {
    runs, app, catalog, queries, clock, policyKey, duck,
    async dataset(tenant, name, schema, snapshotId = 'snap-1') {
      const asset = await app.withTenant(tenant, async s => unwrap(await catalog.createAsset(s, principal('admin', tenant, 'human', ['admins']), { parent: null, kind: 'dataset', name, classification: 'internal' }, `key-${name}-${Math.random()}`, ctx)));
      const id = asset.ref.id;
      const receipt = await app.withTenant(tenant, async s => unwrap(await catalog.commitSnapshot(s, principal('svc-writer', tenant, 'service'), {
        commit: {
          dataset: { tenantId: tenant, workspaceId: WS, kind: 'dataset', id, version: 'r1' }, expectedSnapshotId: null, newSnapshotId: snapshotId, metadataDigest: `sha256:${'1'.repeat(64)}`,
          runId: `seed-${name}`, attemptId: 'attempt-1', fencingToken: 1, idempotencyKey: `commit-${name}`, validatedOutputDigest: `sha256:${'2'.repeat(64)}`,
        } satisfies SnapshotCommit,
        schema, format: 'iceberg', physicalBinding: { tenantId: tenant, workspaceId: WS, kind: 'iceberg-binding', id: `binding-${id}`, version: 'v1' } as ResourceRef,
      }, ctx)));
      return { id, snapshot: receipt.outputs[0]! };
    },
    allow: (tenant, datasets, group = 'analysts') => app.withTenant(tenant, s => allowQueries(s, adminContext(tenant, WS), WS, group, datasets)),
    close: () => runs.close(),
  };
  return world;
}
