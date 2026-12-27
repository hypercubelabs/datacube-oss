// Focal physical proof: proxy + sandbox + production worker, 128 MiB, without banco/storage.
import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateRawSync } from 'node:zlib';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { loadProfiles } from '../../../../workers/dispatcher/src/profiles.ts';
import { createDockerClient } from '../../../../workers/dispatcher/src/docker-client.ts';
import { createDockerProxy } from '../../../../workers/dispatcher/src/docker-proxy.ts';
import { dockerSandbox } from '../../../../workers/dispatcher/src/sandbox.ts';
import type { LogicalSchema, TypedValue } from '@datacube/contracts-ts';
import { sqlDefinition, pythonDefinition } from '../../src/declarative-definition.ts';
const schema: LogicalSchema = { schemaVersion: 'v1', columns: [{ name: 'n', type: 'integer', nullable: false }] };
// Cut off the test sheet (acervo.csv, fictitious data): type and weight decimal(18,1).
const acervo: LogicalSchema = { schemaVersion: 'v1', columns: [{ name: 'numero_registro', type: 'string', nullable: false }, { name: 'tipo', type: 'string', nullable: true }, { name: 'peso_kg', type: 'decimal', precision: 18, scale: 1, nullable: true }] };
const objetos: LogicalSchema = { schemaVersion: 'v1', columns: [{ name: 'numero_registro', type: 'string', nullable: false }, { name: 'peso_kg', type: 'decimal', precision: 18, scale: 1, nullable: true }] };
const linha = (registro: string, tipo: string, peso: string | null): TypedValue[] => [{ type: 'string', value: registro }, { type: 'string', value: tipo }, peso === null ? { type: 'null', value: null } : { type: 'decimal', value: peso }];
const acervoRows = [linha('FES-OBJ-0001', 'Objeto museológico', '0.5'), linha('FES-OBJ-0002', 'Objeto museológico', '1.8'), linha('FES-FOT-0001', 'Fotografia', null), linha('FES-OBJ-0003', 'Objeto museológico', '0.2')];
/** The pages of the file without GZIP: each is a member that starts with 1f 8b 08 and has a header of 10 bytes; the following is ignored. */
const plainPages = (bytes: Buffer): Buffer => {
  const pages: Buffer[] = [];
  for (let at = bytes.indexOf('1f8b08', 0, 'hex'); at >= 0; at = bytes.indexOf('1f8b08', at + 3, 'hex')) pages.push(inflateRawSync(bytes.subarray(at + 10)));
  return Buffer.concat(pages);
};

test('SQLite physical in sandbox: SELECT produces exact Parquet (integer64 and decimal); refusals return as motive, without file', { skip: process.env.DATACUBE_PIPELINE_SQL_DOCKER !== '1', timeout: 180000 }, async () => {
  const profile = loadProfiles(fileURLToPath(new URL('../../../../', import.meta.url)), { libs: 'trust' }).find(p => p.engineId === 'python-sandbox')!;
  const proxy = createDockerProxy({ profiles: [profile], upstream: { socketPath: process.platform === 'win32' ? '//./pipe/dockerDesktopLinuxEngine' : '/var/run/docker.sock' } });
  const endpoint = await proxy.listen({ host: '127.0.0.1', port: 0 });
  const client = createDockerClient(endpoint);
  const label = `dat77-${randomBytes(4).toString('hex')}`;
  let n = 0;
  const snapshot = { resource: { tenantId: 'fixture', workspaceId: 'fixture', kind: 'dataset', id: 'input', version: 'v1' }, snapshotId: 'one', digest: `sha256:${'1'.repeat(64)}` };
  const run = async (sql: string, output = schema, input = { alias: 'source', schema, rows: [[{ type: 'integer', value: '9007199254740993' }]] as TypedValue[][] }) => {
    const content = JSON.parse(sqlDefinition({ name: 'result', sql }, 'workspace', 'result', output, [{ alias: input.alias, dataset: 'input', schema: input.schema, snapshot }], 10));
    return dockerSandbox(client)({ profile, attempt: `${label}-${++n}`, worker: label, memoryBytes: 128 * 1024 ** 2, timeoutMs: 15000, cpuSeconds: 5, outputBytes: 65536, job: { source: content.source, entrypoint: 'main', parameters: {}, secrets: {}, inputs: { input: { schema: input.schema, rows: input.rows } } } });
  };
  const acervoInput = { alias: 'fes_acervo', schema: acervo, rows: acervoRows };
  try {
    const good = await run('SELECT n FROM source');
    assert.equal(good.outcome, 'ok'); assert.deepEqual(good.value, { rowsWritten: 1 });
    const file = good.files![0]!; assert.equal(file.name, 'result.parquet'); assert.equal(file.bytes.subarray(0, 4).toString(), 'PAR1'); assert.equal(file.bytes.subarray(-4).toString(), 'PAR1');
    // Production writer uses INT64 PLAIN on GZIP pages: check out the eight exact bytes, plus the Parquet envelope.
    const exact = Buffer.alloc(8); exact.writeBigInt64LE(9007199254740993n); assert.ok(plainPages(file.bytes).includes(exact));
    const refusals: Array<[string, RegExp]> = [
      ["ATTACH '/tmp/escape.db' AS x", /single SELECT|may only read its input tables/], ["SELECT load_extension('/tmp/evil') AS n", /uses function load_extension/],
      ["SELECT date('now') AS n", /uses function date/], ['SELECT current_timestamp AS n', /uses function current_timestamp/],
      ['SELECT 1 AS n; SELECT 2 AS n', /single SELECT statement/], ['SELECT 1.1 AS n', /declared integer, but the query returns a REAL/], ['SELECT n AS m FROM source', /returns columns \(m\), but the declared columns are \(n\)/],
    ];
    for (const [sql, reason] of refusals) {
      const refused = await run(sql);
      assert.equal(refused.outcome, 'ok', sql); assert.match(String((refused.value as { error?: string }).error), reason, sql); assert.equal(refused.files?.length ?? 0, 0, sql);
    }
    // The spreadsheet of the collection divided by type, read by the name of three parts: the weight leaves exact decimal(18,1) (0.5 -> 5, 1.8 -> 18 in INT64).
    const split = await run("SELECT numero_registro, peso_kg FROM workspace.default.fes_acervo WHERE tipo = 'Objeto museológico'", objetos, acervoInput);
    assert.equal(split.outcome, 'ok'); assert.deepEqual(split.value, { rowsWritten: 3 });
    for (const scaled of [5n, 18n, 2n]) { const bytes = Buffer.alloc(8); bytes.writeBigInt64LE(scaled); assert.ok(plainPages(split.files![0]!.bytes).includes(bytes), String(scaled)); }
    // Real sum (0.5 + 1.8 + 0.2) returns to exact 2.5 with 15 digits; division with more houses than the scale asks for ROUND.
    const total = await run("SELECT tipo AS numero_registro, SUM(peso_kg) AS peso_kg FROM fes_acervo WHERE tipo = 'Objeto museológico' GROUP BY tipo", objetos, acervoInput);
    assert.deepEqual(total.value, { rowsWritten: 1 }); const sum = Buffer.alloc(8); sum.writeBigInt64LE(25n); assert.ok(plainPages(total.files![0]!.bytes).includes(sum));
    const third = await run('SELECT numero_registro, peso_kg / 3 AS peso_kg FROM fes_acervo WHERE peso_kg IS NOT NULL', objetos, acervoInput);
    assert.match(String((third.value as { error?: string }).error), /more than 1 decimal places\. Use ROUND\(\.\.\., 1\)/); assert.equal(third.files?.length ?? 0, 0);
    const rounded = await run('SELECT numero_registro, ROUND(peso_kg / 3, 1) AS peso_kg FROM fes_acervo', objetos, acervoInput);
    assert.deepEqual(rounded.value, { rowsWritten: 4 });
    assert.deepEqual(await client.listManaged(label), []);
  } finally { for (const id of await client.listManaged(label)) await client.remove(id); await proxy.close(); }
});

// DAT-248 (JOB-19): Python file of the pipeline in the same sandbox (closed network, read-only root, 128 MiB): the fixed runner runs the
// file code, reads only the declared entries and saves the Parquet of the declared type; source error returns as motive, no file and no line value.
test('Physical Python in Sandbox: @dp.table records exact Parquet; network, disk and undeclared input fail with motive', { skip: process.env.DATACUBE_PIPELINE_SQL_DOCKER !== '1', timeout: 180000 }, async () => {
  const profile = loadProfiles(fileURLToPath(new URL('../../../../', import.meta.url)), { libs: 'trust' }).find(p => p.engineId === 'python-sandbox')!;
  const proxy = createDockerProxy({ profiles: [profile], upstream: { socketPath: process.platform === 'win32' ? '//./pipe/dockerDesktopLinuxEngine' : '/var/run/docker.sock' } });
  const endpoint = await proxy.listen({ host: '127.0.0.1', port: 0 });
  const client = createDockerClient(endpoint);
  const label = `dat248-${randomBytes(4).toString('hex')}`;
  let n = 0;
  const snapshot = { resource: { tenantId: 'fixture', workspaceId: 'fixture', kind: 'dataset', id: 'input', version: 'v1' }, snapshotId: 'one', digest: `sha256:${'1'.repeat(64)}` };
  const input = { alias: 'orders', schema, rows: [[{ type: 'integer', value: '9007199254740993' }], [{ type: 'integer', value: '5' }]] as TypedValue[][] };
  const run = async (python: string, output = schema) => {
    const content = JSON.parse(pythonDefinition({ name: 'result', python }, 'result', output, [{ alias: 'orders', dataset: 'input', schema, snapshot }], 10));
    return dockerSandbox(client)({ profile, attempt: `${label}-${++n}`, worker: label, memoryBytes: 128 * 1024 ** 2, timeoutMs: 15000, cpuSeconds: 5, outputBytes: 65536, job: { source: content.source, entrypoint: 'main', parameters: {}, secrets: {}, inputs: { input: { schema: input.schema, rows: input.rows } } } });
  };
  try {
    const good = await run('from pyspark import pipelines as dp\n@dp.table\ndef result():\n    return [{"n": max(r["n"] for r in dp.read("workspace.default.orders"))}]');
    assert.equal(good.outcome, 'ok'); assert.deepEqual(good.value, { rowsWritten: 1 });
    const file = good.files![0]!; assert.equal(file.name, 'result.parquet'); assert.equal(file.bytes.subarray(0, 4).toString(), 'PAR1');
    const exact = Buffer.alloc(8); exact.writeBigInt64LE(9007199254740993n); assert.ok(plainPages(file.bytes).includes(exact));
    const refusals: Array<[string, RegExp]> = [
      ['import urllib.request\n@dp.table\ndef result():\n    urllib.request.urlopen("http://1.1.1.1", timeout=2)\n    return []', /^result\.py failed at line 4 with \w+\.$/],
      ['@dp.table\ndef result():\n    open("/etc/escape", "w").write("x")\n    return []', /^result\.py failed at line 3 with \w+\.$/],
      ['@dp.table\ndef result():\n    return dp.read("workspace.default.secret")', /reads table workspace\.default\.secret, which is not one of its inputs/],
      ['@dp.table\ndef result():\n    return [{"n": "texto"}]', /declared integer, but the function returns str/],
    ];
    for (const [python, reason] of refusals) {
      const refused = await run(python);
      assert.equal(refused.outcome, 'ok', python); assert.match(String((refused.value as { error?: string }).error), reason, python); assert.equal(refused.files?.length ?? 0, 0, python);
    }
    assert.deepEqual(await client.listManaged(label), []);
  } finally { for (const id of await client.listManaged(label)) await client.remove(id); await proxy.close(); }
});
