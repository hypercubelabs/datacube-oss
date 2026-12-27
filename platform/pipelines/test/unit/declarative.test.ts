import test from 'node:test';
import assert from 'node:assert/strict';
import { Refusal, isValid } from '@datacube/contracts-ts';
import { readFileSync } from 'node:fs';
import type { DeclarativeEvent, DeclarativePipelineRequest } from '@datacube/contracts-ts';
import { ordered, validateDefinition, sqlDefinition, pythonDefinition, fileName, implementationDigest, sqlImplementationDigest, pythonImplementationDigest } from '../../src/declarative-definition.ts';
import { checkPython, pythonReferences } from '../../src/declarative-sql-check.ts';
import { spawnSync } from 'node:child_process';
import { MAX_OUTPUT_ROWS } from '../../src/declarative-coordinator.ts';
test('closed declarative contract, DAG and exact types; SQL is given within the fixed function', () => {
  const body = JSON.parse(readFileSync(new URL('../../../../contracts/fixtures/valid.json', import.meta.url), 'utf8')).DeclarativePipelineRequest as DeclarativePipelineRequest;
  const valid = validateDefinition(body, 'tenant', 'workspace'); assert.equal(ordered(valid)[0]!.name, 'totals');
  assert.equal(isValid('DeclarativePipelineRequest', { ...body, extra: 1 }), false);
  // Mode continuous (JOB-22): accepted; update keeps running and processes new data until someone stops (coordinator).
  assert.equal(validateDefinition({ ...body, mode: 'continuous' }, 'tenant', 'workspace').mode, 'continuous');
  assert.throws(() => validateDefinition({ ...body, sources: [{ ...body.sources[0], dependsOn: ['missing'] }] }, 'tenant', 'workspace'));
  assert.throws(() => validateDefinition({ ...body, sources: [{ ...body.sources[0], name: '__proto__' }] }, 'tenant', 'workspace'));
  // Decimal up to 18 digits (INT64 on Parquet); above that, refuses with the phrase the screen shows.
  const decimal = (precision: number, scale: number) => ({ ...body, sources: [{ ...body.sources[0]!, outputSchema: { schemaVersion: '1', columns: [{ name: 'n', type: 'decimal', precision, scale, nullable: false }] } }] });
  assert.equal(validateDefinition(decimal(18, 1), 'tenant', 'workspace').sources[0]!.outputSchema.columns[0]!.type, 'decimal');
  assert.throws(() => validateDefinition(decimal(19, 2), 'tenant', 'workspace'), (e: unknown) => e instanceof Refusal && e.code === 'capability_unsupported' && /decimal\(19,2\).*p from 1 to 18/.test(e.extras?.message ?? ''));
  assert.throws(() => validateDefinition({ ...body, sources: [{ ...body.sources[0]!, sql: 'CREATE TABLE x AS SELECT 1 AS n' }] }, 'tenant', 'workspace'), (e: unknown) => e instanceof Refusal && /without CREATE TABLE or INSERT/.test(e.extras?.message ?? ''));
  assert.equal(validateDefinition({ ...body, sources: [{ ...body.sources[0]!, sql: '-- nota\n/* x */ SELECT 1 AS n' }] }, 'tenant', 'workspace').sources.length, 1);
  const definition = JSON.parse(sqlDefinition({ name: 'totals', sql: "SELECT 'quote \\\" and newline\n' AS n" }, 'workspace', 'output', valid.sources[0]!.outputSchema, [], 120));
  assert.equal(definition.language, 'python'); assert.equal(definition.outputs[0].operation, 'replace_snapshot');
  const configLiteral = definition.source.split('\n')[0].slice('CONFIG = '.length);
  const config = JSON.parse(JSON.parse(configLiteral));
  assert.equal(config.sql, "SELECT 'quote \\\" and newline\n' AS n");
  assert.deepEqual([config.table, config.timeoutSeconds], ['totals', 120]);
  assert.match(definition.source, /\ndef main\(parameters, secrets\):/);
});

test('Python file (JOB-19): contract, unrunning conference and code as given within the fixed runner', () => {
  const says = (reason: RegExp) => (e: unknown) => e instanceof Refusal && reason.test(e.extras?.message ?? '');
  const body = JSON.parse(readFileSync(new URL('../../../../contracts/fixtures/valid.json', import.meta.url), 'utf8')).DeclarativePipelineRequest as DeclarativePipelineRequest;
  const { sql: _sql, ...base } = body.sources[0]!;
  const code = 'import dlt\n@dp.table(comment="x")\ndef totals():\n    return [{"n": len(dp.read("workspace.default.orders"))}]\n';
  const python = { ...base, language: 'python' as const, python: code };
  assert.equal(validateDefinition({ ...body, sources: [python] }, 'tenant', 'workspace').sources[0]!.language, 'python');
  assert.equal(isValid('DeclarativeSource', { ...python, sql: 'SELECT 1 AS n' }), false, 'Python does not take SQL');
  assert.equal(isValid('DeclarativeSource', { ...base, language: 'python' }), false, 'Python needs the code');
  assert.throws(() => validateDefinition({ ...body, sources: [{ ...python, python: '  \n' }] }, 'tenant', 'workspace'), (e: unknown) => e instanceof Refusal && /totals\.py is empty/.test(e.extras?.message ?? ''));
  assert.equal(fileName(python), 'totals.py'); assert.equal(fileName(body.sources[0]!), 'totals.sql');
  assert.equal(implementationDigest(python), pythonImplementationDigest); assert.equal(implementationDigest(body.sources[0]!), sqlImplementationDigest);
  assert.notEqual(pythonImplementationDigest, sqlImplementationDigest);
  // Names read: two and three parts have seen full name (pipeline catalog), the short is for the conference of files and aliases.
  assert.deepEqual(pythonReferences('a = dp.read("orders")\nb = dlt.read(\'default.items\')\nc = dp.read(name="cat.s.t")', 'x.py', 'workspace').map(r => r.name ? `${r.name.catalog}.${r.name.schema}.${r.name.table}` : r.parts.join('.')), ['orders', 'workspace.default.items', 'cat.s.t']);
  assert.throws(() => pythonReferences('dp.read("a.b.c.d")', 'x.py', 'workspace'), says(/more than three parts/));
  assert.throws(() => pythonReferences('dp.read("a;drop")', 'x.py', 'workspace'), says(/not a valid table name/));
  checkPython({ name: 'totals', python: code });
  checkPython({ name: 'totals', python: '@dp.materialized_view(name="totals")\ndef build():\n    return []' });
  assert.throws(() => checkPython({ name: 'totals', python: 'def totals():\n    return []' }), says(/with @dp\.table/));
  assert.throws(() => checkPython({ name: 'totals', python: '@dp.table\ndef other():\n    return []' }), says(/name the @dp\.table function totals/));
  assert.throws(() => checkPython({ name: 'totals', python: '@dp.table\ndef totals():\n    return spark.read.table("x")' }), says(/uses spark/));
  const definition = JSON.parse(pythonDefinition(python, 'output', python.outputSchema, [], 120));
  assert.equal(definition.language, 'python'); assert.equal(definition.entrypoint, 'main'); assert.equal(definition.outputs[0].operation, 'replace_snapshot');
  const config = JSON.parse(JSON.parse(definition.source.split('\n')[0].slice('CONFIG = '.length)));
  assert.deepEqual([config.table, config.code, config.dataset], ['totals', code, 'output']);
  assert.match(definition.source, /\ndef main\(parameters, secrets\):/);
});

// The fixed runner runs on a real Python, with read_dataset/write_parquet test instead of the worker (the proof in the sandbox is in test/docker).
const runPython = (code: string, columns: unknown[], inputs: Array<{ alias: string; rows: unknown[]; columns: unknown[] }> = []) => {
  const schema = { schemaVersion: '1', columns };
  const source = JSON.parse(pythonDefinition({ name: 'result', python: code }, 'out', schema as never, inputs.map(i => ({ alias: i.alias, dataset: `ds-${i.alias}`, schema: { schemaVersion: '1', columns: i.columns } as never, snapshot: {} as never })), 30)).source;
  const harness = `import json, sys, datetime, decimal\nDATA = json.loads(sys.argv[1])\nWRITTEN = []\ndef iter_dataset(name):\n    return iter(DATA[name])\ndef write_parquet(name, columns, rows):\n    WRITTEN.append([name, [[str(v) if v is not None else None for v in r] for r in rows]])\n` + source + `\nprint(json.dumps({'value': main({}, {}), 'written': WRITTEN}))\n`;
  const data = Object.fromEntries(inputs.map(i => [`ds-${i.alias}`, i.rows]));
  const run = spawnSync('python3', ['-I', '-c', harness, JSON.stringify(data)], { encoding: 'utf8', timeout: 20000 });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout.trim().split('\n').at(-1)!) as { value: { rowsWritten?: number; error?: string }; written: Array<[string, unknown[][]]> };
};
test('who checks the count accepts the same lines as the programs record (DAT-349)', () => {
  for (const file of ['declarative-sql.py', 'declarative-python.py', 'visual-prep-runner.py']) {
    const source = readFileSync(new URL(`../../src/${file}`, import.meta.url), 'utf8');
    assert.equal(Number(/^MAX_ROWS = (\d+)$/m.exec(source)?.[1]), MAX_OUTPUT_ROWS, file);
  }
});
test('pipeline Python runner: @dp.table, dp.read of entries, declared types and unrated line value refusals', { skip: spawnSync('python3', ['--version']).status !== 0 }, () => {
  const n = { name: 'n', type: 'integer', nullable: false }, name = { name: 'name', type: 'string', nullable: true };
  const orders = { alias: 'orders', columns: [n, name], rows: [{ n: 1, name: 'a' }, { n: 2, name: 'segredo' }, { n: 3, name: null }] };
  const ok = runPython('from pyspark import pipelines as dp\n@dp.table\ndef result():\n    return [{"n": r["n"] * 10, "name": r["name"]} for r in dp.read("workspace.default.orders") if r["n"] > 1]', [n, name], [orders]);
  assert.deepEqual(ok.value, { rowsWritten: 2 }); assert.deepEqual(ok.written, [['out', [['20', 'segredo'], ['30', null]]]]);
  const tuples = runPython('import dlt\n@dlt.table(name="result", comment="totais")\ndef build():\n    yield (len(dlt.read("orders")), "x")', [n, name], [orders]);
  assert.deepEqual(tuples.value, { rowsWritten: 1 }); assert.deepEqual(tuples.written[0]![1], [['3', 'x']]);
  // schema= (the columns declared, as in the reference and .py files of a bundle): accepted as text; the one recording is the output schema.
  const declared = runPython('from pyspark import pipelines as dp\n@dp.table(schema="n BIGINT, name STRING", comment="x")\ndef result():\n    return [{"n": 1, "name": "a"}]', [n, name]);
  assert.deepEqual(declared.value, { rowsWritten: 1 });
  const amount = { name: 'amount', type: 'decimal', precision: 10, scale: 2, nullable: false }, day = { name: 'day', type: 'date', nullable: false }, at = { name: 'at', type: 'timestamp', timezone: 'UTC', nullable: false };
  const typed = runPython('import datetime, decimal\n@dp.table\ndef result():\n    return [{"amount": decimal.Decimal("1.50"), "day": datetime.date(2026, 1, 31), "at": datetime.datetime(2026, 1, 31, 12, tzinfo=datetime.timezone.utc)}, {"amount": 0.1 + 0.2, "day": "2026-02-01", "at": "2026-02-01T00:00:00Z"}]', [amount, day, at]);
  assert.deepEqual(typed.value, { rowsWritten: 2 }); assert.deepEqual(typed.written[0]![1], [['1.50', '2026-01-31', '2026-01-31 12:00:00+00:00'], ['0.30', '2026-02-01', '2026-02-01 00:00:00+00:00']]);
  const refused: Array<[string, unknown[], RegExp]> = [
    ['@dp.table\ndef result():\n    return [{"n": 1.5}]', [n], /Column n of table result is declared integer, but the function returns float/],
    ['@dp.table\ndef result():\n    return [{"n": None}]', [n], /declared NOT NULL, but the function returns None/],
    ['@dp.table\ndef result():\n    return [{"m": 1}]', [n], /returns rows with columns \(m\), but the declared columns are \(n\)/],
    ['@dp.table\ndef result():\n    return [(1, 2)]', [n], /returns rows with 2 values/],
    ['@dp.table\ndef result():\n    return "abc"', [n], /must return the rows of its table/],
    ['@dp.table\ndef other():\n    return []', [n], /must define exactly one table, result.*Tables defined: other/],
    ['@dp.table\ndef result():\n    return []\n@dp.table\ndef result2():\n    return []', [n], /must define exactly one table/],
    ['@dp.table(path="/tmp/x")\ndef result():\n    return []', [n], /uses option path of @dp\.table/],
    ['@dp.table(schema=["n"])\ndef result():\n    return []', [n], /the schema of @dp\.table must be text/],
    ['@dp.table\ndef result():\n    return dp.read("customers")', [n], /reads table customers, which is not one of its inputs/],
    ['@dp.table\ndef result():\n    return [{"n": int(r["name"])} for r in dp.read("orders")]', [n], /^result\.py failed at line 3 with (ValueError|TypeError)\.$/],
    ['@dp.table\ndef result(:\n    return []', [n], /result\.py has a syntax error at line 2/],
    ['import datetime\n@dp.table\ndef result():\n    return [{"at": datetime.datetime(2026, 1, 1)}]', [at], /without the UTC offset/],
    ['@dp.table\ndef result():\n    return [{"amount": 1.234}]', [amount], /more than 2 decimal places/],
  ];
  for (const [code, columns, reason] of refused) {
    const result = runPython(code, columns, [orders]);
    assert.match(String(result.value.error), reason, code); assert.deepEqual(result.written, [], code);
    assert.doesNotMatch(String(result.value.error), /segredo/, 'the reason does not take line value');
  }
});
test('continuous mode (JOB-22): the event log saves the latest 500 without repeating the sequence; the triggered keeps the limit', async () => {
  const { event, updateView } = await import('../../src/declarative-store.ts');
  const body = JSON.parse(readFileSync(new URL('../../../../contracts/fixtures/valid.json', import.meta.url), 'utf8')).DeclarativePipelineRequest as DeclarativePipelineRequest;
  const row = (mode: 'triggered' | 'continuous') => ({ update_id: 'u', pipeline_id: 'p', state: 'running' as const, revision: 1, definition: { ...body, mode }, principal: {} as never, initiator: null, compute_pool_id: null, full_refresh: false, nodes: [{ name: 'totals', datasetId: null, runId: null, state: 'pending' as const, rowsWritten: null, durationMs: null, snapshot: null }], events: [] as DeclarativeEvent[], created_at: new Date(0), finished_at: null, failure_code: null });
  const live = row('continuous'), now = new Date(0);
  for (let n = 0; n < 520; n++) event(live, now, 'running', 'totals', 'new_data');
  assert.equal(live.events.length, 500); assert.deepEqual([live.events[0]!.sequence, live.events.at(-1)!.sequence], [21, 520]);
  assert.equal(updateView(live).continuous, true);
  assert.equal(updateView({ ...live, validate_only: true }).continuous, undefined, 'Dry run is not continuous');
  const once = row('triggered');
  for (let n = 0; n < 500; n++) event(once, now, 'running');
  assert.throws(() => event(once, now, 'running'), (e: unknown) => e instanceof Refusal && e.code === 'quota_exceeded');
  assert.equal(updateView(once).continuous, undefined);
});
