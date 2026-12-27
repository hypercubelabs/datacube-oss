// The report the sandbox function returns is unreliable: the server checks everything and REFAZ writes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ReportRejected, parseReport } from '../../src/index.ts';

const declared = { names: new Set(['pedido_id', 'documento', 'valor']), sensitive: new Set(['documento']) };
const limits = { maxRows: 200_000, quarantineSample: 50 };
const digest = `sha256:${'a'.repeat(64)}`;

const good = () => ({
  v: 1, fatal: null, rows: { total: 10, accepted: 8, quarantined: 2 },
  columns: [{ name: 'pedido_id', type: 'string', nullable: false }, { name: 'valor', type: 'decimal', nullable: false, precision: 12, scale: 2 }],
  sources: { pedido_id: 'Número do Pedido', valor: 'Valor' },
  drift: null,
  quarantine: [{ line: 3, reasons: [{ column: 'valor', code: 'valor_invalido' }], sample: { pedido_id: 'P-3', valor: 'abc' } }],
  acceptedDigest: digest,
});

test('Good report passes and turns what the receipt guard', () => {
  const report = parseReport(good(), declared, limits);
  assert.deepEqual(report.rows, { total: 10, accepted: 8, quarantined: 2 });
  assert.equal(report.quarantine[0]!.sample.valor, 'abc');
  assert.equal(report.acceptedDigest, digest);
});

test('the writing is redone on the server: sensitive column turns ***, undeclared column goes somewhere, long value is cut', () => {
  const raw = good();
  raw.quarantine = [{ line: 3, reasons: [{ column: 'documento', code: 'formato_invalido' }], sample: { documento: '123.456.789-00', pedido_id: 'x'.repeat(500), observacao_extra: 'SEGREDO', 'outra': null } as never }];
  const report = parseReport(raw, declared, limits);
  assert.deepEqual(Object.keys(report.quarantine[0]!.sample).sort(), ['documento', 'pedido_id']);
  assert.equal(report.quarantine[0]!.sample.documento, '***');
  assert.equal(report.quarantine[0]!.sample.pedido_id!.length, 200);
  assert.ok(!JSON.stringify(report).includes('SEGREDO') && !JSON.stringify(report).includes('123.456'));
});

test('line with cell number different from header does not take sample: server zeros sample even if function returns it', () => {
  const raw = good();
  raw.quarantine = [{ line: 3, reasons: [{ column: '(linha)', code: 'formato_invalido' }], sample: { pedido_id: 'Silva', valor: '111.222.333-44' } }];
  const report = parseReport(raw, declared, limits);
  assert.deepEqual(report.quarantine[0]!.sample, {});
  assert.ok(!JSON.stringify(report).includes('111.222'));
  // If the reason column is the whole row column, not a column declared with value left: the position of values is unreliable.
  const mixed = good();
  mixed.quarantine = [{ line: 3, reasons: [{ column: 'valor', code: 'valor_invalido' }, { column: '(linha)', code: 'formato_invalido' }], sample: { pedido_id: 'P-3', valor: 'abc' } }];
  assert.deepEqual(parseReport(mixed, declared, limits).quarantine[0]!.sample, {});
});

test('schema change: compatible only new column; function does not decide compatibility', () => {
  const raw = good();
  raw.drift = { changes: [{ column: 'obs', kind: 'coluna_nova', before: null, after: 'string', compatible: true }, { column: 'valor', kind: 'tipo_alterado', before: 'decimal', after: 'string', compatible: false }] } as never;
  assert.equal(parseReport(raw, declared, limits).drift!.changes.length, 2);
  const lying = good();
  lying.drift = { changes: [{ column: 'valor', kind: 'tipo_alterado', before: 'decimal', after: 'string', compatible: true }] } as never;
  assert.throws(() => parseReport(lying, declared, limits), ReportRejected);
});

test('crooked report is refused: non-closed counts, types, sizes, digest and file refusal with data', () => {
  const bad: Array<(raw: ReturnType<typeof good>) => void> = [
    raw => { raw.rows.accepted = 9; },
    raw => { raw.rows.total = 1_000_000; },
    raw => { (raw as { v: number }).v = 2; },
    raw => { (raw as { fatal: unknown }).fatal = 'inventado'; },
    raw => { raw.columns = []; },
    raw => { raw.columns.push(raw.columns[0]!); },
    raw => { raw.columns[0] = { name: 'x', type: 'geometry', nullable: true } as never; },
    raw => { delete (raw.sources as Record<string, string>).valor; },
    raw => { (raw.quarantine[0]!.reasons[0] as { code: string }).code = 'qualquer'; },
    raw => { raw.quarantine[0]!.reasons = []; },
    raw => { raw.quarantine[0]!.line = 0; },
    raw => { (raw.quarantine[0]!.sample as Record<string, unknown>).pedido_id = 12; },
    raw => { raw.quarantine = Array.from({ length: 3 }, () => raw.quarantine[0]!); raw.rows = { total: 10, accepted: 9, quarantined: 1 }; },
    raw => { (raw as { acceptedDigest: unknown }).acceptedDigest = 'sha256:curto'; },
    raw => { (raw as { acceptedDigest: unknown }).acceptedDigest = null; },
    raw => { (raw as { fatal: unknown }).fatal = 'cabecalho_invalido'; },
  ];
  for (const [index, change] of bad.entries()) {
    const raw = good();
    change(raw);
    assert.throws(() => parseReport(raw, declared, limits), ReportRejected, `caso ${index}`);
  }
  for (const value of [null, 'texto', 1, [], {}]) assert.throws(() => parseReport(value, declared, limits), ReportRejected);
});

test('file that after converted does not fit in output is a known refusal', () => {
  const report = parseReport({ v: 1, fatal: 'saida_grande_demais', rows: { total: 0, accepted: 0, quarantined: 0 }, columns: [], sources: {}, drift: null, quarantine: [], acceptedDigest: null }, declared, limits);
  assert.equal(report.fatal, 'saida_grande_demais');
});

test('entire refused file: known fatal, no columns or digest', () => {
  const report = parseReport({ v: 1, fatal: 'codificacao_invalida', rows: { total: 0, accepted: 0, quarantined: 0 }, columns: [], sources: {}, drift: null, quarantine: [], acceptedDigest: null }, declared, limits);
  assert.equal(report.fatal, 'codificacao_invalida');
});

test('the quarantine does not pass from the sample limit configured', () => {
  const raw = good();
  raw.rows = { total: 10, accepted: 3, quarantined: 7 };
  raw.quarantine = Array.from({ length: 7 }, (_, index) => ({ line: index + 2, reasons: [{ column: 'valor', code: 'valor_invalido' }], sample: {} })) as never;
  assert.equal(parseReport(raw, declared, { maxRows: 100, quarantineSample: 7 }).quarantine.length, 7);
  assert.throws(() => parseReport(raw, declared, { maxRows: 100, quarantineSample: 5 }), ReportRejected);
});
