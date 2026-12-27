// Restore Database Test World: Real PostgreSQL (application role without BYPASSRLS), logical catalog with fake publisher, search,
// and the administrator connection that the restore tool uses. Datasets are created by the catalog service, as the product does.
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { createTestDb } from '@datacube/db/pg-helpers';
import type { TestDb } from '@datacube/db/pg-helpers';
import type { Database, TenantSession } from '@datacube/db';
import type { LogicalColumn, LogicalSchema, Principal, SnapshotCommit, WorkspaceAsset } from '@datacube/contracts-ts';
import type { ResolvedIdentity } from '@datacube/identity';
import { publishPolicy } from '@datacube/policy';
import { createSearchService, indexUpsert, searchItemKey, type RevalidateCheck } from '@datacube/search';
import type { SearchService } from '@datacube/search';
import { createCatalogService, Denied, unwrap } from '@datacube/catalog';
import type { CatalogService } from '@datacube/catalog';
import { FakeSnapshotPublisher } from '@datacube/catalog/testing';

export const A = 'tenant-a';
export const B = 'tenant-b';
export const WS = 'ws';
export const ctx = { requestId: 'req-backup' };

const principal = (subject: string, tenant: string, kind: Principal['subjectKind'] = 'human', groups: string[] = []): Principal => ({
  tenantId: tenant, workspaceId: WS, subjectId: subject, subjectKind: kind, groups, purpose: 'interactive', sessionExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
});
const identityOf = (who: Principal): ResolvedIdentity => ({ principal: who, delegate: null, token: { jti: null, sid: null, fingerprint: 'f'.repeat(64), expiresAt: 0 } });
export const human = (subject: string, tenant = A, groups: string[] = []): ResolvedIdentity => identityOf(principal(subject, tenant, 'human', groups));

const col = (name: string, type: LogicalColumn['type']): LogicalColumn => ({ name, type, nullable: false });
export const schema: LogicalSchema = { schemaVersion: 'v1', columns: [col('id', 'integer'), col('name', 'string')] };

export interface BackupWorld {
  testDb: TestDb;
  app: Database;
  catalog: CatalogService;
  search: SearchService;
  /** Administrator connection (migration role, ignores RLS), open; the restore tool uses this. */
  admin: pg.Client;
  run<T>(tenant: string, fn: (session: TenantSession) => Promise<T>): Promise<T>;
  /** Creates a dataset (active + search index) and confirms the `snapshotId` snapshot; returns the dataset id. */
  dataset(tenant: string, name: string, snapshotId?: string): Promise<string>;
  /** New snapshot on the current one. */
  commit(tenant: string, datasetId: string, snapshotId: string, expected: string | null): Promise<void>;
  tombstone(tenant: string, datasetId: string): Promise<void>;
  /** Search as `ana` (reads all datasets of the tenant). */
  find(tenant: string, q?: string, cursor?: string, limit?: number): Promise<{ ids: string[]; next: string | null }>;
  close(): Promise<void>;
}

export async function buildBackupWorld(): Promise<BackupWorld> {
  const testDb = await createTestDb();
  const app = testDb.openApp(6);
  const policyKey = randomBytes(32);
  const cursorKey = randomBytes(32);
  const catalog = createCatalogService({ cursorKey, policy: { versionKey: policyKey }, publisher: new FakeSnapshotPublisher() });
  // Catalog assets enter the index with the revalidation 'catalog-resource'; without the door, the search refuses all (complete composition in api/src/search-revalidators.ts).
  const catalogResource: RevalidateCheck = async (session, identity, items) =>
    new Set((await Promise.all(items.map(async item => (await catalog.getAsset(session, identity, item.id, ctx)) instanceof Denied ? null : searchItemKey(item)))).filter((key): key is string => key !== null));
  const search = createSearchService({ cursorKey, policyVersionKey: policyKey, revalidate: { 'catalog-resource': catalogResource } });
  const run = <T>(tenant: string, fn: (session: TenantSession) => Promise<T>) => app.withTenant(tenant, fn);
  const installer = (tenant: string) => principal('system-installer', tenant, 'service');
  for (const tenant of [A, B]) {
    await run(tenant, async session => {
      const actor = { actor: installer(tenant), requestId: 'seed' };
      await publishPolicy(session, actor, { policyId: 'admins', workspaceId: WS, subject: { kind: 'group', id: 'admins' }, resource: { kind: 'dataset' }, operations: ['create', 'read', 'write', 'delete'], allowedColumns: ['id', 'name'] });
      await publishPolicy(session, actor, { policyId: 'writer', workspaceId: WS, subject: { kind: 'service', id: 'svc-writer' }, resource: { kind: 'dataset' }, operations: ['read', 'write'], allowedColumns: ['id', 'name'] });
      await publishPolicy(session, actor, { policyId: 'ana-read', workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'dataset' }, operations: ['read'], allowedColumns: ['id', 'name'] });
    });
  }
  const admin = new pg.Client({ connectionString: testDb.adminUrl });
  admin.on('error', () => {});
  await admin.connect();
  const asAdmin = (tenant: string) => human('admin', tenant, ['admins']);
  const writer = (tenant: string) => identityOf(principal('svc-writer', tenant, 'service'));
  const commit = (tenant: string, datasetId: string, snapshotId: string, expected: string | null) => run(tenant, async session => {
    unwrap(await catalog.commitSnapshot(session, writer(tenant), {
      commit: {
        dataset: { tenantId: tenant, workspaceId: WS, kind: 'dataset', id: datasetId, version: 'r1' },
        expectedSnapshotId: expected,
        newSnapshotId: snapshotId,
        metadataDigest: `sha256:${'1'.repeat(64)}`,
        runId: 'run-1',
        attemptId: 'attempt-1',
        fencingToken: 1,
        idempotencyKey: `commit-${datasetId}-${snapshotId}`,
        validatedOutputDigest: `sha256:${'2'.repeat(64)}`,
      } satisfies SnapshotCommit,
      schema,
      format: 'iceberg',
      physicalBinding: { tenantId: tenant, workspaceId: WS, kind: 'iceberg-binding', id: `binding-${datasetId}`, version: 'v1' },
    }, ctx));
  });
  return {
    testDb, app, catalog, search, admin, run, commit,
    async dataset(tenant, name, snapshotId = 's1') {
      const asset = await run(tenant, async session => unwrap<WorkspaceAsset>(await catalog.createAsset(session, asAdmin(tenant), { parent: null, kind: 'dataset', name, classification: 'internal' }, `key-${name}-${randomBytes(4).toString('hex')}`, ctx)));
      await commit(tenant, asset.ref.id, snapshotId, null);
      return asset.ref.id;
    },
    tombstone: (tenant, datasetId) => run(tenant, async session => { unwrap(await catalog.tombstoneAsset(session, asAdmin(tenant), datasetId, 'user_request', ctx)); }),
    find: (tenant, q, cursor, limit = 100) => run(tenant, async session => {
      const page = await search.query(session, human('ana', tenant), { ...(q ? { q } : {}), ...(cursor ? { cursor } : {}), limit }, ctx);
      return { ids: page.items.map(item => item.resource.id), next: page.page.nextCursor };
    }),
    async close() {
      await admin.end().catch(() => {});
      await testDb.drop();
    },
  };
}

export { indexUpsert };
