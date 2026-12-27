// The receipt as QUEM READ sees it: column that does not read disappear, line hidden by the line filter neither appears, and without proof, hides.
import test from 'node:test';
import assert from 'node:assert/strict';
import type { RowFilter } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ImportRow, StoredReport } from '../../src/index.ts';
import { noReadAccess, receiptOf, rowVisible, viewOf } from '../../src/view.ts';
import type { ReaderView } from '../../src/view.ts';

const session = { tenantId: 'tenant-a' } as unknown as TenantSession;
const config = {
  format: 'csv', encoding: 'utf-8', separator: ';', decimalSeparator: ',', thousandsSeparator: '.', dateFormat: 'dd/mm/yyyy', multilineFields: false,
  columns: [
    { column: { name: 'pedido_id', type: 'string', nullable: false } },
    { column: { name: 'cliente_id', type: 'string', nullable: false } },
    { column: { name: 'margem', type: 'decimal', nullable: false, precision: 5, scale: 2 } },
    { column: { name: 'documento', type: 'string', nullable: true }, sensitive: true },
  ],
} as unknown as ImportRow['config'];

const report: StoredReport = {
  fatal: null, rows: { total: 6, accepted: 3, quarantined: 3 }, sources: {},
  columns: [{ name: 'pedido_id', type: 'string', nullable: false }],
  drift: { changes: [{ column: 'margem', kind: 'tipo_alterado', before: 'decimal', after: 'string', compatible: false }, { column: 'obs', kind: 'coluna_nova', before: null, after: 'string', compatible: true }] },
  quarantine: [
    { line: 2, reasons: [{ column: 'margem', code: 'valor_invalido' }], sample: { pedido_id: 'P-1', cliente_id: 'C001', margem: 'abc', documento: '***' } },
    { line: 3, reasons: [{ column: 'pedido_id', code: 'formato_invalido' }], sample: { pedido_id: 'X', cliente_id: 'C009', margem: '1', documento: '***' } },
    { line: 4, reasons: [{ column: '(linha)', code: 'linha_grande_demais' }], sample: {} },
  ],
  acceptedDigest: `sha256:${'b'.repeat(64)}`,
};

const row = (extra: Partial<ImportRow> = {}): ImportRow => ({
  import_id: 'imp-1', connector_id: 'con-1', dataset_id: 'ds-1', file_name: 'pedidos.csv', file_size: '120', file_format: 'csv', file_sha256: 'a'.repeat(64), staged_key: 'staging/x', subject_id: 'ana',
  principal: { tenantId: 'tenant-a', workspaceId: 'ws-1', subjectId: 'ana', subjectKind: 'human', groups: [], purpose: 'interactive', sessionExpiresAt: '2026-10-22T20:00:00.000Z' },
  config, state: 'drift_pending', reason: null, decision: null, decided_by: null, duplicate_of: null, validate_run_id: 'run-1', publish_run_id: null, target_dataset_id: null, report,
  accepted_digest: report.acceptedDigest, applied: false, snapshot: null, dataset_version: null, lineage_id: null, schema_version: '1.0', publish_attempts: 0, batch_id: null, source_key: null, source_etag: null, revision: 3,
  created_at: new Date('2026-10-22T12:00:00Z'), updated_at: new Date('2026-10-22T12:00:05Z'), ...extra,
});
const connector = (schemaDrift: 'reject' | 'nullable_addition' | 'new_version' = 'new_version') => ({ connector_id: 'con-1', spec: { mode: 'incremental' as const, schemaDrift, dedupeKeys: ['pedido_id'], file: config } });

const full: ReaderView = { allowed: new Set(['pedido_id', 'cliente_id', 'margem', 'documento']), rowFilter: null };

test('who reads everything sees counts, sample (sensitive masked by the server) and the connector decision options', () => {
  const receipt = receiptOf(session, row(), connector(), full);
  assert.deepEqual(receipt.rows, { total: 6, accepted: 3, quarantined: 3 });
  assert.equal(receipt.quarantine.length, 3);
  assert.equal(receipt.quarantine[0]!.sample.documento, '***');
  assert.equal(receipt.quarantine[0]!.reasons[0]!.message, 'margem: número inválido');
  assert.deepEqual(receipt.drift!.options, { evolve: false, newVersion: true, reject: true });
  assert.equal(receipt.state, 'drift_pending');
  assert.equal(receipt.digest, `sha256:${'a'.repeat(64)}`);
});

test('the decision options follow the connector drift policy', () => {
  const compatibleOnly = row({ report: { ...report, drift: { changes: [report.drift!.changes[1]!] } } });
  assert.deepEqual(receiptOf(session, compatibleOnly, connector('nullable_addition'), full).drift!.options, { evolve: true, newVersion: false, reject: true });
  assert.deepEqual(receiptOf(session, compatibleOnly, connector('reject'), full).drift!.options, { evolve: false, newVersion: false, reject: true });
  assert.deepEqual(receiptOf(session, compatibleOnly, connector('new_version'), full).drift!.options, { evolve: true, newVersion: true, reject: true });
});

test('column that the person does not read disappears from the sample, the reasons and the change of schema (but not the new column)', () => {
  const view: ReaderView = { allowed: new Set(['pedido_id', 'cliente_id']), rowFilter: null };
  const receipt = receiptOf(session, row(), connector(), view);
  assert.deepEqual(Object.keys(receipt.quarantine[0]!.sample).sort(), ['cliente_id', 'pedido_id']);
  assert.equal(receipt.quarantine[0]!.reasons[0]!.column, '(coluna oculta)');
  assert.equal(JSON.stringify(receipt).includes('abc'), false);
  assert.deepEqual(receipt.drift!.changes.map(change => change.column), ['obs']);
});

test('line filter: hidden line does not appear and counts disappear (reveal the hidden lines)', () => {
  const filter: RowFilter = { column: 'cliente_id', operator: 'not_in', values: [{ type: 'string', value: 'C009' }] };
  const receipt = receiptOf(session, row(), connector(), viewOf({ allow: true, allowedColumns: ['pedido_id', 'cliente_id', 'margem'] } as never, filter));
  assert.deepEqual(receipt.rows, { total: null, accepted: null, quarantined: null });
  // C001 appears; C009 does not; the line without sample (without how to prove it) does not either.
  assert.deepEqual(receipt.quarantine.map(entry => entry.line), [2]);
});

test('rowVisible: only proves what you can prove (text column, in the sample and non-sensitive)', () => {
  const filter = (column: string, operator: 'in' | 'not_in', ...values: string[]): RowFilter => ({ column, operator, values: values.map(value => ({ type: 'string' as const, value })) as RowFilter['values'] });
  assert.equal(rowVisible(filter('cliente_id', 'in', 'C001'), { cliente_id: 'C001' }, config), true);
  assert.equal(rowVisible(filter('cliente_id', 'in', 'C001'), { cliente_id: 'C002' }, config), false);
  assert.equal(rowVisible(filter('cliente_id', 'not_in', 'C009'), { cliente_id: 'C001' }, config), true);
  assert.equal(rowVisible(filter('cliente_id', 'not_in', 'C009'), {}, config), false, 'missing column of the sample');
  assert.equal(rowVisible(filter('cliente_id', 'not_in', 'C009'), { cliente_id: null }, config), false);
  assert.equal(rowVisible(filter('documento', 'not_in', '123'), { documento: '***' }, config), false, 'masked sensitive column: value proves nothing');
  assert.equal(rowVisible(filter('margem', 'not_in', '9'), { margem: '1' }, config), false, 'column that is not text: different formats, can not compare');
  assert.equal(rowVisible(filter('desconhecida', 'in', 'x'), { desconhecida: 'x' }, config), false);
});

test('without dataset reading there is no count or sample, and the public state of "validated, in queue" is publishing', () => {
  const receipt = receiptOf(session, row({ state: 'ready' }), connector(), noReadAccess);
  assert.deepEqual([receipt.rows, receipt.quarantine, receipt.drift, receipt.state], [{ total: null, accepted: null, quarantined: null }, [], null, 'publishing']);
});

test('duplicate receipt, published and refused: status, message and references', () => {
  const duplicate = receiptOf(session, row({ state: 'duplicate', duplicate_of: 'imp-0', staged_key: null, report: null, validate_run_id: null, accepted_digest: null }), connector(), full);
  assert.deepEqual([duplicate.state, duplicate.duplicateOf?.id, duplicate.note], ['duplicate', 'imp-0', 'Arquivo idêntico ao envio imp-0: mesmo conteúdo, nada foi duplicado.']);
  const published = receiptOf(session, row({
    state: 'published', publish_run_id: 'run-2', target_dataset_id: 'ds-2', dataset_version: 'v2', lineage_id: 'lin-1', decision: 'new_version', schema_version: '2.0',
    snapshot: { resource: { tenantId: 'tenant-a', workspaceId: 'ws-1', kind: 'dataset', id: 'ds-2', version: 'v2' }, snapshotId: 'snap-1', digest: `sha256:${'c'.repeat(64)}` },
  }), connector(), full);
  assert.deepEqual([published.dataset.id, published.datasetVersion, published.schemaVersion, published.lineage?.id, published.publishRun?.id, published.drift], ['ds-2', 'v2', '2.0', 'lin-1', 'run-2', null]);
  assert.match(published.note, /Nova versão do schema 2\.0/);
  const rejected = receiptOf(session, row({ state: 'rejected', reason: 'codificacao_invalida', report: { ...report, fatal: 'codificacao_invalida', quarantine: [], rows: { total: 0, accepted: 0, quarantined: 0 }, drift: null } }), connector(), full);
  assert.deepEqual([rejected.state, rejected.reason], ['rejected', 'codificacao_invalida']);
});
