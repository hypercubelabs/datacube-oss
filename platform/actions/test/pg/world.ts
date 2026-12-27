// Real PostgreSQL stock testing world: two tenants, application role (datacube_app, without BYPASSRLS), policy rules published by product path
// (publishPolicy), catalog with fake publisher, ontology with the fixture of the projected DAT-41 (Customer, Supplier, Order, Delivery) and the action service.
// The tests call the direct service, with Main mounted by hand (identity resolution has its own tests and API has its own).
//   modeler defines types and records actions (read and write everything of ontology; `create` and `read` in every
//   action) ana, bia planners: leem Delivery, write operationalDate and read, propose, approve and invoke all action read
//   readers: reads Delivery and reads actions, nothing more
//   svc-tess service of Tess: reads Delivery, writes operationalDate, reads and proposes action (DO NOT approve or invoke in politics; even if it could, the code
//   refuses) svc-ops service alone with all permissions on actions: proves that service does not approve or invoke even with the policy in favor
//   zoe planner of tenant B (the same rules, other tenant)
import { randomBytes } from 'node:crypto';
import { createTestDb } from '@datacube/db/pg-helpers';
import type { TestDb } from '@datacube/db/pg-helpers';
import type { Database, TenantSession } from '@datacube/db';
import { Refusal } from '@datacube/contracts-ts';
import type { ActionDefinition, ActionInvocation, ActionProposal, Approval, CommitReceipt, LogicalSchema, ObjectRef, Principal, ResourceRef, TypedValue } from '@datacube/contracts-ts';
import type { ResolvedIdentity } from '@datacube/identity';
import { publishPolicy } from '@datacube/policy';
import type { PolicyRuleInput } from '@datacube/policy';
import { createCatalogService, unwrap } from '@datacube/catalog';
import type { CatalogService, Denied } from '@datacube/catalog';
import { FakeSnapshotPublisher } from '@datacube/catalog/testing';
import { createOntologyService } from '@datacube/ontology';
import type { OntologyService } from '@datacube/ontology';
import { fixtureDatasets, fixtureRows, fixtureSchemas, fixtureTypes } from '@datacube/ontology/fixture';
import type { FixtureDataset } from '@datacube/ontology/fixture';
import { MemorySnapshotReader, emitSnapshotCommitted } from '@datacube/ontology/testing';
import { createActionsService } from '../../src/index.ts';
import type { ActionsService, Versioned } from '../../src/index.ts';
import { deliveryDateAction, deliveryDateActionId } from '../../src/fixture.ts';

export const A = 'tenant-a';
export const B = 'tenant-b';
export const WS = 'ws';
export const ctx = { requestId: 'req-actions' };
export const digestOf = (c: string): string => `sha256:${c.repeat(64)}`;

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
export const human = (subject: string, tenant = A, groups: string[] = []): ResolvedIdentity => identityOf(principal(subject, tenant, 'human', groups));
export const service = (subject: string, tenant = A): ResolvedIdentity => identityOf(principal(subject, tenant, 'service'));
/** The Tess acting on behalf of one person: the subject is the person and the service is the delegate (token with `act`). */
export const asTess = (person: string, tenant = A, groups: string[] = ['planners']): ResolvedIdentity => identityOf(principal(person, tenant, 'human', groups), { subjectId: 'svc-tess', groups: [] });

export const str = (value: string): TypedValue => ({ type: 'string', value });
export const day = (value: string): TypedValue => ({ type: 'date', value });

const everyOrderColumn = ['orderId', 'customerId', 'supplierId', 'status', 'amount', 'region', 'orderedAt', 'promisedDate', 'priority'];
const everyCustomerColumn = ['customerId', 'name', 'segment', 'region', 'creditLimit', 'contactEmail'];
const everySupplierColumn = ['supplierId', 'name', 'country', 'rating'];
export const everyDeliveryColumn = ['deliveryId', 'orderId', 'carrier', 'promisedDate', 'operationalDate', 'delayDays', 'isLate'];
const everyDatasetColumn = [...new Set(Object.values(fixtureSchemas).flatMap(schema => schema.columns.map(column => column.name)))];

export interface World {
  testDb: TestDb;
  app: Database;
  catalog: CatalogService;
  ontology: OntologyService;
  actions: ActionsService;
  reader: MemorySnapshotReader;
  clock: { current: Date };
  policyKey: Buffer;
  run<T>(tenant: string, fn: (session: TenantSession) => Promise<T>): Promise<T>;
  rule(tenant: string, spec: Omit<PolicyRuleInput, 'workspaceId'>): Promise<void>;
  /** Create, design and prepare a tenant: datasets, types, objects and rules. */
  seed(tenant: string): Promise<void>;
  /** Registers the script action (like the modeler) and returns the definition. */
  register(tenant: string, spec?: unknown): Promise<Versioned<ActionDefinition>>;
  close(): Promise<void>;
}

export const modeler = (tenant = A): ResolvedIdentity => human('modeler', tenant, ['modelers']);

export async function buildWorld(): Promise<World> {
  const testDb = await createTestDb();
  const app = testDb.openApp(10);
  const publisher = new FakeSnapshotPublisher();
  const reader = new MemorySnapshotReader();
  const clock = { current: new Date() };
  const policyKey = randomBytes(32);
  const cursorKey = randomBytes(32);
  const catalog = createCatalogService({ cursorKey, policy: { versionKey: policyKey }, publisher, now: () => clock.current });
  const ontology = createOntologyService({ cursorKey, policy: { versionKey: policyKey }, catalog, reader, now: () => clock.current });
  const actions = createActionsService({ ontology, policy: { versionKey: policyKey }, now: () => clock.current });
  const installer = (tenant: string): Principal => principal('system-installer', tenant, 'service');
  const run = <T>(tenant: string, fn: (session: TenantSession) => Promise<T>) => app.withTenant(tenant, fn);
  const rule = (tenant: string, spec: Omit<PolicyRuleInput, 'workspaceId'>) => run(tenant, s => publishPolicy(s, { actor: installer(tenant), requestId: 'seed' }, { ...spec, workspaceId: WS })).then(() => undefined);
  const datasetIds = new Map<string, string>();
  const admin = (tenant: string) => human('admin', tenant, ['admins']);
  let counter = 0;

  async function commit(tenant: string, datasetId: string, rows: TypedValue[][], schema: LogicalSchema): Promise<CommitReceipt> {
    const receipt = await run(tenant, async s => unwrap(await catalog.commitSnapshot(s, service('svc-writer', tenant), {
      commit: {
        dataset: { tenantId: tenant, workspaceId: WS, kind: 'dataset', id: datasetId, version: 'r1' } as ResourceRef,
        expectedSnapshotId: null,
        newSnapshotId: 's1',
        metadataDigest: digestOf('1'),
        runId: `run-${datasetId}`,
        attemptId: 'attempt-1',
        fencingToken: 1,
        idempotencyKey: `commit-${datasetId}`,
        validatedOutputDigest: digestOf('2'),
      },
      schema,
      format: 'iceberg',
      physicalBinding: { tenantId: tenant, workspaceId: WS, kind: 'iceberg-binding', id: `binding-${datasetId}`, version: 'v1' },
    }, ctx)));
    reader.seed({ tenantId: tenant, workspaceId: WS }, datasetId, 's1', rows);
    await run(tenant, s => emitSnapshotCommitted(s, { workspaceId: WS, receipt, requestId: `commit-${++counter}` }));
    return receipt;
  }

  const world: World = {
    testDb, app, catalog, ontology, actions, reader, clock, policyKey, run, rule,
    async seed(tenant) {
      await rule(tenant, { policyId: 'admins-datasets', subject: { kind: 'group', id: 'admins' }, resource: { kind: 'dataset' }, operations: ['create', 'read', 'write', 'delete'], allowedColumns: everyDatasetColumn });
      await rule(tenant, { policyId: 'writer-datasets', subject: { kind: 'service', id: 'svc-writer' }, resource: { kind: 'dataset' }, operations: ['read', 'write'], allowedColumns: everyDatasetColumn });
      await rule(tenant, { policyId: 'modelers-datasets', subject: { kind: 'group', id: 'modelers' }, resource: { kind: 'dataset' }, operations: ['read'], allowedColumns: everyDatasetColumn });
      await rule(tenant, { policyId: 'modelers-types', subject: { kind: 'group', id: 'modelers' }, resource: { kind: 'object-type' }, operations: ['create', 'read', 'write'], allowedColumns: [...new Set([...everyOrderColumn, ...everyCustomerColumn, ...everySupplierColumn, ...everyDeliveryColumn])] });
      await rule(tenant, { policyId: 'modelers-actions', subject: { kind: 'group', id: 'modelers' }, resource: { kind: 'action' }, operations: ['create', 'read'] });
      const rows = fixtureRows();
      for (const name of Object.keys(fixtureDatasets) as FixtureDataset[]) {
        const asset = unwrap(await run(tenant, s => catalog.createAsset(s, admin(tenant), { parent: null, kind: 'dataset', name: fixtureDatasets[name], classification: 'internal' }, `ds-${name}-${tenant}`, ctx)));
        datasetIds.set(`${tenant}/${name}`, asset.ref.id);
        await commit(tenant, asset.ref.id, rows[name], fixtureSchemas[name]);
      }
      const ids = Object.fromEntries((Object.keys(fixtureDatasets) as FixtureDataset[]).map(name => [name, datasetIds.get(`${tenant}/${name}`)!])) as Record<FixtureDataset, string>;
      const types = fixtureTypes({ tenantId: tenant, workspaceId: WS }, ids);
      for (const key of ['customer', 'supplier', 'order', 'delivery'] as const) await run(tenant, async s => unwrap(await ontology.createType(s, modeler(tenant), types[key], `type-${key}-${tenant}`, ctx)));
      const summary = await run(tenant, s => ontology.projectPending(s, { requestId: 'req-projection' }));
      if (summary.failed.length) throw new Error(`projection failed: ${JSON.stringify(summary.failed)}`);
      // Who does what to Delivery and the stock.
      await rule(tenant, { policyId: 'planners-delivery-read', subject: { kind: 'group', id: 'planners' }, resource: { kind: 'object-type', id: 'delivery' }, operations: ['read'], allowedColumns: everyDeliveryColumn });
      await rule(tenant, { policyId: 'planners-delivery-write', subject: { kind: 'group', id: 'planners' }, resource: { kind: 'object-type', id: 'delivery' }, operations: ['write'], allowedColumns: ['operationalDate'] });
      await rule(tenant, { policyId: 'planners-actions', subject: { kind: 'group', id: 'planners' }, resource: { kind: 'action' }, operations: ['read', 'propose', 'approve', 'invoke'] });
      await rule(tenant, { policyId: 'readers-delivery-read', subject: { kind: 'group', id: 'readers' }, resource: { kind: 'object-type', id: 'delivery' }, operations: ['read'], allowedColumns: everyDeliveryColumn });
      await rule(tenant, { policyId: 'readers-actions', subject: { kind: 'group', id: 'readers' }, resource: { kind: 'action' }, operations: ['read'] });
      await rule(tenant, { policyId: 'tess-delivery-read', subject: { kind: 'service', id: 'svc-tess' }, resource: { kind: 'object-type', id: 'delivery' }, operations: ['read'], allowedColumns: everyDeliveryColumn });
      await rule(tenant, { policyId: 'tess-delivery-write', subject: { kind: 'service', id: 'svc-tess' }, resource: { kind: 'object-type', id: 'delivery' }, operations: ['write'], allowedColumns: ['operationalDate'] });
      await rule(tenant, { policyId: 'tess-actions', subject: { kind: 'service', id: 'svc-tess' }, resource: { kind: 'action' }, operations: ['read', 'propose'] });
      await rule(tenant, { policyId: 'ops-actions', subject: { kind: 'service', id: 'svc-ops' }, resource: { kind: 'action' }, operations: ['read', 'propose', 'approve', 'invoke'] });
      await rule(tenant, { policyId: 'ops-delivery', subject: { kind: 'service', id: 'svc-ops' }, resource: { kind: 'object-type', id: 'delivery' }, operations: ['read', 'write'], allowedColumns: everyDeliveryColumn });
    },
    async register(tenant, spec = deliveryDateAction()) {
      return run(tenant, async s => unwrap(await actions.registerDefinition(s, modeler(tenant), spec, ctx)));
    },
    async close() {
      await testDb.drop();
    },
  };
  return world;
}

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

// --- the flow: read the delivery, propose, approve, invoke ---

/** The ObjectRef of the object as the person reads it now (which the screen commands in readSet). */
export async function readRef(w: World, who: ResolvedIdentity, objectId: string, tenant = A): Promise<ObjectRef> {
  return (await w.run(tenant, async s => unwrap(await w.ontology.getObject(s, who, objectId, ctx)))).object;
}

export interface Flow {
  w: World;
  tenant: string;
  /** Ask for a new date for delivery, by reading the object on time (or using `readSet`). */
  propose(who: ResolvedIdentity, options?: { delivery?: string; date?: string; key?: string; readSet?: ObjectRef[]; definition?: ResourceRef; input?: Record<string, TypedValue> }): Promise<Versioned<ActionProposal>>;
  approve(who: ResolvedIdentity, proposal: Versioned<ActionProposal>, options?: { decision?: 'approve' | 'reject'; key?: string; ifMatch?: number }): Promise<Versioned<Approval>>;
  invoke(who: ResolvedIdentity, proposal: Versioned<ActionProposal>, approval: Versioned<Approval>, options?: { key?: string; expectedPreviewDigest?: string }): Promise<Versioned<ActionInvocation>>;
}

let sequence = 0;
export function flow(w: World, tenant = A): Flow {
  const definitionRef = (version = 'current'): ResourceRef => ({ tenantId: tenant, workspaceId: WS, kind: 'action', id: deliveryDateActionId, version });
  return {
    w,
    tenant,
    async propose(who, options = {}) {
      const delivery = options.delivery ?? 'delivery:ENT-01';
      const readSet = options.readSet ?? [await readRef(w, who.delegate ? human(who.principal.subjectId, tenant, who.principal.groups) : who, delivery, tenant)];
      const request = { definition: options.definition ?? definitionRef(), input: options.input ?? { delivery: str(delivery), newDate: day(options.date ?? '2026-10-05') }, readSet };
      return w.run(tenant, async s => unwrap(await w.actions.createProposal(s, who, request, options.key ?? `propose-${++sequence}`, ctx)));
    },
    async approve(who, proposal, options = {}) {
      const request = { previewDigest: proposal.value.previewDigest, inputDigest: proposal.value.inputDigest, decision: options.decision ?? 'approve' };
      return w.run(tenant, async s => unwrap(await w.actions.decideProposal(s, who, proposal.value.ref.id, request, options.ifMatch ?? proposal.revision, options.key ?? `approve-${++sequence}`, ctx)));
    },
    async invoke(who, proposal, approval, options = {}) {
      const request = { proposal: proposal.value.ref, approval: approval.value.ref, expectedPreviewDigest: options.expectedPreviewDigest ?? proposal.value.previewDigest };
      return w.run(tenant, async s => unwrap(await w.actions.invoke(s, who, request, options.key ?? `invoke-${++sequence}`, ctx)));
    },
  };
}

/** Base lines, by the administrator, to prove that a refusal has not taken effect. */
export const rows = async (w: World, sql: string, values: unknown[] = []) => (await w.testDb.admin.query(sql, values)).rows;

/** Summary of what an invocation could have changed: objects, outbox events, invocations and receipts of invocation idempotence. */
export async function footprint(w: World, tenant = A): Promise<Record<string, unknown>> {
  return {
    objects: await rows(w, 'SELECT object_id, revision, properties FROM ontologia.objects WHERE tenant_id = $1 ORDER BY object_id', [tenant]),
    updated: (await rows(w, "SELECT count(*)::int AS n FROM fundacao.outbox WHERE tenant_id = $1 AND event_type = 'ontology.object_updated'", [tenant]))[0].n,
    committed: (await rows(w, "SELECT count(*)::int AS n FROM fundacao.outbox WHERE tenant_id = $1 AND event_type = 'action.invocation_committed'", [tenant]))[0].n,
    invocations: (await rows(w, 'SELECT count(*)::int AS n FROM acoes.invocations WHERE tenant_id = $1', [tenant]))[0].n,
    receipts: (await rows(w, "SELECT count(*)::int AS n FROM fundacao.idempotency WHERE tenant_id = $1 AND operation = 'action.invoke'", [tenant]))[0].n,
    writes: (await rows(w, "SELECT count(*)::int AS n FROM fundacao.audit WHERE tenant_id = $1 AND operation = 'ontology.object.write'", [tenant]))[0].n,
  };
}
