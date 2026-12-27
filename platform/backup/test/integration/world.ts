// World of proof backup and rest with installation of VERDADE (Job backup.yml): Real PostgreSQL, Polaris and SeaweedFS, and the installation REAIS keys
// (cursor_key and policy_key come from secrets, not random values), So that a cursor emitted before the rest is only worth after it if the key has returned.
// Runs a container on the internal network of the Compose project (the installation in use or the restored one), reading the secrets of that project.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { createDatabase } from '@datacube/db';
import type { Database, TenantSession } from '@datacube/db';
import { createCatalogService, unwrap } from '@datacube/catalog';
import type { CatalogService } from '@datacube/catalog';
import type { Principal, SnapshotCommit, WorkspaceAsset } from '@datacube/contracts-ts';
import type { ResolvedIdentity } from '@datacube/identity';
import { publishPolicy } from '@datacube/policy';
import { createSearchService } from '@datacube/search';
import type { SearchService } from '@datacube/search';
import { PolarisClient, PolarisSnapshotPublisher, S3Client, readPolarisCredential } from '@datacube/storage';
import { storagePhysical } from '../../src/physical.ts';
import type { PhysicalStore } from '../../src/reconcile.ts';
import { schema } from '../../../storage/test/integration/world.ts';

export const A = 'tenant-ci';
export const WS = 'ws';
export const ctx = { requestId: 'req-prova-backup' };

const env = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`defina ${name}`);
  return value;
};
export const secret = (name: string): string => readFileSync(`${env('DATACUBE_SECRETS_DIR')}/${name}`, 'utf8').trim();

const principal = (subject: string, kind: Principal['subjectKind'] = 'human', groups: string[] = []): Principal => ({
  tenantId: A, workspaceId: WS, subjectId: subject, subjectKind: kind, groups, purpose: 'interactive', sessionExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
});
const identityOf = (who: Principal): ResolvedIdentity => ({ principal: who, delegate: null, token: { jti: null, sid: null, fingerprint: 'f'.repeat(64), expiresAt: 0 } });
export const admin = identityOf(principal('admin', 'human', ['admins']));
export const writer = identityOf(principal('svc-writer', 'service'));
export const ana = identityOf(principal('ana'));

export interface ProofWorld {
  app: Database;
  /** Administrator connection (migration role): just to check what the product recorded. */
  root: pg.Client;
  s3: S3Client;
  polaris: PolarisClient;
  catalog: CatalogService;
  search: SearchService;
  physical: PhysicalStore;
  run<T>(fn: (session: TenantSession) => Promise<T>): Promise<T>;
  /** Rules of proof policy (once, at sowing). */
  rules(): Promise<void>;
  /** Creates dataset (active + search index) and returns id. */
  dataset(title: string): Promise<string>;
  commit(datasetId: string, spec: { expected: string | null; next: string; metadataDigest: string; runId: string }): Promise<void>;
  /** Search as `ana` (read all datasets from the tenant). */
  find(q?: string, cursor?: string, limit?: number): Promise<{ ids: string[]; next: string | null }>;
  close(): Promise<void>;
}

export async function openWorld(): Promise<ProofWorld> {
  const gateway = { accessKeyId: secret('s3_gateway_access_key'), secretAccessKey: secret('s3_gateway_secret_key') };
  const s3 = new S3Client({ endpoint: env('DATACUBE_STORAGE_ENDPOINT'), bucket: 'datacube', credentials: gateway });
  const polaris = new PolarisClient({ endpoint: env('DATACUBE_POLARIS_ENDPOINT'), catalog: 'datacube', credential: () => readPolarisCredential(env('DATACUBE_POLARIS_CREDENTIAL_FILE')) });
  const publisher = new PolarisSnapshotPublisher({ polaris, s3 });
  const cursorKey = Buffer.from(secret('cursor_key'), 'base64');
  const policyKey = Buffer.from(secret('policy_key'), 'base64');
  const catalog = createCatalogService({ cursorKey, policy: { versionKey: policyKey }, publisher });
  // Cursor with maximum validity (1 h): it is issued before backup and used after restore.
  const search = createSearchService({ cursorKey, policyVersionKey: policyKey, cursorTtlSeconds: 3600 });
  const app = createDatabase({ connectionString: secret('app_database_url'), max: 4 });
  const root = new pg.Client({ connectionString: secret('admin_database_url') });
  root.on('error', () => {});
  await root.connect();
  const run = <T>(fn: (session: TenantSession) => Promise<T>) => app.withTenant(A, fn);
  const find: ProofWorld['find'] = (q, cursor, limit = 100) => run(async session => {
    const page = await search.query(session, ana, { ...(q ? { q } : {}), ...(cursor ? { cursor } : {}), limit }, ctx);
    return { ids: page.items.map(item => item.resource.id), next: page.page.nextCursor };
  });
  return {
    app, root, s3, polaris, catalog, search, run, find,
    physical: storagePhysical({ polaris, s3 }),
    async rules() {
      const actor = { actor: principal('system-installer', 'service', []), requestId: 'prova-backup' };
      const columns = ['id', 'amount', 'at', 'note'];
      await run(async session => {
        await publishPolicy(session, actor, { policyId: 'prova-admins', workspaceId: WS, subject: { kind: 'group', id: 'admins' }, resource: { kind: 'dataset' }, operations: ['create', 'read', 'write', 'delete'], allowedColumns: columns });
        await publishPolicy(session, actor, { policyId: 'prova-writer', workspaceId: WS, subject: { kind: 'service', id: 'svc-writer' }, resource: { kind: 'dataset' }, operations: ['read', 'write'], allowedColumns: columns });
        await publishPolicy(session, actor, { policyId: 'prova-ana', workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'dataset' }, operations: ['read'], allowedColumns: columns });
      });
    },
    async dataset(title) {
      const asset = await run(async session => unwrap<WorkspaceAsset>(await catalog.createAsset(session, admin, { parent: null, kind: 'dataset', name: title, classification: 'internal' }, `key-${title}-${randomUUID()}`, ctx)));
      return asset.ref.id;
    },
    commit: (datasetId, spec) => run(async session => {
      unwrap(await catalog.commitSnapshot(session, writer, {
        commit: {
          dataset: { tenantId: A, workspaceId: WS, kind: 'dataset', id: datasetId, version: 'r1' },
          expectedSnapshotId: spec.expected,
          newSnapshotId: spec.next,
          metadataDigest: spec.metadataDigest,
          runId: spec.runId,
          attemptId: 'a1',
          fencingToken: 1,
          idempotencyKey: `commit-${datasetId}-${spec.next}`,
          validatedOutputDigest: `sha256:${'2'.repeat(64)}`,
        } satisfies SnapshotCommit,
        schema,
        format: 'iceberg',
        physicalBinding: { tenantId: A, workspaceId: WS, kind: 'iceberg-binding', id: `binding-${datasetId}`, version: 'v1' },
      }, ctx));
    }),
    async close() {
      await root.end().catch(() => {});
      await app.close();
    },
  };
}
