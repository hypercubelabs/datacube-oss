// Real PostgreSQL storage testing world: a tenant, the logical catalogue (false catalog publisher), policy rules
// published along the product path and, instead of SeaweedFS and Polaris, false ones in process (FakeAws, FakePolaris).
// The "Sales" dataset has a confirmed snapshot and a materialized result of 10 lines in storage.
import { randomBytes } from 'node:crypto';
import { createTestDb } from '@datacube/db/pg-helpers';
import type { TestDb } from '@datacube/db/pg-helpers';
import type { Database, TenantSession } from '@datacube/db';
import { createCatalogService, registerRowFilter, unwrap } from '@datacube/catalog';
import type { CatalogService, Denied } from '@datacube/catalog';
import { FakeSnapshotPublisher } from '@datacube/catalog/testing';
import { Refusal } from '@datacube/contracts-ts';
import type { LogicalColumn, LogicalSchema, Principal, SnapshotCommit, SnapshotRef, TypedValue, WorkspaceAsset } from '@datacube/contracts-ts';
import type { ResolvedIdentity } from '@datacube/identity';
import { publishPolicy } from '@datacube/policy';
import type { PolicyRuleInput } from '@datacube/policy';
import { CredentialIssuer } from '../../src/credentials.ts';
import { StorageGateway } from '../../src/gateway.ts';
import { PolarisClient } from '../../src/iceberg.ts';
import { tableIdentifier } from '../../src/naming.ts';
import { PageReader } from '../../src/reader.ts';
import type { ResultHeader } from '../../src/reader.ts';
import { S3Client } from '../../src/s3.ts';
import { FakeAws } from '../support/fake-aws.ts';
import { FakePolaris } from '../support/fake-polaris.ts';

export const A = 'tenant-a';
export const WS = 'ws';
export const ctx = { requestId: 'req-storage' };

export const digestOf = (c: string): string => `sha256:${c.repeat(64)}`;
export const principal = (subject: string, kind: Principal['subjectKind'] = 'human', groups: string[] = []): Principal => ({
  tenantId: A, workspaceId: WS, subjectId: subject, subjectKind: kind, groups, purpose: 'interactive', sessionExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
});
export const identityOf = (who: Principal): ResolvedIdentity => ({ principal: who, delegate: null, token: { jti: null, sid: null, fingerprint: 'f'.repeat(64), expiresAt: 0 } });
export const human = (subject: string, groups: string[] = []): ResolvedIdentity => identityOf(principal(subject, 'human', groups));

const col = (name: string, type: LogicalColumn['type'], nullable = false, extra: Partial<LogicalColumn> = {}): LogicalColumn => ({ name, type, nullable, ...extra });
export const salesSchema: LogicalSchema = { columns: [col('id', 'integer'), col('region', 'string'), col('amount', 'decimal', false, { precision: 12, scale: 2 }), col('secret', 'string', true)], schemaVersion: 'v1' };
export const str = (value: string): TypedValue => ({ type: 'string', value });
export const int = (value: number): TypedValue => ({ type: 'integer', value: String(value) });
export const dec = (value: string): TypedValue => ({ type: 'decimal', value });
export const nul: TypedValue = { type: 'null', value: null };

/** id, region, value, secret. BR: 1, 3, 5, 7, 9. */
export const table: Array<[number, string, string, string | null]> = [
  [1, 'BR', '10.00', 's-1'], [2, 'AR', '20.00', null], [3, 'BR', '30.00', 's-3'], [4, 'CL', '9999.00', 's-4'], [5, 'BR', '50.00', null],
  [6, 'AR', '0.01', 's-6'], [7, 'BR', '70.00', 's-7'], [8, 'CL', '80.00', null], [9, 'BR', '90.00', 's-9'], [10, 'AR', '100.00', 's-10'],
];
export const cells = (row: (typeof table)[number]): TypedValue[] => [int(row[0]), str(row[1]), dec(row[2]), row[3] === null ? nul : str(row[3])];

export interface World {
  testDb: TestDb;
  app: Database;
  aws: FakeAws;
  polaris: FakePolaris;
  catalog: CatalogService;
  gateway: StorageGateway;
  reader: PageReader;
  issuer: CredentialIssuer;
  datasetId: string;
  snapshot: SnapshotRef;
  resultId: string;
  /** Line filter digests registered: only BR, everything but BR. */
  filters: { brOnly: string; notBr: string };
  clock: { current: Date };
  run<T>(fn: (session: TenantSession) => Promise<T>): Promise<T>;
  rule(spec: Omit<PolicyRuleInput, 'workspaceId'>): Promise<void>;
  close(): Promise<void>;
}

export async function buildWorld(): Promise<World> {
  const testDb = await createTestDb();
  const app = testDb.openApp(8);
  const clock = { current: new Date() };
  const policyKey = randomBytes(32);
  const cursorKey = randomBytes(32);
  const catalog = createCatalogService({ cursorKey, policy: { versionKey: policyKey }, publisher: new FakeSnapshotPublisher(), now: () => clock.current });
  const aws = new FakeAws();
  aws.addStatic('GATEWAYKEY', 'gateway-secret');
  const polaris = new FakePolaris();
  await Promise.all([aws.start(), polaris.start()]);
  const gatewayCredentials = { accessKeyId: 'GATEWAYKEY', secretAccessKey: 'gateway-secret' };
  const s3 = new S3Client({ endpoint: aws.url, bucket: 'datacube', credentials: gatewayCredentials, retryDelayMs: 1 });
  const polarisClient = new PolarisClient({ endpoint: polaris.url, catalog: 'datacube', credential: () => polaris.credential });
  const gateway = new StorageGateway({ s3, polaris: polarisClient });
  const reader = new PageReader({ catalog, s3, cursorKey, now: () => clock.current, windowBytes: 64 });
  const issuer = new CredentialIssuer({ catalog, polaris: polarisClient, gateway: gatewayCredentials, endpoint: aws.url, bucket: 'datacube', roleArn: 'arn:aws:iam::000000000000:role/DatacubeReader', now: () => clock.current });
  const run = <T>(fn: (session: TenantSession) => Promise<T>) => app.withTenant(A, fn);
  const rule = (spec: Omit<PolicyRuleInput, 'workspaceId'>) => run(s => publishPolicy(s, { actor: principal('system-installer', 'service'), requestId: 'seed' }, { ...spec, workspaceId: WS })).then(() => undefined);
  await rule({ policyId: 'admins', subject: { kind: 'group', id: 'admins' }, resource: { kind: 'dataset' }, operations: ['create', 'read', 'write'], allowedColumns: ['id', 'region', 'amount', 'secret'] });
  await rule({ policyId: 'writer', subject: { kind: 'service', id: 'svc-writer' }, resource: { kind: 'dataset' }, operations: ['read', 'write'], allowedColumns: ['id', 'region', 'amount', 'secret'] });
  const admin = human('admin', ['admins']);
  const asset = await run(async s => unwrap<WorkspaceAsset>(await catalog.createAsset(s, admin, { parent: null, kind: 'dataset', name: 'Vendas', classification: 'internal' }, 'key-vendas', ctx)));
  const datasetId = asset.ref.id;
  const writer = identityOf(principal('svc-writer', 'service'));
  const receipt = await run(async s => unwrap(await catalog.commitSnapshot(s, writer, {
    commit: { dataset: { tenantId: A, workspaceId: WS, kind: 'dataset', id: datasetId, version: 'r1' }, expectedSnapshotId: null, newSnapshotId: 'sales-1', metadataDigest: digestOf('1'), runId: 'run-1', attemptId: 'attempt-1', fencingToken: 1, idempotencyKey: 'commit-sales-1', validatedOutputDigest: digestOf('2') } satisfies SnapshotCommit,
    schema: salesSchema,
    format: 'iceberg',
    physicalBinding: { tenantId: A, workspaceId: WS, kind: 'iceberg-binding', id: 'binding-vendas', version: 'v1' },
  }, ctx)));
  const snapshot = receipt.outputs[0]!;
  const identifier = tableIdentifier({ tenantId: A, workspaceId: WS, id: datasetId });
  polaris.createTable(identifier, `s3://datacube/warehouse/${identifier.namespace[0]}/${identifier.name}`);
  const installer = principal('system-installer', 'service');
  const brOnly = (await run(s => registerRowFilter(s, { actor: installer, requestId: 'seed' }, { column: 'region', operator: 'in', values: [str('BR')] }))).digest;
  const notBr = (await run(s => registerRowFilter(s, { actor: installer, requestId: 'seed' }, { column: 'region', operator: 'not_in', values: [str('BR')] }))).digest;
  const resultId = 'result-1';
  const header: ResultHeader = { format: 'datacube.result.v1', run: { tenantId: A, workspaceId: WS, kind: 'run', id: 'run-q', version: 'v1' }, snapshot, schema: salesSchema, expiresAt: new Date(Date.now() + 3_600_000).toISOString() };
  await gateway.putResult(A, WS, resultId, header, Buffer.from(table.map(row => `${JSON.stringify(cells(row))}\n`).join('')));
  return {
    testDb, app, aws, polaris, catalog, gateway, reader, issuer, datasetId, snapshot, resultId, filters: { brOnly, notBr }, clock, run, rule,
    async close() {
      await Promise.all([aws.stop(), polaris.stop()]);
      await testDb.drop();
    },
  };
}

/** Runs and returns the rejected (Refusal) or the one the service returned as Denied; fails if nothing was refused. */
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
