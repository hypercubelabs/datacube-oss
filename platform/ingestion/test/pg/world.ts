// Real PostgreSQL intake test world: two tenants (python-sandbox engine, pool, runtime and functions coming from the execution world), logical
// catalog, execution service with the publication doors, staging in false S3 (which speaks the truth protocol) and the intake service.
// delivers the report by the same tips as the dispatcher uses: hooks.readFiles and hooks.acceptResult).
import { randomBytes } from 'node:crypto';
import { createCatalogService, registerRowFilter, unwrap } from '@datacube/catalog';
import type { CatalogService } from '@datacube/catalog';
import { FakeSnapshotPublisher } from '@datacube/catalog/testing';
import type { ConnectorRequest, ConnectorSpec, IngestionReceipt, Principal } from '@datacube/contracts-ts';
import type { Database } from '@datacube/db';
import { grantMembership } from '@datacube/identity';
import type { ResolvedIdentity } from '@datacube/identity';
import { publishPolicy } from '@datacube/policy';
import { createSnapshotCommitPublisher } from '@datacube/runs';
import type { RunsConfig } from '@datacube/runs';
import { adminContext } from '@datacube/runs/testing';
import { PolarisClient, S3Client, StorageGateway, commitPortsOf } from '@datacube/storage';
import { A, B, WS, buildWorld, identityOf } from '../../../runs/test/pg/world.ts';
import type { World as RunsWorld } from '../../../runs/test/pg/world.ts';
import { FakeAws } from '../../../storage/test/support/fake-aws.ts';
import { FakePolaris } from '../../../storage/test/support/fake-polaris.ts';
import { createIngestionService } from '../../src/index.ts';
import type { IngestionService, IngestionServiceOptions } from '../../src/index.ts';

export { A, B, WS };

export const ingestors = ['ingestors'];

export interface IngestionWorld {
  runs: RunsWorld;
  app: Database;
  catalog: CatalogService;
  aws: FakeAws;
  gateway: StorageGateway;
  service: IngestionService;
  clock: { current: Date };
  /** Line filter "cliente_id out of C009" registered in both tenants (digest equal: it's the same content). */
  hideC009: string;
  ana: ResolvedIdentity;
  bia: ResolvedIdentity;
  cris: ResolvedIdentity;
  zed: ResolvedIdentity;
  /** You can ingest it on the connector and run the intake settings, but DO NOT write to the dataset. */
  edu: ResolvedIdentity;
  /** Ingestor whose membership the test revokes. */
  gil: ResolvedIdentity;
  ctx(name?: string): { requestId: string };
  close(): Promise<void>;
}

/** Test connector columns (asked), in the order of the file. `documento` is sensitive; `margem` is the column that Bia does not read. */
export const pedidosColumns = ['pedido_id', 'cliente_id', 'data_pedido', 'valor', 'margem', 'status', 'documento'];

export const pedidosRequest = (overrides: Partial<ConnectorRequest> = {}): ConnectorRequest => ({
  name: 'Pedidos', adapter: 'file', classification: 'internal', dedupeKeys: ['pedido_id'], schemaDrift: 'new_version',
  file: {
    format: 'csv', encoding: 'utf-8', separator: ';', decimalSeparator: ',', thousandsSeparator: '.', dateFormat: 'dd/mm/yyyy',
    columns: [
      { column: { name: 'pedido_id', type: 'string', nullable: false }, pattern: '^P-[0-9]{5}$' },
      { column: { name: 'cliente_id', type: 'string', nullable: false } },
      { column: { name: 'data_pedido', type: 'date', nullable: false } },
      { column: { name: 'valor', type: 'decimal', nullable: false, precision: 12, scale: 2 }, exclusiveMin: '0' },
      { column: { name: 'margem', type: 'decimal', nullable: false, precision: 5, scale: 2 }, min: '0', max: '100' },
      { column: { name: 'status', type: 'string', nullable: false }, allowed: ['aberto', 'em_transporte', 'entregue', 'cancelado'] },
      { column: { name: 'documento', type: 'string', nullable: true }, sensitive: true },
    ],
  },
  ...overrides,
});

export async function buildIngestionWorld(options: { limits?: IngestionServiceOptions['limits']; config?: Partial<RunsConfig> } = {}): Promise<IngestionWorld> {
  const policyKey = randomBytes(32);
  const cursorKey = randomBytes(32);
  const clock = { current: new Date('2026-10-22T12:00:00.000Z') };
  const aws = new FakeAws();
  aws.addStatic('GATEWAYKEY', 'gateway-secret');
  const polaris = new FakePolaris();
  await Promise.all([aws.start(), polaris.start()]);
  const s3 = new S3Client({ endpoint: aws.url, bucket: 'datacube', credentials: { accessKeyId: 'GATEWAYKEY', secretAccessKey: 'gateway-secret' }, retryDelayMs: 1 });
  const polarisClient = new PolarisClient({ endpoint: polaris.url, catalog: 'datacube', credential: () => polaris.credential });
  const gateway = new StorageGateway({ s3, polaris: polarisClient });
  const catalog = createCatalogService({ cursorKey, policy: { versionKey: policyKey, now: () => clock.current }, publisher: new FakeSnapshotPublisher(), now: () => clock.current });
  const ports = commitPortsOf({ gateway, polaris: polarisClient }, catalog);
  const runs = await buildWorld({
    clock, policyKey, budget: { timeoutSeconds: 60, outputBytes: 262_144, inputBytes: 16_384 }, config: { leaseSeconds: 30, maxAttempts: 3, tenantMaxActiveRuns: 10, tenantMaxPendingRuns: 50, ...options.config },
    publisher: createSnapshotCommitPublisher(ports.publication), outputs: ports.outputs,
  });
  const app = runs.app;
  await app.withTenant(A, s => s.query('UPDATE fundacao.compute_pools SET max_concurrent_runs = 10, max_queued_runs = 50'));
  await app.withTenant(B, s => s.query('UPDATE fundacao.compute_pools SET max_concurrent_runs = 10, max_queued_runs = 50'));
  const service = createIngestionService({ catalog, runs: runs.runs, gateway, policy: { versionKey: policyKey, now: () => clock.current }, now: () => clock.current, ...(options.limits ? { limits: options.limits } : {}) });

  let hideC009 = '';
  for (const tenant of [A, B]) {
    await app.withTenant(tenant, async s => {
      const actor = adminContext(tenant, WS);
      const rule = (policyId: string, group: string, kind: string, operations: string[], extra: { columns?: string[]; rowFilterDigest?: string } = {}) =>
        publishPolicy(s, actor, { policyId, workspaceId: WS, subject: { kind: 'group', id: group }, resource: { kind }, operations, ...(extra.columns ? { allowedColumns: extra.columns } : {}), ...(extra.rowFilterDigest ? { rowFilterDigest: extra.rowFilterDigest } : {}) });
      const filter = await registerRowFilter(s, actor, { column: 'cliente_id', operator: 'not_in', values: [{ type: 'string', value: 'C009' }] });
      hideC009 = filter.digest;
      // The load is executed with the Main recorded in RELIDO submission in membership: the test people actually exist.
      for (const [subject, groups] of [['ana', ['ingestors']], ['bia', ['readers']], ['cris', []], ['edu', ['uploaders']], ['gil', ['ingestors']], ['zed', ['ingestors']]] as const) {
        await grantMembership(s, actor, { workspaceId: WS, subjectId: subject, subjectKind: 'human', groups: [...groups] });
      }
      // Ingestors create and use connectors, create and write datasets, read everything and perform the intake settings (`pipeline` artifacts).
      await rule('ingestors-connector', 'ingestors', 'connector', ['create', 'read', 'ingest']);
      await rule('ingestors-dataset', 'ingestors', 'dataset', ['create', 'read', 'write'], { columns: [...pedidosColumns, 'obs', 'quando', 'ativo'] });
      // DAT-150: Explicit destination (like screen) requires creating table in the scheme.
      await rule('ingestors-schema', 'ingestors', 'schema', ['create']);
      await rule('ingestors-pipeline', 'ingestors', 'pipeline', ['execute']);
      // DAT-79: admission and the clay require read+execut in the pool (Can use).
      await rule('ingestors-pool', 'ingestors', 'compute_pool', ['read', 'execute']);
      await rule('uploaders-pool', 'uploaders', 'compute_pool', ['read', 'execute']);
      // Readers see the connector and dataset without the margin column and without the C009 client.
      // Sends files but does not write in the dataset: his load is refused by politics.
      await rule('uploaders-connector', 'uploaders', 'connector', ['read', 'ingest']);
      await rule('uploaders-pipeline', 'uploaders', 'pipeline', ['execute']);
      await rule('uploaders-dataset', 'uploaders', 'dataset', ['read'], { columns: pedidosColumns });
      await rule('readers-connector', 'readers', 'connector', ['read']);
      await rule('readers-dataset', 'readers', 'dataset', ['read'], { columns: ['pedido_id', 'cliente_id', 'data_pedido', 'valor', 'status', 'documento'], rowFilterDigest: filter.digest });
    });
  }
  const who = (tenant: string, subject: string, groups: string[]): ResolvedIdentity => identityOf(tenant, subject, { groups });
  return {
    runs, app, catalog, aws, gateway, service, clock, hideC009,
    ana: who(A, 'ana', ingestors), bia: who(A, 'bia', ['readers']), cris: who(A, 'cris', []), zed: who(B, 'zed', ingestors), edu: who(A, 'edu', ['uploaders']), gil: who(A, 'gil', ingestors),
    ctx: (name = 'req') => ({ requestId: `${name}-${randomBytes(3).toString('hex')}` }),
    async close() {
      await Promise.all([aws.stop(), polaris.stop()]);
      await runs.close();
    },
  };
}

/** Creates the order connector as `who` (ana standard) and returns the specification; the destination dataset is born together. */
export async function createPedidos(world: IngestionWorld, who: ResolvedIdentity = world.ana, request: ConnectorRequest = pedidosRequest(), key = `key-${randomBytes(4).toString('hex')}`): Promise<ConnectorSpec> {
  return world.app.withTenant(who.principal.tenantId, async s => unwrap(await world.service.createConnector(s, who, request, key, world.ctx('conn'))));
}

export async function receiptOf(world: IngestionWorld, who: ResolvedIdentity, id: string): Promise<IngestionReceipt> {
  return world.app.withTenant(who.principal.tenantId, async s => unwrap(await world.service.getReceipt(s, who, id, world.ctx('get'))));
}

export const principalOf = (who: ResolvedIdentity): Principal => who.principal;
