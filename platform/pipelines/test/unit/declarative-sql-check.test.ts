// Release gate: the ETL pipeline reads the collection spreadsheet by short or three-part names, accepts decimal and explains each refusal in English.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Refusal } from '@datacube/contracts-ts';
import type { Budget, LogicalSchema, Problem } from '@datacube/contracts-ts';
import { checkSql, executableSql, sqlFunctions } from '../../src/declarative-sql-check.ts';
import { refusalMessage, runFailureMessage } from '../../src/declarative-failures.ts';

// Test sheet columns (acervo.csv): the weight is decimal(18,1).
const acervo: LogicalSchema = { schemaVersion: '1', columns: [
  { name: 'numero_registro', type: 'string', nullable: false }, { name: 'tipo', type: 'string', nullable: true }, { name: 'titulo', type: 'string', nullable: true },
  { name: 'data', type: 'date', nullable: true }, { name: 'numero_folhas', type: 'integer', nullable: true }, { name: 'peso_kg', type: 'decimal', precision: 18, scale: 1, nullable: true },
] };
const schema = (...columns: LogicalSchema['columns']): LogicalSchema => ({ schemaVersion: '1', columns });
const tables = [{ alias: 'fes_acervo', schema: acervo }];
const message = (fn: () => void): string => { try { fn(); } catch (error) { assert.ok(error instanceof Refusal, String(error)); assert.equal(error.status, 422); return error.extras?.message ?? ''; } assert.fail('esperava recusa'); };
const objetos = schema({ name: 'numero_registro', type: 'string', nullable: false }, { name: 'titulo', type: 'string', nullable: true }, { name: 'peso_kg', type: 'decimal', precision: 18, scale: 1, nullable: true });

test('name of three or two parts turns alias only in the text that executes; literal, comments and qualified columns become', () => {
  assert.equal(executableSql("SELECT a.tipo FROM workspace.default.fes_acervo a WHERE titulo <> 'workspace.default.fes_acervo' -- from workspace.default.x", 'workspace'),
    `SELECT a.tipo FROM "fes_acervo" a WHERE titulo <> 'workspace.default.fes_acervo' -- from workspace.default.x`);
  assert.equal(executableSql('SELECT * FROM default.fes_acervo JOIN fes_unidades u ON 1 = 1', 'workspace'), 'SELECT * FROM "fes_acervo" JOIN fes_unidades u ON 1 = 1');
  assert.equal(executableSql('SELECT * FROM fes_acervo', 'workspace'), 'SELECT * FROM fes_acervo');
});

test('the four tables per type, with decimal weight, pass by short name and complete', () => {
  for (const [name, tipo] of [['fes_fotografias', 'Fotografia'], ['fes_plantas', 'Planta'], ['fes_documentos', 'Documento'], ['fes_objetos', 'Objeto museológico']]) {
    for (const from of ['workspace.default.fes_acervo', 'fes_acervo']) {
      checkSql({ name: name!, sql: `SELECT numero_registro, titulo, peso_kg FROM ${from} WHERE tipo = '${tipo}'`, outputSchema: objetos }, 'workspace', tables);
    }
  }
  // SELECT * returns the columns in the order of the table; round and add decimal also goes.
  checkSql({ name: 'tudo', sql: "SELECT * FROM workspace.default.fes_acervo WHERE tipo = 'Planta'", outputSchema: acervo }, 'workspace', tables);
  checkSql({ name: 'peso', sql: 'SELECT tipo, ROUND(SUM(peso_kg), 1) AS peso_kg, COUNT(*) AS itens FROM fes_acervo GROUP BY tipo',
    outputSchema: schema({ name: 'tipo', type: 'string', nullable: true }, { name: 'peso_kg', type: 'decimal', precision: 18, scale: 1, nullable: true }, { name: 'itens', type: 'integer', nullable: false }) }, 'workspace', tables);
  // One file reads another from the same pipeline (declared dependency) by the filename.
  checkSql({ name: 'leves', sql: 'SELECT numero_registro, titulo, peso_kg FROM fes_objetos WHERE peso_kg < 1', outputSchema: objetos }, 'workspace', [{ alias: 'fes_objetos', schema: objetos }]);
});

test('each refusal says the file and the reason, in English', () => {
  const sql = (text: string, output = objetos) => message(() => checkSql({ name: 'fes_objetos', sql: text, outputSchema: output }, 'workspace', tables));
  assert.match(sql('SELECT numero_registro, titulo, peso_kg FROM fes_acervo; DROP TABLE fes_acervo'), /^fes_objetos\.sql must contain a single SELECT statement\.$/);
  assert.match(sql("SELECT numero_registro, titulo, date('now') AS peso_kg FROM fes_acervo"), /uses function date, which ETL pipeline SQL does not allow\. Allowed functions: abs/);
  assert.match(sql('SELECT numero_registro, titulo, peso_kg FROM fes_unidades'), /reads table fes_unidades, which is not one of its inputs/);
  assert.match(sql('SELECT numero_registro, titulo, peso FROM fes_acervo'), /no such column: peso/);
  assert.match(sql('SELECT numero_registro, peso_kg FROM fes_acervo'), /returns columns \(numero_registro, peso_kg\), but the declared columns are \(numero_registro, titulo, peso_kg\)/);
  assert.match(sql('SELECT numero_registro, titulo, peso_kg FROM fes_acervo', schema(objetos.columns[0]!, objetos.columns[1]!, { name: 'peso_kg', type: 'string', nullable: true })),
    /column peso_kg comes from fes_acervo\.peso_kg \(decimal\(18,1\)\), but is declared string/);
  assert.match(message(() => checkSql({ name: 'x', sql: 'SELECT n FROM t', outputSchema: schema({ name: 'n', type: 'string', nullable: true }) }, 'workspace', [{ alias: 't', schema: schema({ name: 'n', type: 'geometry', nullable: true }) }])),
    /Table t has columns of a type ETL pipeline SQL cannot read: n \(geometry\)/);
  assert.match(sql("ATTACH 'x.db' AS y"), /fes_objetos\.sql: near "ATTACH"|may only read its input tables/);
});

test('the checker function list is the same as Python runner', () => {
  const runner = readFileSync(new URL('../../src/declarative-sql.py', import.meta.url), 'utf8');
  const listed = [...(/^FUNCTIONS = \(([^)]*)\)/m.exec(runner)?.[1] ?? '').matchAll(/'([a-z_]+)'/g)].map(m => m[1]);
  assert.deepEqual(listed, [...sqlFunctions]);
});

test('run failure turns sentence: runner\'s reason first; otherwise, by the trouble code and field', () => {
  const budget: Budget = { cpuMillis: 60000, memoryBytes: 256 * 1024 ** 2, timeoutSeconds: 120, inputBytes: 1024 ** 2, outputBytes: 16 * 1024 ** 2, egressHosts: [], maxCalls: 0 };
  const failure = (code: Problem['code'], field?: string): Problem => ({ type: 'about:blank', title: code, status: 422, code, requestId: 'r', retryable: false, details: field ? [{ field, reason: 'denied' }] : [] });
  const runner = 'Column peso_kg of table fes_objetos is declared decimal(18,1), but the query returns more than 1 decimal places. Use ROUND(..., 1).';
  assert.equal(runFailureMessage('fes_objetos', failure('invalid_schema', 'run.outputs'), budget, runner), runner);
  assert.equal(runFailureMessage('fes_objetos', failure('lease_expired'), budget), "Table fes_objetos did not finish within the pipeline's time limit of 120 seconds.");
  assert.match(runFailureMessage('fes_objetos', failure('quota_exceeded', 'run.inputs'), budget), /input table of fes_objetos is larger than an ETL pipeline can read/);
  assert.match(runFailureMessage('fes_objetos', failure('quota_exceeded', 'run.outputs'), budget), /output limit of 16 MiB/);
  assert.match(runFailureMessage('fes_objetos', failure('quota_exceeded'), budget), /256 MiB of memory, 60 seconds of CPU/);
  for (const code of ['invalid_schema', 'dependency_unavailable'] as const) assert.doesNotMatch(runFailureMessage('fes_objetos', failure(code), budget), new RegExp(code));
  assert.match(refusalMessage(new Refusal(503, 'dependency_unavailable', [{ field: 'compute.capacity', reason: 'required' }])), /no compute was available/);
  assert.equal(refusalMessage(new Refusal(422, 'invalid_schema', [], { message: 'fes_objetos.sql: x.' })), 'fes_objetos.sql: x.');
});
