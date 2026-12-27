// PostgreSQL and real services; Real Python/DuckDB/Parquet (256MiB without network).
// S3/Polaris/stage/scan are explicit doubles; Iceberg on disk is proved separately in test_replace.py.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Denied, unwrap } from '../../../../platform/catalog/src/index.ts';
import type { ConnectorRequest, ConnectorSpec, IngestionReceipt, LogicalSchema, Run } from '../../../../platform/contracts-ts/src/generated/types.ts';
import { createIdentityService, grantMembership, revokeMembership } from '../../../../platform/identity/src/index.ts';
import { TestIdp } from '../../../../platform/identity/src/testing.ts';
import { publishPolicy } from '../../../../platform/policy/src/index.ts';
import { createSearchService } from '../../../../platform/search/src/index.ts';
import { adminContext } from '../../../../platform/runs/src/testing.ts';
import { identityOf } from '../../../../platform/runs/test/pg/world.ts';
import { buildApp } from '../../../../platform/api/src/app.ts';
import catalogs from '../../../../platform/api/src/modules/catalogs.ts';
import queries from '../../../../platform/api/src/modules/queries.ts';
import ingestion from '../../../../platform/api/src/modules/ingestion.ts';
import { A, WS, buildTableWorld } from '../support/tabelas.ts';
import { offlineSandbox, overwriteBackend } from '../support/overwrite.ts';
import { icebergSnapshotId, tableIdentifier } from '../../../../platform/storage/src/index.ts';

test('overwrite: exact content, SELECT/Sample Data, replay, permissions, drift, CAS and rollback by revocation', { timeout: 240_000 }, async () => {
  const backend = await overwriteBackend();
  const w = await buildTableWorld(backend, { ingestion: {}, sandbox: offlineSandbox });
  const idp = await TestIdp.start();
  const unexpected: unknown[] = [];
  const api = buildApp({ modules: [catalogs, queries, ingestion], context: { readiness: [], db: w.app, runs: w.runs.runs, ingestion: w.ingestion,
    security: { identity: createIdentityService({ config: idp.config() }), search: createSearchService({ cursorKey: randomBytes(32), policyVersionKey: w.runs.policyKey }),
      policy: { versionKey: w.runs.policyKey }, catalog: w.catalog } }, onError: error => unexpected.push(error) });
  try {
    const who = identityOf(A, 'ana', { groups: ['ingestors'] });
    const actor = adminContext(A, WS);
    let keys = 0;
    const key = () => `overwrite-${++keys}`;
    const ctx = () => ({ requestId: key() });
    const rule = (policyId: string, kind: string, operations: string[], datasetId?: string, expired = false) => w.app.withTenant(A, s => publishPolicy(s, actor, {
      policyId, workspaceId: WS, subject: { kind: 'group', id: 'ingestors' }, resource: { kind, ...(datasetId ? { id: datasetId } : {}) }, operations,
      allowedColumns: ['id', 'valor', 'extra'], ...(expired ? { expiresAt: new Date(Date.now() - 60_000) } : {}),
    }));
    await w.app.withTenant(A, s => grantMembership(s, actor, { workspaceId: WS, subjectId: 'ana', subjectKind: 'human', groups: ['ingestors'] }));
    // The table is born from Carla. Since the DAT-58 amendment of ADR-26 the owner has `replace_snapshot` in the owner-read rule of the table itself; the
    // substitution permissions proved below (generic write, explicit rule, repeal) are those of Ana, who is from the group and is not owner.
    const creator = identityOf(A, 'carla', { groups: ['ingestors'] });
    await w.app.withTenant(A, s => grantMembership(s, actor, { workspaceId: WS, subjectId: 'carla', subjectKind: 'human', groups: ['ingestors'] }));
    // Who is not owner reads the table with USE CATALOG and USE SCHEMA, as in Datacube Catalog.
    for (const [kind, id, operation] of [['catalog', 'workspace', 'use_catalog'], ['schema', 'workspace.default', 'use_schema']] as const) {
      await w.app.withTenant(A, s => publishPolicy(s, actor, { policyId: `ingestors-${operation}`, workspaceId: WS, subject: { kind: 'group', id: 'ingestors' }, resource: { kind, id }, operations: [operation] }));
    }
    await rule('ingestors-connector', 'connector', ['create', 'read', 'ingest']);
    await rule('ingestors-pipeline', 'pipeline', ['execute']);
    await rule('ingestors-query', 'query', ['create', 'read', 'execute']);
    await rule('ingestors-dataset', 'dataset', ['create', 'read', 'write']);
    const token = await idp.token({ sub: 'ana', tenant: A, scope: 'datacube.read' });
    const creatorToken = await idp.token({ sub: 'carla', tenant: A, scope: 'datacube.read' });
    const call = async (method: 'GET' | 'POST', url: string, payload?: unknown, idem = key(), bearer = token) => {
      const response = await api.inject({ method, url, headers: { authorization: `Bearer ${bearer}`, 'idempotency-key': idem }, ...(payload ? { payload: JSON.stringify(payload), headers: { authorization: `Bearer ${bearer}`, 'idempotency-key': idem, 'content-type': 'application/json' } } : {}) });
      return { status: response.statusCode, body: response.json() as any };
    };
    const body: ConnectorRequest = { name: 'Pedidos overwrite', adapter: 'file', classification: 'internal', schemaDrift: 'reject', dedupeKeys: [],
      file: { format: 'csv', columns: [{ column: { name: 'id', type: 'string', nullable: false } }, { column: { name: 'valor', type: 'integer', nullable: false } }] } };
    const created = await call('POST', '/v1/connectors', body, key(), creatorToken);
    assert.equal(created.status, 201);
    const original = created.body as ConnectorSpec;
    const datasetId = original.dataset!.id;
    const csv = (lines: string[]) => Buffer.from(['id,valor', ...lines].join('\n') + '\n');
    const upload = async (connector: ConnectorSpec, lines: string[], idem = key(), requester = who) => unwrap(await w.app.withTenant(A, s => w.ingestion!.upload(s, requester, { connectorId: connector.ref.id, fileName: 'pedidos.csv', bytes: csv(lines), key: idem }, ctx()))).receipt;
    const read = async (id: string) => unwrap(await w.app.withTenant(A, s => w.ingestion!.getReceipt(s, who, id, ctx())));
    const tick = async (dispatcher = w.dispatcher) => { await dispatcher.tick(); await dispatcher.idle(); };
    const drive = async (receipt: IngestionReceipt) => {
      for (let i = 0; i < 8; i++) {
        await tick();
        const current = await read(receipt.ref.id);
        if (['published', 'failed', 'rejected', 'drift_pending'].includes(current.state)) return current;
      }
      throw new Error('upload not finished');
    };
    const versions = async () => (await w.app.withTenant(A, s => s.query<{ snapshot_id: string }>('SELECT snapshot_id FROM dados.datasets WHERE dataset_id = $1 ORDER BY version_no', [datasetId]))).rows.map(row => row.snapshot_id);
    const first = await drive(await upload(original, ['P-1,1', 'P-2,2', 'P-3,3'], key(), creator));
    assert.equal(first.state, 'published');
    const destination = { ...original.destination!, mode: 'replace' as const };
    const replaceBody = { ...body, name: 'Substituir pedidos', destination };
    assert.equal((await call('POST', '/v1/connectors', replaceBody)).status, 404, 'generic write does not grant replacement');
    await rule('replace-pedidos', 'dataset', ['replace_snapshot'], datasetId);
    await rule('ingestors-dataset', 'dataset', ['create', 'read']);
    const connectionKey = key();
    const replacement = await call('POST', '/v1/connectors', replaceBody, connectionKey);
    assert.equal(replacement.status, 201, JSON.stringify(replacement.body));
    const connector = replacement.body as ConnectorSpec;
    assert.equal(connector.dataset!.id, datasetId);
    assert.equal(connector.destination!.mode, 'replace');
    assert.equal((await call('POST', '/v1/connectors', replaceBody, connectionKey)).body.ref.id, connector.ref.id);
    assert.equal((await call('POST', '/v1/connectors', { ...replaceBody, destination: { ...destination, table: 'ausente' } })).status, 404);

    const sample = async () => {
      const started = await call('GET', `/v1/tables/${destination.catalog}/${destination.schema}/${destination.table}/sample`);
      assert.equal(started.status, 202, JSON.stringify(started.body));
      await tick();
      const run = started.body as Run;
      const result = unwrap(await w.app.withTenant(A, s => w.catalog.readResult(s, who, run.ref.id, { limit: 100 }, ctx())));
      return { id: run.ref.id, rows: result.rows.map(row => row.map(cell => cell.value)) };
    };
    assert.deepEqual((await sample()).rows, [['P-1', '1'], ['P-2', '2'], ['P-3', '3']]);
    const candidate = ['P-1,1', 'P-2,22', 'P-4,4'];
    const uploadKey = key();
    const pending = await upload(connector, candidate, uploadKey);
    await tick(); // only validation: the load run is admitted, nothing published
    assert.deepEqual(await versions(), [first.snapshot!.snapshotId]);
    const publishing = await read(pending.ref.id);
    assert.equal(publishing.state, 'publishing');
    const spec = (await w.app.withTenant(A, s => s.query<{ spec: any }>('SELECT spec FROM fundacao.runs WHERE run_id = $1', [publishing.publishRun!.id]))).rows[0]!.spec;
    assert.equal(spec.outputs[0].operation, 'replace_snapshot');
    assert.equal(spec.outputs[0].expectedSnapshot, first.snapshot!.snapshotId);
    w.faults.loseCommitResponses = 1;
    const replaced = await drive(pending);
    assert.equal(replaced.state, 'published', JSON.stringify(replaced));
    const expected = [['P-1', '1'], ['P-2', '22'], ['P-4', '4']];
    assert.deepEqual((await sample()).rows, expected);
    assert.equal((await upload(connector, candidate, uploadKey)).ref.id, pending.ref.id);
    assert.equal((await upload(connector, candidate)).state, 'duplicate');
    assert.equal((await versions()).length, 2);
    assert.deepEqual(backend.registry.get(`${datasetId}@${first.snapshot!.snapshotId}`)!.map(row => row.map(cell => cell.value)), [['P-1', '1'], ['P-2', '2'], ['P-3', '3']]);
    const saved = await call('POST', '/v1/queries:save', { queryId: 'conferir-overwrite', sql: `SELECT id, valor FROM "${datasetId}" ORDER BY id`, dialect: 'duckdb', parameters: null, datasets: [{ tenantId: A, workspaceId: WS, kind: 'dataset', id: datasetId, version: 'current' }] });
    assert.equal(saved.status, 201, JSON.stringify(saved.body));
    const selected = await call('POST', '/v1/queries', { query: saved.body.ref, parameters: {}, inputs: [replaced.snapshot], budget: { cpuMillis: 30_000, memoryBytes: 256 * 1024 ** 2, timeoutSeconds: 60, inputBytes: 1_048_576, outputBytes: 1_048_576, egressHosts: [], maxCalls: 0 } });
    assert.equal(selected.status, 202, JSON.stringify(selected.body));
    await tick();
    const selectedRows = unwrap(await w.app.withTenant(A, s => w.catalog.readResult(s, who, selected.body.ref.id, { limit: 100 }, ctx()))).rows;
    assert.deepEqual(selectedRows.map(row => row.map(cell => cell.value)), expected);

    // A new connector whose schema already contains an extra column still requires the drift decision.
    // Another rating: since #385 the replacement reuses the connector stopped by the same person and classification; this one needs to be born new, without changing the `connector`.
    const changed = { ...structuredClone(replaceBody), classification: 'restricted' as const };
    changed.file.columns.push({ column: { name: 'extra', type: 'string', nullable: true } });
    const changedConnector = (await call('POST', '/v1/connectors', changed)).body as ConnectorSpec;
    const drift = unwrap(await w.app.withTenant(A, s => w.ingestion!.upload(s, who, { connectorId: changedConnector.ref.id, fileName: 'drift.csv', bytes: Buffer.from('id,valor,extra\nP-1,1,x\n'), key: key() }, ctx()))).receipt;
    assert.equal((await drive(drift)).state, 'drift_pending');
    assert.equal((await versions()).length, 2);
    const invalid = await drive(await upload(connector, [',10']));
    assert.equal(invalid.state, 'rejected');
    assert.equal((await versions()).length, 2);
    const required = { ...structuredClone(replaceBody), classification: 'restricted' as const };
    required.schemaDrift = 'nullable_addition';
    required.file.columns.push({ column: { name: 'extra', type: 'string', nullable: false } });
    const requiredCreated = await call('POST', '/v1/connectors', required);
    assert.equal(requiredCreated.status, 201);
    const requiredUpload = unwrap(await w.app.withTenant(A, s => w.ingestion!.upload(s, who, { connectorId: requiredCreated.body.ref.id, fileName: 'required.csv', bytes: Buffer.from('id,valor,extra\nP-1,1,x\n'), key: key() }, ctx()))).receipt;
    const requiredDrift = await drive(requiredUpload);
    assert.equal(requiredDrift.state, 'drift_pending');
    assert.equal(requiredDrift.drift!.changes.find(change => change.column === 'extra')!.compatible, false);
    await assert.rejects(w.app.withTenant(A, s => w.ingestion!.decideDrift(s, who, requiredUpload.ref.id, 'evolve', key(), undefined, ctx())), { status: 422, code: 'capability_unsupported' });

    // The autoload keeps the delegation: revoking the service after upload prevents load.
    await w.app.withTenant(A, async s => {
      await grantMembership(s, actor, { workspaceId: WS, subjectId: 'svc-delegado', subjectKind: 'service', groups: ['delegates'] });
      // The delegated service also uses the pool (Can use valley by intersection with the person, since the management of pools de compute).
      for (const [kind, operations] of [['connector', ['read', 'ingest']], ['pipeline', ['execute']], ['dataset', ['write']], ['compute_pool', ['read', 'execute']]] as const) {
        await publishPolicy(s, actor, { policyId: `delegate-${kind}`, workspaceId: WS, subject: { kind: 'group', id: 'delegates' }, resource: { kind, ...(kind === 'dataset' ? { id: datasetId } : {}) }, operations: [...operations] });
      }
    });
    const delegated = { ...who, principal: { ...who.principal, delegatedSubjectId: 'svc-delegado' }, delegate: { subjectId: 'svc-delegado', groups: ['delegates'] } };
    const delegatedUpload = await upload(connector, ['P-1,11'], key(), delegated);
    await w.app.withTenant(A, s => revokeMembership(s, actor, { workspaceId: WS, subjectId: 'svc-delegado' }));
    assert.equal((await drive(delegatedUpload)).reason, 'politica_revogada');
    assert.equal((await versions()).length, 2);

    // The explicit rule of writing is a valid alternative; the generic is not valid after revocation.
    await rule('replace-pedidos', 'dataset', ['replace_snapshot'], datasetId, true);
    await rule('ingestors-dataset', 'dataset', ['create', 'read', 'write']);
    assert.equal((await call('POST', '/v1/connectors', replaceBody)).status, 404);
    await rule('write-pedidos', 'dataset', ['write'], datasetId);
    assert.equal((await call('POST', '/v1/connectors', replaceBody)).status, 201);
    const stale = await upload(connector, ['P-1,10', 'P-2,20']);
    await tick();
    const schema: LogicalSchema = { schemaVersion: '1.0', columns: body.file.columns.map(rule => rule.column) };
    const winner = await w.commitTo(datasetId, { schema, expectedSnapshotId: replaced.snapshot!.snapshotId, rows: [[{ type: 'string', value: 'P-9' }, { type: 'integer', value: '9' }]] });
    assert.equal((await drive(stale)).reason, 'base_mudou');
    assert.equal((await versions()).at(-1), winner.snapshotId);
    const physicalTable = await backend.polaris.loadTable(tableIdentifier({ tenantId: A, workspaceId: WS, id: datasetId }));
    assert.equal(physicalTable!.mainSnapshotId, icebergSnapshotId(winner.snapshotId));
    assert.equal(physicalTable!.snapshots.length, 3, 'only confirmed snapshots remained in the physical catalog');

    // Fall after physical CAS and revocation before recovery: returns to the parent, preserves receipts and confirmed content.
    const orphan = await upload(connector, ['P-1,100', 'P-4,400']);
    await tick();
    w.publisher.crashAfterPublish = 1;
    w.publisher.afterCrash = async () => { await rule('write-pedidos', 'dataset', ['write'], datasetId, true); };
    await tick(w.dispatcherWith({ commitTries: 1 }));
    delete w.publisher.afterCrash;
    assert.equal((await versions()).length, 3, 'the database did not confirm the ambiguous physical publication');
    w.clock.current = new Date(w.clock.current.getTime() + 31_000);
    const reconciled = await w.app.withTenant(A, s => w.runs.runs.reconcile(s, ctx()));
    assert.equal(reconciled.reverted, 1);
    assert.equal(reconciled.refused, 1);
    assert.equal((await read(orphan.ref.id)).reason, 'politica_revogada');
    assert.equal((await versions()).at(-1), winner.snapshotId);
    const restored = await backend.polaris.loadTable(tableIdentifier({ tenantId: A, workspaceId: WS, id: datasetId }));
    assert.equal(restored!.mainSnapshotId, icebergSnapshotId(winner.snapshotId));
    assert.equal(restored!.snapshots.length, 3);
    const physical = await w.publisher.published.at(-1);
    assert.ok(physical?.operation === 'replace_snapshot');
    const audits = (await w.app.withTenant(A, s => s.query<{ operation: string }>("SELECT operation FROM fundacao.audit WHERE operation = 'catalog.snapshot.replace' AND resource_id = $1", [datasetId]))).rows;
    assert.equal(audits.length, 1, 'a single audit of the confirmed replacement');
    // Membership of the human revoked after admission also cuts the commit, even with the group rule still active.
    await rule('write-pedidos', 'dataset', ['write'], datasetId);
    const ownRevoked = await upload(connector, ['P-1,999']);
    await tick();
    assert.equal((await read(ownRevoked.ref.id)).state, 'publishing');
    await w.app.withTenant(A, s => revokeMembership(s, actor, { workspaceId: WS, subjectId: 'ana' }));
    assert.equal((await drive(ownRevoked)).reason, 'politica_revogada');
    assert.equal((await versions()).length, 3);
    assert.deepEqual(unexpected, []);
  } finally {
    await api.close();
    await idp.stop();
    await w.close();
  }
});
