// Real PostgreSQL ontology testing world: two tenants, application role (datacube_app, without BYPASSRLS), policy rules
// published along the product path (publishPolicy), catalog with fake publisher and snapshot reader in memory. The tests call the
// direct service, with the Main mounted by hand (identity resolution has its own tests).
import { randomBytes } from 'node:crypto';
import { createTestDb } from '@datacube/db/pg-helpers';
import type { TestDb } from '@datacube/db/pg-helpers';
import type { Database, TenantSession } from '@datacube/db';
import { Refusal } from '@datacube/contracts-ts';
import type { CommitReceipt, LogicalSchema, ObjectTypeVersion, Principal, ResourceRef, TypedValue } from '@datacube/contracts-ts';
import type { ResolvedIdentity } from '@datacube/identity';
import { publishPolicy } from '@datacube/policy';
import type { PolicyRuleInput } from '@datacube/policy';
import { createCatalogService, registerRowFilter, unwrap } from '@datacube/catalog';
import { Denied, type CatalogService } from '@datacube/catalog';
import { FakeSnapshotPublisher } from '@datacube/catalog/testing';
import { createSearchService, searchItemKey, type RevalidateCheck } from '@datacube/search';
import type { SearchService } from '@datacube/search';
import { createOntologyService, objectLiveCheck } from '../../src/index.ts';
import type { OntologyService } from '../../src/index.ts';
import { fixtureDatasets, fixtureRows, fixtureSchemas, fixtureTypes } from '../../src/fixture.ts';
import type { FixtureDataset } from '../../src/fixture.ts';
import { MemorySnapshotReader, emitSnapshotCommitted } from '../../src/testing.ts';

export const A = 'tenant-a';
export const B = 'tenant-b';
export const WS = 'ws';

export const digestOf = (c: string): string => `sha256:${c.repeat(64)}`;
export const ctx = { requestId: 'req-ontology' };

export const principal = (subject: string, tenant = A, kind: Principal['subjectKind'] = 'human', groups: string[] = [], purpose = 'interactive'): Principal => ({
  tenantId: tenant,
  workspaceId: WS,
  subjectId: subject,
  subjectKind: kind,
  groups,
  purpose,
  sessionExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
});
export const identityOf = (who: Principal, delegate: ResolvedIdentity['delegate'] = null): ResolvedIdentity => ({ principal: who, delegate, token: { jti: null, sid: null, fingerprint: 'f'.repeat(64), expiresAt: 0 } });
export const human = (subject: string, tenant = A, groups: string[] = [], purpose = 'interactive'): ResolvedIdentity => identityOf(principal(subject, tenant, 'human', groups, purpose));
export const service = (subject: string, tenant = A): ResolvedIdentity => identityOf(principal(subject, tenant, 'service'));

export const str = (value: string): TypedValue => ({ type: 'string', value });
export const int = (value: number): TypedValue => ({ type: 'integer', value: String(value) });
export const dec = (value: string): TypedValue => ({ type: 'decimal', value });
export const day = (value: string): TypedValue => ({ type: 'date', value });
export const nul: TypedValue = { type: 'null', value: null };

/** All columns and properties of fixture (which the full read policy of the modeler and readers releases). */
export const everyOrderColumn = ['orderId', 'customerId', 'supplierId', 'status', 'amount', 'region', 'orderedAt', 'promisedDate', 'priority'];
export const everyCustomerColumn = ['customerId', 'name', 'segment', 'region', 'creditLimit', 'contactEmail'];
export const everySupplierColumn = ['supplierId', 'name', 'country', 'rating'];
export const everyDeliveryColumn = ['deliveryId', 'orderId', 'carrier', 'promisedDate', 'operationalDate', 'delayDays', 'isLate'];
const everyDatasetColumn = [...new Set(Object.values(fixtureSchemas).flatMap(schema => schema.columns.map(column => column.name)))];

export interface World {
  testDb: TestDb;
  app: Database;
  publisher: FakeSnapshotPublisher;
  catalog: CatalogService;
  ontology: OntologyService;
  search: SearchService;
  reader: MemorySnapshotReader;
  clock: { current: Date };
  policyKey: Buffer;
  cursorKey: Buffer;
  run<T>(tenant: string, fn: (session: TenantSession) => Promise<T>): Promise<T>;
  rule(tenant: string, spec: Omit<PolicyRuleInput, 'workspaceId'>): Promise<void>;
  /** Creates the dataset (admin) asset and returns id. */
  dataset(tenant: string, name: string): Promise<string>;
  /** Dataset (svc-writer) snapshot commit, save the event in the outbox and sow the reader with the lines. Return the receipt. */
  commit(tenant: string, datasetId: string, spec: { expected: string | null; next: string; rows: TypedValue[][]; schema: LogicalSchema; emit?: boolean; digestChar?: string; key?: string }): Promise<CommitReceipt>;
  /** Create the four datasets of fixture, commit the first snapshot (s1) of each and issue the events. */
  seedDatasets(tenant: string): Promise<Record<FixtureDataset, CommitReceipt>>;
  /** Creates the four fixture types as the modeler. */
  seedTypes(tenant: string): Promise<ObjectTypeVersion[]>;
  /** Creates a type by ObjectTypeRequest as the modeler and returns the version (launches the refusal if any). */
  createType(tenant: string, request: unknown, key?: string): Promise<ObjectTypeVersion>;
  /** Design everything that is pending in the outbox and return the summary (failure if any pair failed). */
  project(tenant: string): Promise<Awaited<ReturnType<OntologyService['projectPending']>>>;
  close(): Promise<void>;
}

export const modeler = (tenant = A): ResolvedIdentity => human('modeler', tenant, ['modelers']);

export async function buildWorld(options: { cursorTtlSeconds?: number; publishObjects?: number } = {}): Promise<World> {
  const testDb = await createTestDb();
  const app = testDb.openApp(8);
  const publisher = new FakeSnapshotPublisher();
  const reader = new MemorySnapshotReader();
  const clock = { current: new Date() };
  const policyKey = randomBytes(32);
  const cursorKey = randomBytes(32);
  const catalog = createCatalogService({ cursorKey, policy: { versionKey: policyKey }, publisher, now: () => clock.current });
  const ontology = createOntologyService({ cursorKey, policy: { versionKey: policyKey }, catalog, reader, now: () => clock.current, ...(options.cursorTtlSeconds ? { cursorTtlSeconds: options.cursorTtlSeconds } : {}), ...(options.publishObjects === undefined ? {} : { publishObjects: options.publishObjects }) });
  // The search does not know the ontology: the living conference of objects is the door that the ontology package exposes, registered here as the API does.
  // Catalog assets (apps, queries, folders) enter the index with the revalidation 'catalog-resource': without the port, the search refuses them all.
  // Here it only checks the reading by Catalog; the complete composition of the API is in api/src/search-revalidators.ts.
  const catalogResource: RevalidateCheck = async (session, identity, items) =>
    new Set((await Promise.all(items.map(async item => (await catalog.getAsset(session, identity, item.id, ctx)) instanceof Denied ? null : searchItemKey(item)))).filter((key): key is string => key !== null));
  const search = createSearchService({ cursorKey, policyVersionKey: policyKey, now: () => clock.current, live: { [objectLiveCheck]: (session, workspaceId, ids) => ontology.liveObjects(session, workspaceId, ids) }, revalidate: { 'catalog-resource': catalogResource } });
  const installer = (tenant: string): Principal => principal('system-installer', tenant, 'service');
  const run = <T>(tenant: string, fn: (session: TenantSession) => Promise<T>) => app.withTenant(tenant, fn);
  const rule = (tenant: string, spec: Omit<PolicyRuleInput, 'workspaceId'>) => run(tenant, s => publishPolicy(s, { actor: installer(tenant), requestId: 'seed' }, { ...spec, workspaceId: WS })).then(() => undefined);
  for (const tenant of [A, B]) {
    await rule(tenant, { policyId: 'admins-datasets', subject: { kind: 'group', id: 'admins' }, resource: { kind: 'dataset' }, operations: ['create', 'read', 'write', 'delete'], allowedColumns: everyDatasetColumn });
    await rule(tenant, { policyId: 'writer-datasets', subject: { kind: 'service', id: 'svc-writer' }, resource: { kind: 'dataset' }, operations: ['read', 'write'], allowedColumns: everyDatasetColumn });
    // The modeler defines types (criar/escrever/ler) and reads datasets of full origin (without line filter).
    await rule(tenant, { policyId: 'modelers-datasets', subject: { kind: 'group', id: 'modelers' }, resource: { kind: 'dataset' }, operations: ['read'], allowedColumns: everyDatasetColumn });
    await rule(tenant, { policyId: 'modelers-types', subject: { kind: 'group', id: 'modelers' }, resource: { kind: 'object-type' }, operations: ['create', 'read', 'write'], allowedColumns: [...new Set([...everyOrderColumn, ...everyCustomerColumn, ...everySupplierColumn, ...everyDeliveryColumn])] });
  }
  const asAdmin = (tenant: string) => human('admin', tenant, ['admins']);
  let counter = 0;
  const world: World = {
    testDb, app, publisher, catalog, ontology, search, reader, clock, policyKey, cursorKey, run, rule,
    dataset: (tenant, name) => run(tenant, async s => unwrap(await catalog.createAsset(s, asAdmin(tenant), { parent: null, kind: 'dataset', name, classification: 'internal' }, `key-${name}-${tenant}-${Math.random()}`, ctx))).then(asset => asset.ref.id),
    async commit(tenant, datasetId, spec) {
      const receipt = await run(tenant, async s => unwrap(await catalog.commitSnapshot(s, service('svc-writer', tenant), {
        commit: {
          dataset: { tenantId: tenant, workspaceId: WS, kind: 'dataset', id: datasetId, version: 'r1' } as ResourceRef,
          expectedSnapshotId: spec.expected,
          newSnapshotId: spec.next,
          metadataDigest: digestOf(spec.digestChar ?? '1'),
          runId: `run-${datasetId}-${spec.next}`,
          attemptId: 'attempt-1',
          fencingToken: 1,
          idempotencyKey: spec.key ?? `commit-${datasetId}-${spec.next}`,
          validatedOutputDigest: digestOf('2'),
        },
        schema: spec.schema,
        format: 'iceberg',
        physicalBinding: { tenantId: tenant, workspaceId: WS, kind: 'iceberg-binding', id: `binding-${datasetId}`, version: 'v1' },
      }, ctx)));
      reader.seed({ tenantId: tenant, workspaceId: WS }, datasetId, spec.next, spec.rows);
      if (spec.emit !== false) await run(tenant, s => emitSnapshotCommitted(s, { workspaceId: WS, receipt, requestId: `commit-${++counter}` }));
      return receipt;
    },
    async seedDatasets(tenant) {
      const rows = fixtureRows();
      const receipts = {} as Record<FixtureDataset, CommitReceipt>;
      for (const name of Object.keys(fixtureDatasets) as FixtureDataset[]) {
        const id = await world.dataset(tenant, fixtureDatasets[name]);
        receipts[name] = await world.commit(tenant, id, { expected: null, next: 's1', rows: rows[name], schema: fixtureSchemas[name] });
        datasetIds.set(`${tenant}/${name}`, id);
      }
      return receipts;
    },
    async seedTypes(tenant) {
      const types = fixtureTypes({ tenantId: tenant, workspaceId: WS }, datasetIdsOf(tenant));
      const created: ObjectTypeVersion[] = [];
      for (const key of ['customer', 'supplier', 'order', 'delivery'] as const) created.push(await world.createType(tenant, types[key]));
      return created;
    },
    async createType(tenant, request, key) {
      return run(tenant, async s => unwrap(await ontology.createType(s, modeler(tenant), request, key ?? `type-${Math.random()}`, ctx)));
    },
    async project(tenant) {
      const summary = await run(tenant, s => ontology.projectPending(s, { requestId: 'req-projection' }));
      if (summary.failed.length) throw new Error(`projection failed: ${JSON.stringify(summary.failed)}`);
      return summary;
    },
    async close() {
      await testDb.drop();
    },
  };
  return world;
}

/** Real id of each dataset of fixture in the tenant (the catalog generates the asset id). */
export const datasetIdsOf = (tenant: string): Record<FixtureDataset, string> => Object.fromEntries((Object.keys(fixtureDatasets) as FixtureDataset[]).map(name => [name, datasetIds.get(`${tenant}/${name}`) ?? name])) as Record<FixtureDataset, string>;
const datasetIds = new Map<string, string>();
export const datasetIdOf = (tenant: string, name: FixtureDataset): string => datasetIds.get(`${tenant}/${name}`)!;

export async function refusalOf(promise: Promise<unknown>): Promise<Refusal> {
  try {
    const value = await promise;
    if (value && typeof value === 'object' && 'refusal' in value) return (value as Denied).refusal;
  } catch (error) {
    if (error instanceof Refusal) return error;
    throw error;
  }
  throw new Error('I was hoping for a refusal.');
}

export { registerRowFilter, unwrap };
