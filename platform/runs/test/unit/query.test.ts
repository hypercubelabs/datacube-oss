// Published body of the SQL consultation (DAT-39): strict form, parameter contract and the request conference against it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { digest } from '@datacube/contracts-ts';
import type { ExecutionRequest, LogicalColumn, LogicalSchema } from '@datacube/contracts-ts';
import { checkQueryRequest } from '../../src/query.ts';
import { duckdbMaxMemoryBytes, duckdbMinMemoryBytes, noParametersColumn, pythonMaxMemoryBytes, parametersContractIsValid, parametersMatch, parseSqlQuery, profiles } from '../../src/profiles.ts';
import { loadDuckdbAdapter, loadPythonAdapter, parametersContract, testBudget } from '../../src/testing.ts';

const body = (extra: Record<string, unknown> = {}) => JSON.stringify({ language: 'sql', dialect: 'duckdb', sql: 'SELECT 1 AS um FROM "pedidos"', datasets: ['pedidos'], parameters: parametersContract(), ...extra });
const column = (name: string, type: LogicalColumn['type'], extra: Partial<LogicalColumn> = {}): LogicalColumn => ({ name, type, nullable: false, ...extra });
const dec = column('minimo', 'decimal', { precision: 18, scale: 2 });

test('the duckdb profile performs query artifacts, requires 256 MiB and the python follows with its', () => {
  assert.deepEqual(profiles.duckdb!.definitionKinds, ['query']);
  assert.equal(profiles.duckdb!.minMemoryBytes, duckdbMinMemoryBytes);
  assert.equal(duckdbMinMemoryBytes, 256 * 1024 ** 2);
  assert.deepEqual(profiles.python!.definitionKinds, ['action', 'notebook', 'pipeline', 'function', 'file']);
  assert.equal(profiles.python!.minMemoryBytes, undefined);
  // The profile limits are those of the sandbox in adapter.json (the Docker proxy refuses above): admission uses the smallest between the pool and the engine.
  assert.equal(profiles.duckdb!.maxMemoryBytes, duckdbMaxMemoryBytes);
  assert.equal(profiles.duckdb!.maxMemoryBytes, loadDuckdbAdapter().sandbox.maxMemoryBytes);
  assert.equal(profiles.python!.maxMemoryBytes, pythonMaxMemoryBytes);
  assert.equal(profiles.python!.maxMemoryBytes, loadPythonAdapter().sandbox.maxMemoryBytes);
  assert.equal(loadDuckdbAdapter().sandbox.minMemoryBytes, duckdbMinMemoryBytes);
});

test('parseSqlQuery: strict body and what it returns', () => {
  const parsed = parseSqlQuery(body())!;
  assert.deepEqual([parsed.language, parsed.entrypoint, parsed.source, parsed.datasets, parsed.secrets, parsed.outputs], ['sql', 'query', 'SELECT 1 AS um FROM "pedidos"', ['pedidos'], [], []]);
  assert.equal(parsed.parameters.schema.columns[0]!.name, noParametersColumn);
  const bad: Array<[string, string | null]> = [
    ['null', null], ['json ruim', '{'], ['array', '[]'], ['chave a mais', body({ extra: 1 })], ['linguagem', body({ language: 'python' })], ['dialeto', body({ dialect: 'ansi-sql' })],
    ['sql vazio', body({ sql: '  ' })], ['sql com NUL', body({ sql: 'SELECT 1\u0000' })], ['sql grande demais', body({ sql: 'x'.repeat(100_001) })],
    ['dataset repetido', body({ datasets: ['a', 'a'] })], ['dataset com id inválido', body({ datasets: ['a b'] })], ['dataset que não é texto', body({ datasets: [1] })], ['sem parâmetros', body({ parameters: undefined })],
    ['digest do contrato errado', body({ parameters: { ...parametersContract(), schemaDigest: `sha256:${'0'.repeat(64)}` } })],
  ];
  for (const [name, content] of bad) assert.equal(parseSqlQuery(content), null, name);
  // DAT-102b: query without table (SELECT 1) does not declare dataset and is accepted.
  assert.deepEqual(parseSqlQuery(body({ datasets: [] }))?.datasets, []);
});

test('previous artifact requires closed dependence with subject, revision and digest of the definition',()=>{
 const definition={version:'1.1',source:'preview.data.orders',dimensions:[{name:'region',expr:'region'}],measures:[{name:'total',expr:'SUM(amount)'}]};
 const resource={tenantId:'t',workspaceId:'w',kind:'metric_view',id:'metric',version:'draft:new'};
 const draft={mode:'draft',subjectId:'ana',revision:null,definition,digest:digest(definition),requiredColumns:['source.amount'],resource};
 assert.ok(parseSqlQuery(body({metricDependencies:[draft]})));
 for(const dependency of [{...draft,extra:true},{...draft,subjectId:undefined},{...draft,digest:digest('other')},{...draft,revision:1},{...draft,resource:{...resource,version:'1'}}])assert.equal(parseSqlQuery(body({metricDependencies:[dependency]})),null);
 const published={resource:{...resource,version:'1'},digest:digest(definition),requiredColumns:['source.amount']};
 assert.ok(parseSqlQuery(body({metricDependencies:[published]})),'old publications remain accepted');
});

test('parameter contract: name of $parameter, types that SQL connects and contract of "no parameters"', () => {
  const contract = (columns: LogicalColumn[]) => parametersContract(columns);
  assert.ok(parametersContractIsValid(contract([dec, column('ate', 'date', { nullable: true }), column('quando', 'timestamp', { timezone: 'UTC' }), column('nome', 'string'), column('n', 'integer'), column('ok', 'boolean')])));
  assert.ok(parametersContractIsValid(contract([])));
  for (const columns of [[column('com-hifen', 'string')], [column('1numero', 'string')], [column('bin', 'binary')], [column('geo', 'geometry', { crs: 'EPSG:4326' })], [column('a', 'string'), column('a', 'integer')], [column(noParametersColumn, 'string'), column('b', 'string')], [column(noParametersColumn, 'boolean'), column('x', 'boolean')],
    // The reserved name only goes with the expected type: Boolean ANULABLE, alone.
    [column(noParametersColumn, 'string', { nullable: true })], [column(noParametersColumn, 'integer', { nullable: true })], [column(noParametersColumn, 'boolean')]]) {
    assert.equal(parametersContractIsValid(contract(columns)), false, JSON.stringify(columns.map(c => c.name)));
  }
  const schema: LogicalSchema = { columns: [column('a', 'string')], schemaVersion: 'v1' };
  assert.equal(parametersContractIsValid({ schema, schemaDigest: digest({ ...schema, schemaVersion: 'v2' }) }), false);
  assert.equal(parametersContractIsValid({ schema }), false);
});

test('parametersMatch: exactly the declared, column type, null only where it can', () => {
  const contract = parametersContract([dec, column('ate', 'date', { nullable: true })]);
  const ok = { minimo: { type: 'decimal', value: '1.00' }, ate: { type: 'date', value: '2026-01-01' } };
  assert.ok(parametersMatch(contract, ok));
  assert.ok(parametersMatch(contract, { ...ok, ate: { type: 'null', value: null } }));
  assert.equal(parametersMatch(contract, { minimo: ok.minimo }), false);
  assert.equal(parametersMatch(contract, { ...ok, minimo: { type: 'null', value: null } }), false);
  assert.equal(parametersMatch(contract, { ...ok, minimo: { type: 'integer', value: '1' } }), false);
  assert.equal(parametersMatch(contract, { ...ok, sobra: { type: 'string', value: 'x' } }), false);
  assert.ok(parametersMatch(parametersContract(), {}));
  assert.equal(parametersMatch(parametersContract(), { a: { type: 'string', value: 'x' } }), false);
});

test('parametersMatch: decimal respect whole part and column scale', () => {
  const contract = parametersContract([column('valor', 'decimal', { precision: 4, scale: 2 })]);
  const value = (n: string) => ({ valor: { type: 'decimal', value: n } });
  assert.ok(parametersMatch(contract, value('99.99')));
  assert.ok(parametersMatch(contract, value('0.01')));
  assert.equal(parametersMatch(contract, value('100')), false);
  assert.equal(parametersMatch(contract, value('100.00')), false);
  assert.equal(parametersMatch(contract, value('0.001')), false);
});

test('checkQueryRequest: entries only between the declared datasets, at least one, and the contract parameters', () => {
  const definition = parseSqlQuery(body({ datasets: ['pedidos', 'clientes'], parameters: parametersContract([dec]) }))!;
  const input = (id: string, kind = 'dataset') => ({ resource: { tenantId: 't', workspaceId: 'w', kind, id, version: 'v1' }, snapshotId: 's', digest: `sha256:${'a'.repeat(64)}` });
  const request = (inputs: ExecutionRequest['inputs'], parameters: ExecutionRequest['parameters'] = { minimo: { type: 'decimal', value: '1.00' } }): ExecutionRequest => ({
    definition: { tenantId: 't', workspaceId: 'w', kind: 'query', id: 'q', version: '1' }, runtime: { tenantId: 't', workspaceId: 'w', kind: 'runtime', id: 'duckdb', version: '1' }, inputs, parameters, budget: testBudget,
  });
  assert.equal(checkQueryRequest(definition, request([input('pedidos')])), null);
  assert.equal(checkQueryRequest(definition, request([input('pedidos'), input('clientes')])), null);
  const refusal = (outcome: ReturnType<typeof checkQueryRequest>) => (outcome && !outcome.ok ? [outcome.refusal.status, outcome.refusal.code] : null);
  assert.deepEqual(refusal(checkQueryRequest(definition, request([input('outro')]))), [422, 'capability_unsupported']);
  assert.deepEqual(refusal(checkQueryRequest(definition, request([input('pedidos'), input('outro')]))), [422, 'capability_unsupported']);
  assert.deepEqual(refusal(checkQueryRequest(definition, request([]))), [422, 'capability_unsupported']);
  assert.deepEqual(refusal(checkQueryRequest(definition, request([input('pedidos', 'object-type')]))), [422, 'capability_unsupported']);
  assert.deepEqual(refusal(checkQueryRequest(definition, request([input('pedidos')], {}))), [400, 'invalid_schema']);
});
