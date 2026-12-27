// Fake local table backend. In-process S3 and Polaris use the storage package doubles and the real protocol. The `stage` and
// Python adapter `scan` as TypeScript stunts and a fake worker that aggregates input dataset. The code under test is production: gateway,
// Polaris publisher, reader per page, catalog, execution service and dispatcher.
import { createHash } from 'node:crypto';
import { decodeParquet } from './parquet-lite.ts';
import { digest } from '../../../../platform/contracts-ts/src/canonical.ts';
import type { ResourceRef, TypedValue } from '../../../../platform/contracts-ts/src/generated/types.ts';
import { PolarisClient, S3Client, icebergSnapshotId, tableIdentifier } from '../../../../platform/storage/src/index.ts';
import { FakeAws } from '../../../../platform/storage/test/support/fake-aws.ts';
import { FakePolaris } from '../../../../platform/storage/test/support/fake-polaris.ts';
import { stage as fakeStage } from '../../../../platform/storage/test/support/stage.ts';
import type { SandboxArgs, SandboxResult } from '../../src/sandbox.ts';
import { A, WS, countBySql, groupBySql, receivedInputs } from './tabelas.ts';
import type { Backend, ControlledSandbox, SandboxMode } from './tabelas.ts';

export interface FakeBackend extends Backend {
  aws: FakeAws;
  fakePolaris: FakePolaris;
  /** Lines of the sown snapshots (the double `scan` reads from here). */
  registry: Map<string, TypedValue[][]>;
}

const sha = (bytes: Uint8Array | string): string => createHash('sha256').update(bytes).digest('hex');

/**
 * This DuckDB test double runs only the scenario query on the supplied tables. It groups by region, counts rows and sums `valor`.
 * Any other SQL raises a query error. This covers the path from filtered input through execution and commit to readback.
 * The armazenamento.yml workflow runs the same scenarios against DuckDB.
 */
const fakeError = { errorClass: 'binder', message: 'Binder Error: Referenced column "segredo" not found in FROM clause!' } as const;
let measured = 0;

function fakeQuery(args: SandboxArgs): SandboxResult {
  const tables = Object.entries(receivedInputs(args.job) ?? {});
  const [name, table] = tables[0] ?? [];
  const counting = Boolean(name) && args.job.source === countBySql(name!);
  if (!name || !table || (!counting && args.job.source !== groupBySql(name))) return { outcome: 'user_error', exitCode: 10, durationMs: 1, error: fakeError };
  const names = table.schema.columns.map(column => column.name);
  const region = names.indexOf('regiao');
  const amount = names.indexOf('valor');
  if (region < 0 || (!counting && amount < 0)) return { outcome: 'user_error', exitCode: 10, durationMs: 1, error: fakeError };
  if (counting) {
    const counts = new Map<string, number>();
    for (const row of table.rows) counts.set(row[region]!.value as string, (counts.get(row[region]!.value as string) ?? 0) + 1);
    const value = {
      columns: [{ name: 'regiao', type: 'string', nullable: true }, { name: 'n', type: 'integer', nullable: true }],
      rows: [...counts].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([key, n]) => [key, String(n)]),
    };
    return { outcome: 'ok', exitCode: 0, durationMs: 1, value, resultDigest: digest(value), files: [] };
  }
  const groups = new Map<string, { n: number; total: number }>();
  for (const row of table.rows) {
    const key = row[region]!.value as string;
    const entry = groups.get(key) ?? { n: 0, total: 0 };
    entry.n += 1;
    entry.total += Number((row[amount] as { value: string }).value);
    groups.set(key, entry);
  }
  const value = {
    columns: [{ name: 'regiao', type: 'string', nullable: true }, { name: 'n', type: 'integer', nullable: true }, { name: 'total', type: 'integer', nullable: true }],
    rows: [...groups].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([key, entry]) => [key, String(entry.n), String(entry.total)]),
  };
  // Query profile (DAT-275, SQL-24) in the format of the DuckDB worker: out of result and digest. Time changes with each execution, as measured for real.
  measured += 1;
  const profile = { totalTimeUs: 1000 + measured, cpuTimeUs: 500, rowsReturned: value.rows.length, rowsScanned: table.rows.length, peakMemoryBytes: 0, truncated: false, operators: [
    { id: 0, parent: null, name: 'HASH_GROUP_BY', timeUs: measured, rows: value.rows.length, rowsScanned: 0, details: [{ key: 'Groups', value: '#0' }] },
    { id: 1, parent: 0, name: 'SEQ_SCAN', timeUs: 1, rows: table.rows.length, rowsScanned: table.rows.length, details: [{ key: 'Table', value: `memory.main.${name}` }] },
  ] };
  return { outcome: 'ok', exitCode: 0, durationMs: 1, value, resultDigest: digest(value), files: [], profile };
}

/** The fake worker: does what the "aggregate dataset" function does in TypeScript and returns the Parquet (for a lie) as the supervisor would return. */
export function fakeSandbox(): ControlledSandbox {
  const sandbox = (async (args: SandboxArgs): Promise<SandboxResult> => {
    const parameters = args.job.parameters as Record<string, { value: string }>;
    sandbox.seen.push({ attempt: args.attempt, inputs: receivedInputs(args.job), parameters: args.job.parameters });
    await sandbox.hook?.(args.attempt);
    if (args.signal?.aborted) return { outcome: args.signal.reason === 'lost' ? 'lost' : 'canceled', exitCode: null, durationMs: 1 };
    const mode: SandboxMode = sandbox.next.shift() ?? 'aggregate';
    if (mode === 'killed') return { outcome: 'infra', exitCode: 137, durationMs: 1 };
    // SQL query (duckdb engine): the stunter does what the scenario query does about the entries that RECEBEU, grouping by region.
    if (args.profile.dialect === 'duckdb') return fakeQuery(args);
    const input = receivedInputs(args.job)?.[parameters.entrada!.value];
    const totals = new Map<string, number>();
    for (const row of input?.rows ?? []) totals.set(row[0]!.value as string, (totals.get(row[0]!.value as string) ?? 0) + Number((row[1] as { value: string }).value));
    const content = `PAR1|${JSON.stringify([...totals].sort())}`;
    const files = [{ name: `${parameters.saida!.value}.parquet`, bytes: Buffer.from(content) }];
    if (mode === 'stray-file') files.push({ name: 'outro.parquet', bytes: Buffer.from('PAR1|alheio') });
    const value = { grupos: totals.size, linhas: input?.rows.length ?? 0 };
    return { outcome: 'ok', exitCode: 0, durationMs: 1, value, resultDigest: digest(value), files };
  }) as ControlledSandbox;
  sandbox.next = [];
  sandbox.seen = [];
  return sandbox;
}

export async function fakeBackend(): Promise<FakeBackend> {
  const aws = new FakeAws();
  aws.addStatic('GATEWAYKEY', 'gateway-secret');
  const fakePolaris = new FakePolaris();
  await Promise.all([aws.start(), fakePolaris.start()]);
  const s3 = new S3Client({ endpoint: aws.url, bucket: 'datacube', credentials: { accessKeyId: 'GATEWAYKEY', secretAccessKey: 'gateway-secret' }, retryDelayMs: 1 });
  const polaris = new PolarisClient({ endpoint: fakePolaris.url, catalog: 'datacube', credential: () => fakePolaris.credential });
  const registry = new Map<string, TypedValue[][]>();
  // Names of the columns of each sown snapshot: the `scan` actually reads only the columns of the request schema (the ones that the policy lets the Main see), and the stuntman as well.
  const columnNames = new Map<string, string[]>();

  const tableFor = (dataset: Pick<ResourceRef, 'tenantId' | 'workspaceId' | 'id'>) => {
    const identifier = tableIdentifier(dataset);
    return fakePolaris.tables.get(FakePolaris.key(identifier)) ?? fakePolaris.createTable(identifier, `s3://datacube/warehouse/${identifier.namespace[0]}/${identifier.name}`);
  };
  const staged = (input: { dataset: ResourceRef; runId: string; attemptId: string; snapshotId: string; expectedSnapshotId: string | null; operation?: 'append' | 'replace_snapshot' }, data: string): string => {
    tableFor(input.dataset);
    return fakeStage(aws, fakePolaris, { ...input, data }).digest;
  };

  const backend: FakeBackend = {
    mode: 'fake', s3, polaris, aws, fakePolaris, registry, sandbox: fakeSandbox(),
    async stageRows(input) {
      // Like the actual `stage`: Iceberg only ACRESCENTA (there is no rewrite or removal in v1). The new snapshot has the baseline lines plus the sent; the double
      // that exchanged the lines passed a scenario that the real storage refuses (key repeated in projection).
      const base = input.expectedSnapshotId === null ? [] : registry.get(`${input.datasetId}@${input.expectedSnapshotId}`) ?? [];
      registry.set(`${input.datasetId}@${input.snapshotId}`, [...base, ...input.rows]);
      columnNames.set(`${input.datasetId}@${input.snapshotId}`, input.schema.columns.map(column => column.name));
      const dataset: ResourceRef = { tenantId: input.tenantId ?? A, workspaceId: input.workspaceId ?? WS, kind: 'dataset', id: input.datasetId, version: 'current' };
      return staged({ dataset, runId: input.runId, attemptId: input.attemptId, snapshotId: input.snapshotId, expectedSnapshotId: input.expectedSnapshotId }, JSON.stringify(input.rows));
    },
    async stage(request) {
      if(request.parquet===undefined)throw new Error('This stunter tests Parquet; row orders use the writeback fixture.');
      const bytes = Buffer.from(request.parquet, 'base64');
      // The PyArrow stunt: a file marked "SCHEMA-DIFERENTE" does not match the declared schema.
      if (bytes.toString('latin1').includes('SCHEMA-DIFERENTE')) return { ok: false, error: 'schema_mismatch' };
      const table = tableFor(request.dataset);
      // Parquet's real worker.py: lines are registered for the fake `scan` (the PyArrow double). The lie file of other scenarios ("PAR1...") does not decode and follows as before.
      try {
        const cols = request.schema.columns.map(c => ({ name: c.name, type: c.type, nullable: c.nullable }));
        const rows = decodeParquet(bytes, cols);
        registry.set(`${request.dataset.id}@${request.snapshotId}`, rows);
        columnNames.set(`${request.dataset.id}@${request.snapshotId}`, cols.map(c => c.name));
      } catch { /* old stuntman */ }
      const expectedPhysical = request.expectedSnapshotId === null ? null : icebergSnapshotId(request.expectedSnapshotId);
      if (table.mainId !== expectedPhysical) return { ok: false, error: 'base_mismatch' };
      return { ok: true, metadataDigest: staged({ dataset: request.dataset, runId: request.runId, attemptId: request.attemptId, snapshotId: request.snapshotId, expectedSnapshotId: request.expectedSnapshotId, ...(request.operation ? { operation: request.operation } : {}) }, `${sha(bytes)}`) };
    },
    async scan(request) {
      const rows = registry.get(`${request.dataset.id}@${request.snapshotId}`);
      if (!rows) return null;
      const stored = columnNames.get(`${request.dataset.id}@${request.snapshotId}`) ?? [];
      const indexes = request.schema.columns.map(column => stored.indexOf(column.name));
      return Buffer.from(rows.map(row => `${JSON.stringify(indexes.map(index => row[index]!))}\n`).join(''));
    },
    async close() {
      await Promise.all([aws.stop(), fakePolaris.stop()]);
    },
  };
  return backend;
}
