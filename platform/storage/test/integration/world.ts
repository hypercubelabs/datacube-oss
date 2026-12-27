// World of the race with Polaris and SeaweedFS of VERDADE (Job armazenamento.yml): the Gateway TypeScript code and Python adapter
// run in a container on the internal Compose network, with the actual installation secrets, and the logical catalog stays in a
// PostgreSQL disposable (DATACUBE_TEST_PG_ADMIN_URL). Nothing here is false, except the assertion clock.
import { randomBytes, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createTestDb } from '@datacube/db/pg-helpers';
import type { TestDb } from '@datacube/db/pg-helpers';
import type { Database, TenantSession } from '@datacube/db';
import { createCatalogService, unwrap } from '@datacube/catalog';
import type { CatalogService } from '@datacube/catalog';
import type { LogicalColumn, LogicalSchema, Principal, SnapshotCommit, WorkspaceAsset } from '@datacube/contracts-ts';
import type { ResolvedIdentity } from '@datacube/identity';
import { publishPolicy } from '@datacube/policy';
import type { PolicyRuleInput } from '@datacube/policy';
import { CredentialIssuer } from '../../src/credentials.ts';
import { StorageGateway } from '../../src/gateway.ts';
import { PolarisClient } from '../../src/iceberg.ts';
import { PolarisSnapshotPublisher } from '../../src/publisher.ts';
import { PageReader } from '../../src/reader.ts';
import { readPolarisCredential } from '../../src/config.ts';
import { S3Client } from '../../src/s3.ts';

export const A = 'tenant-ci';
export const WS = 'ws';
export const ctx = { requestId: 'req-armazenamento' };

const env = (name: string, fallback?: string): string => {
  const value = process.env[name] ?? fallback;
  if (!value) throw new Error(`defina ${name}`);
  return value;
};
const secret = (name: string): string => readFileSync(`${env('DATACUBE_SECRETS_DIR', '/run/secrets')}/${name}`, 'utf8').trim();

/** Count track readings (reader pages), to prove that revocation stops before playing the storage. */
export class CountingS3 extends S3Client {
  ranges = 0;
  override async getRange(key: string, start: number, end: number): ReturnType<S3Client['getRange']> {
    this.ranges += 1;
    return super.getRange(key, start, end);
  }
}

export const col = (name: string, type: LogicalColumn['type'], nullable = false, extra: Partial<LogicalColumn> = {}): LogicalColumn => ({ name, type, nullable, ...extra });
export const schema: LogicalSchema = {
  schemaVersion: 'v1',
  columns: [col('id', 'integer'), col('amount', 'decimal', false, { precision: 18, scale: 4 }), col('at', 'timestamp', false, { timezone: 'UTC' }), col('note', 'string', true)],
};
export const row = (id: number, note: string | null = null) => [
  { type: 'integer', value: String(id) },
  { type: 'decimal', value: '123456789.1234' },
  { type: 'timestamp', value: '2026-10-21T12:34:56.123456Z', timezone: 'UTC' },
  note === null ? { type: 'null', value: null } : { type: 'string', value: note },
];

export const principal = (subject: string, kind: Principal['subjectKind'] = 'human', groups: string[] = []): Principal => ({
  tenantId: A, workspaceId: WS, subjectId: subject, subjectKind: kind, groups, purpose: 'interactive', sessionExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
});
export const identityOf = (who: Principal): ResolvedIdentity => ({ principal: who, delegate: null, token: { jti: null, sid: null, fingerprint: 'f'.repeat(64), expiresAt: 0 } });
export const human = (subject: string, groups: string[] = []): ResolvedIdentity => identityOf(principal(subject, 'human', groups));

export interface RealWorld {
  testDb: TestDb;
  app: Database;
  s3: CountingS3;
  polaris: PolarisClient;
  publisher: PolarisSnapshotPublisher;
  catalog: CatalogService;
  gateway: StorageGateway;
  reader: PageReader;
  issuer: CredentialIssuer;
  gatewayCredentials: { accessKeyId: string; secretAccessKey: string };
  endpoint: { polaris: string; storage: string };
  run<T>(fn: (session: TenantSession) => Promise<T>): Promise<T>;
  rule(spec: Omit<PolicyRuleInput, 'workspaceId'>): Promise<void>;
  /** Creates a new dataset in the logical catalog (single-per-execution identifier) and returns id. */
  dataset(name: string): Promise<string>;
  commit(datasetId: string, spec: { expected: string | null; next: string; metadataDigest: string; runId: string; attemptId: string; key?: string }): Promise<unknown>;
  close(): Promise<void>;
}

export async function buildRealWorld(): Promise<RealWorld> {
  const polarisEndpoint = env('DATACUBE_POLARIS_ENDPOINT');
  const storageEndpoint = env('DATACUBE_STORAGE_ENDPOINT');
  const gatewayCredentials = { accessKeyId: secret('s3_gateway_access_key'), secretAccessKey: secret('s3_gateway_secret_key') };
  const credentialFile = env('DATACUBE_POLARIS_CREDENTIAL_FILE');
  const s3 = new CountingS3({ endpoint: storageEndpoint, bucket: 'datacube', credentials: gatewayCredentials });
  const polaris = new PolarisClient({ endpoint: polarisEndpoint, catalog: 'datacube', credential: () => readPolarisCredential(credentialFile) });
  const publisher = new PolarisSnapshotPublisher({ polaris, s3 });
  const testDb = await createTestDb();
  const app = testDb.openApp(8);
  const policyKey = randomBytes(32);
  const cursorKey = randomBytes(32);
  const catalog = createCatalogService({ cursorKey, policy: { versionKey: policyKey }, publisher });
  const gateway = new StorageGateway({ s3, polaris });
  const reader = new PageReader({ catalog, s3, cursorKey, windowBytes: 128 });
  const issuer = new CredentialIssuer({ catalog, polaris, gateway: gatewayCredentials, endpoint: storageEndpoint, bucket: 'datacube', roleArn: env('DATACUBE_STORAGE_READER_ROLE_ARN', 'arn:aws:iam::000000000000:role/DatacubeReader') });
  const run = <T>(fn: (session: TenantSession) => Promise<T>) => app.withTenant(A, fn);
  const rule = (spec: Omit<PolicyRuleInput, 'workspaceId'>) => run(session => publishPolicy(session, { actor: principal('system-installer', 'service'), requestId: 'seed' }, { ...spec, workspaceId: WS })).then(() => undefined);
  await rule({ policyId: 'admins', subject: { kind: 'group', id: 'admins' }, resource: { kind: 'dataset' }, operations: ['create', 'read', 'write'], allowedColumns: ['id', 'amount', 'at', 'note'] });
  await rule({ policyId: 'writer', subject: { kind: 'service', id: 'svc-writer' }, resource: { kind: 'dataset' }, operations: ['read', 'write'], allowedColumns: ['id', 'amount', 'at', 'note'] });
  const admin = human('admin', ['admins']);
  const writer = identityOf(principal('svc-writer', 'service'));
  return {
    testDb, app, s3, polaris, publisher, catalog, gateway, reader, issuer, gatewayCredentials, endpoint: { polaris: polarisEndpoint, storage: storageEndpoint }, run, rule,
    dataset: async name => {
      const asset = await run(async session => unwrap<WorkspaceAsset>(await catalog.createAsset(session, admin, { parent: null, kind: 'dataset', name, classification: 'internal' }, `key-${name}-${randomUUID()}`, ctx)));
      return asset.ref.id;
    },
    commit: (datasetId, spec) => run(async session => unwrap(await catalog.commitSnapshot(session, writer, {
      commit: { dataset: { tenantId: A, workspaceId: WS, kind: 'dataset', id: datasetId, version: 'r1' }, expectedSnapshotId: spec.expected, newSnapshotId: spec.next, metadataDigest: spec.metadataDigest, runId: spec.runId, attemptId: spec.attemptId, fencingToken: 1, idempotencyKey: spec.key ?? `commit-${spec.next}`, validatedOutputDigest: `sha256:${'2'.repeat(64)}` } satisfies SnapshotCommit,
      schema,
      format: 'iceberg',
      physicalBinding: { tenantId: A, workspaceId: WS, kind: 'iceberg-binding', id: `binding-${datasetId}`, version: 'v1' },
    }, ctx))),
    async close() {
      await testDb.drop();
    },
  };
}

export interface PythonResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Run the Python adapter (`stage` or `scan`) with the request in JSON in the default input. */
export function python(command: 'stage' | 'scan', request: unknown): Promise<PythonResult> {
  const source = fileURLToPath(new URL('../../../../adapters/engines/iceberg-publisher/src', import.meta.url));
  const child = spawn('python', ['-m', 'datacube_iceberg', command], {
    env: {
      ...process.env,
      PYTHONPATH: `${env('DATACUBE_PYDEPS', '/opt/pydeps')}:${source}`,
      DATACUBE_POLARIS_CATALOG: 'datacube',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', chunk => { stdout += String(chunk); });
  child.stderr.on('data', chunk => { stderr += String(chunk); });
  child.stdin.end(JSON.stringify(request));
  return new Promise(resolve => child.on('close', code => resolve({ code, stdout, stderr })));
}

/** Prepares an attempt: `stage` from the adapter; returns metadataDigest and physical id. Failed with the adapter message (no secrets). */
export async function stage(datasetId: string, spec: { runId: string; attemptId?: string; snapshotId: string; expected: string | null; rows: unknown[]; schema?: LogicalSchema }): Promise<{ metadataDigest: string; icebergSnapshotId: string; descriptor: string }> {
  const result = await python('stage', {
    dataset: { tenantId: A, workspaceId: WS, kind: 'dataset', id: datasetId, version: 'r1' },
    runId: spec.runId,
    attemptId: spec.attemptId ?? 'a1',
    snapshotId: spec.snapshotId,
    expectedSnapshotId: spec.expected,
    schema: spec.schema ?? schema,
    rows: spec.rows,
  });
  if (result.code !== 0) throw new Error(`stage failed (${result.code} code): ${result.stdout.trim()} ${result.stderr.trim()}`);
  return JSON.parse(result.stdout) as { metadataDigest: string; icebergSnapshotId: string; descriptor: string };
}

/** Typed lines of a snapshot (or current) read by the adapter, such as id list. */
export async function scanIds(datasetId: string, snapshotId?: string): Promise<string[]> {
  const result = await python('scan', { dataset: { tenantId: A, workspaceId: WS, kind: 'dataset', id: datasetId, version: 'r1' }, schema, ...(snapshotId ? { snapshotId } : {}) });
  if (result.code !== 0) throw new Error(`scan failed (${result.code} code): ${result.stdout.trim()} ${result.stderr.trim()}`);
  return result.stdout.split('\n').filter(Boolean).map(line => (JSON.parse(line) as Array<{ value: string }>)[0]!.value).sort((a, b) => Number(a) - Number(b));
}
