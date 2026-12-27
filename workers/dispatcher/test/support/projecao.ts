// Dataset projection -> objects with the PRODUCTION snapshot reader (DAT-39), in both table scenarios:
//   - fake (test/pg/projecao.test.ts, PC): the `scan` of the adapter double feeds the same reader in flow (readerFromScan);
//   - real (test/integration/projecao.test.ts, armazenamento.yml only): the actual Python reader (createPythonSnapshotReader) reads the snapshot of Polaris and SeaweedFS.
// What is proved: the snapshot event of the outbox, found by the system role, triggers the projection of the tenant; the Iceberg lines have seen typed objects; designing again
// does not duplicate; New snapshot (Iceberg only adds) brings only what is new and the rest keeps the review.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import type { ProjectionWorkerEvent, SnapshotReader } from '../../../../platform/ontology/src/index.ts';
import { createOntologyService, createProjectionWorker } from '../../../../platform/ontology/src/index.ts';
import { emitSnapshotCommitted } from '../../../../platform/ontology/src/testing.ts';
import { unwrap } from '../../../../platform/catalog/src/index.ts';
import type { CommitReceipt, LogicalSchema, SnapshotRef, TypedValue } from '../../../../platform/contracts-ts/src/generated/types.ts';
import { publishPolicy } from '../../../../platform/policy/src/index.ts';
import { createEventScanner } from '../../../../platform/runs/src/index.ts';
import { adminContext } from '../../../../platform/runs/src/testing.ts';
import { identityOf } from '../../../../platform/runs/test/pg/world.ts';
import { createPythonSnapshotReader } from '../../src/snapshot-reader.ts';
import { A, WS, buildTableWorld } from './tabelas.ts';
import type { ScanFn } from '../../src/inputs.ts';
import type { Backend } from './tabelas.ts';
import type { ScenarioOptions } from './cenarios.ts';

const schema: LogicalSchema = { schemaVersion: 'v1', columns: [{ name: 'id', type: 'string', nullable: false }, { name: 'status', type: 'string', nullable: false }, { name: 'valor', type: 'integer', nullable: false }] };
const str = (value: string): TypedValue => ({ type: 'string', value });
const int = (value: number): TypedValue => ({ type: 'integer', value: String(value) });
const rows = (list: Array<[string, string, number]>): TypedValue[][] => list.map(([id, status, valor]) => [str(id), str(status), int(valor)]);

/** The ontology reader on a `scan` memory (the PC stunt): NDJSON batches, such as the production reader delivers. */
export function readerFromScan(scan: ScanFn): SnapshotReader {
  return {
    async *read(request) {
      const body = await scan({ dataset: request.dataset, schema: request.schema, snapshotId: request.snapshot.snapshotId, maxRows: 100_001, maxBytes: 256 * 1024 ** 2 });
      if (body === null) throw new Error('snapshot inexistente');
      const lines = Buffer.from(body).toString('utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as TypedValue[]);
      for (let at = 0; at < lines.length; at += 2) yield lines.slice(at, at + 2);
    },
  };
}

export function defineProjectionScenarios(options: ScenarioOptions): void {
  const timeout = options.timeout ?? 180_000;
  const skip = options.skip ?? false;
  let backend: Backend;
  let w: Awaited<ReturnType<typeof buildTableWorld>>;
  before(async () => {
    if (skip) return;
    backend = await options.build();
    w = await buildTableWorld(backend);
  }, { timeout });
  after(async () => { if (w) await w.close(); });

  test('the snapshot event triggers the projection of the tenant: Iceberg lines have seen objects, repeat does not duplicate and the new snapshot adds only what is new', { skip, timeout }, async () => {
    const installer = adminContext(A, WS).actor;
    const reader = options.mode === 'real' ? createPythonSnapshotReader({ env: { ...process.env, DATACUBE_POLARIS_CATALOG: 'datacube' } as NodeJS.ProcessEnv }) : readerFromScan(backend.scan);
    const ontology = createOntologyService({ cursorKey: randomBytes(32), policy: { versionKey: w.runs.policyKey, now: () => w.clock.current }, catalog: w.catalog, reader, now: () => w.clock.current });
    const eventScanner = createEventScanner({ connectionString: w.runs.testDb.systemUrl });
    const modeler = identityOf(A, 'maria', { groups: ['modelers'] });
    try {
      const input = await w.dataset('proj-pedidos', { schema, rows: rows([['P-1', 'open', 10], ['P-2', 'delayed', 20], ['P-3', 'open', 30]]) });
      const dataset = { tenantId: A, workspaceId: WS, kind: 'dataset', id: input.id, version: 'current' };
      await w.app.withTenant(A, async s => {
        await publishPolicy(s, { actor: installer, requestId: 'seed' }, { policyId: 'modelers-types', workspaceId: WS, subject: { kind: 'group', id: 'modelers' }, resource: { kind: 'object-type' }, operations: ['create', 'read', 'write'], allowedColumns: ['id', 'status', 'valor'] });
        await publishPolicy(s, { actor: installer, requestId: 'seed' }, { policyId: 'modelers-dataset', workspaceId: WS, subject: { kind: 'group', id: 'modelers' }, resource: { kind: 'dataset', id: input.id }, operations: ['read'], allowedColumns: ['id', 'status', 'valor'] });
      });
      const column = (name: string, type: 'string' | 'integer') => ({ column: { name, type, nullable: false }, owner: 'source' as const, derivation: null });
      await w.app.withTenant(A, async s => unwrap(await ontology.createType(s, modeler, {
        typeId: 'pedido', identifierProperty: 'id', properties: [column('id', 'string'), column('status', 'string'), column('valor', 'integer')], interfaces: [], relations: [], projection: { dataset, strategy: 'materialized' },
      }, 'type-pedido', { requestId: 'req-type' })));
      const emit = (snapshot: SnapshotRef) => w.app.withTenant(A, s => emitSnapshotCommitted(s, { workspaceId: WS, receipt: { outputs: [snapshot] } as unknown as CommitReceipt }));
      await emit(input.snapshot!);

      // The system role finds the tenant by the event; the worker projects what is pending on it.
      assert.ok((await eventScanner.tenants()).includes(A));
      // The worker records what happens (projected, failed, error) for the message of an assertion that fails to say the cause, and not only "processed 0".
      const trail: ProjectionWorkerEvent[] = [];
      const explain = (step: string, report: unknown): string => `${step}: ${JSON.stringify({ report, trail })}`;
      const worker = createProjectionWorker({ db: w.app, ontology, tenants: () => eventScanner.tenants(), subject: 'svc-dispatcher', log: event => trail.push(event) });
      const objects = async () => (await w.runs.testDb.admin.query("SELECT object_id, revision, lifecycle, properties FROM ontologia.objects WHERE tenant_id = $1 AND type_id = 'pedido' ORDER BY object_id", [A])).rows;
      const first = await worker.sweep();
      assert.deepEqual([first.errors, first.failed], [0, 0], explain('primeira passada', first));
      assert.ok(first.processed >= 1, explain('primeira passada', first));
      const projected = await objects();
      assert.deepEqual(projected.map(row => row.object_id), ['pedido:P-1', 'pedido:P-2', 'pedido:P-3']);
      assert.deepEqual(projected.map(row => [row.properties.status.value, row.properties.valor.value]), [['open', '10'], ['delayed', '20'], ['open', '30']]);

      // Repeat does not duplicate or go up revision.
      const repeated = await worker.sweep();
      assert.equal(repeated.processed, 0, explain('repetição', repeated));
      assert.deepEqual((await objects()).map(row => row.revision), projected.map(row => row.revision));

      // New snapshot. Iceberg `stage` only ACRESCENTA (no rewriting or removal in v1): Snapshot 2 is 1 plus the lines sent, and resend P-1 would give repeated key
      // (`duplicate_key`, the projection refuses and the event is pending). So what comes in is just what is new (P-4); the rest keeps the review. Line that changes and line that
      // disappears (tombstone) are proven in platform/ontology/test/pg/projection.test.ts; here the proof is the way: outbox event, snapshot reader and objects.
      const second = await w.commitTo(input.id, { rows: rows([['P-4', 'open', 40]]), schema, expectedSnapshotId: input.snapshot!.snapshotId });
      await emit(second);
      const next = await worker.sweep();
      assert.deepEqual([next.errors, next.failed], [0, 0], explain('snapshot novo', next));
      assert.ok(next.processed >= 1, explain('snapshot novo', next));
      const after = await objects();
      assert.deepEqual(after.map(row => row.object_id), ['pedido:P-1', 'pedido:P-2', 'pedido:P-3', 'pedido:P-4']);
      assert.deepEqual(after.slice(0, 3).map(row => [row.revision, row.lifecycle, row.properties.status.value]), projected.map(row => [row.revision, row.lifecycle, row.properties.status.value]), 'What already existed does not change');
      assert.deepEqual([after[3]!.lifecycle, after[3]!.properties.status.value, after[3]!.properties.valor.value], ['live', 'open', '40']);
      assert.equal((await worker.sweep()).processed, 0, 'the new snapshot event was consumed');
    } finally {
      await eventScanner.close();
    }
  });
}
