// Proof of the HS2 gateway with actual customers of SQL warehouse's "Connect with" dialogue (DAT-279, CMP-02 and CMP-03).
// The code and files come from the same module on the screen (frontend/src/services/compute-connect-code.js), with the details
// of GET /v1/compute-pools/{id}/connection: Python (impyla), Go (gohive), dbt (dbt-hive, `dbt debug` and `dbt show`), Java (Apache Hive JDBC)
// and the JDBC URL of Tableau (.tds) file, with which the generic JDBC connector from Tableau asks the driver.
// Each customer runs a container without network: a bridge inside the container connects 127.0.0.1:<port> to the Unix socket where this API
// listens. The query goes through the production path: queries.save/run, the dispatcher and the actual DuckDB worker in the Docker.
// Needs prepared customers (node test/hs2-clients/prepare.mjs <pasta>; DATACUBE_TEST_HS2_CLIENTS=<pasta>) and DuckDB
// wheel in adapters/engines/duckdb/libs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer, connect } from 'node:net';
import type { AddressInfo } from 'node:net';
import { grantMembership } from '@datacube/identity';
import { publishPolicy } from '@datacube/policy';
import { unwrap } from '@datacube/catalog';
import type { LogicalSchema, TypedValue } from '@datacube/contracts-ts';
import { createRunsService, createWorkScanner, noPublication } from '@datacube/runs';
import type { RunsService } from '@datacube/runs';
import { adminContext, seedDuckdbEngine } from '@datacube/runs/testing';
import { identityOf } from '@datacube/runs/pg-world';
import { createQueryResultPublisher } from '@datacube/queries';
import { createDispatcher } from '../../../../workers/dispatcher/src/dispatcher.ts';
import { createDockerProxy } from '../../../../workers/dispatcher/src/docker-proxy.ts';
import { createDockerClient } from '../../../../workers/dispatcher/src/docker-client.ts';
import { dockerSandbox } from '../../../../workers/dispatcher/src/sandbox.ts';
import { libsDirsFromEnv, loadProfiles } from '../../../../workers/dispatcher/src/profiles.ts';
import { buildWorld, A, WS1 } from './world.ts';

// Same as test/hs2-clients/prepare.mjs.
const PYTHON_IMAGE = 'python@sha256:c00fc7b44d844b6da22861ec24af43968a5200eac4ec607b4725d585165d6b49';
const JAVA_IMAGE = 'eclipse-temurin@sha256:0eda5830ed7b669abc246a8dc520ea8a23cab06f9a8d4b6964109e2f2394e46f';
const HIVE_JDBC_JAR = 'hive-jdbc-4.0.1-standalone.jar';
const clients = process.env.DATACUBE_TEST_HS2_CLIENTS;
const root = resolve(import.meta.dirname, '../../../..');
const here = resolve(import.meta.dirname, '../hs2-clients');
// Client side port: The source of the installation is loopback (HTTP), as the screen generates the code for 127.0.0.1.
const PORT = 18080;
const schema: LogicalSchema = { schemaVersion: 'v1', columns: [{ name: 'regiao', type: 'string', nullable: false }, { name: 'valor', type: 'integer', nullable: false }] };
const rows: TypedValue[][] = [['sul', 10], ['norte', 5], ['leste', 7]].map(([regiao, valor]) => [{ type: 'string', value: String(regiao) }, { type: 'integer', value: String(valor) }]);
const ctx = { requestId: 'hs2-clients' };

type Outcome = { code: number | null; stdout: string; stderr: string };
/** Runs a command on the unnetted container: the bridge rises before and the customer only starts when she listens. */
function contained(image: string, mounts: string[], command: string, env: Record<string, string>, token: string): Promise<Outcome> {
  const script = `/bridge/forward 127.0.0.1:${PORT} /sock/api.sock /tmp/bridge.ready & while [ ! -e /tmp/bridge.ready ]; do sleep 0.1; done; ${command}`;
  const args = ['run', '--rm', '--network', 'none', '--memory', '1g', '--tmpfs', '/tmp:rw,exec,size=256m', '-e', 'DATACUBE_TOKEN', ...Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]), ...mounts.flatMap(m => ['-v', m]), '--entrypoint', 'sh', image, '-c', script];
  return new Promise((done, fail) => {
    const child = spawn('docker', args, { env: { ...process.env, DATACUBE_TOKEN: token }, stdio: ['ignore', 'pipe', 'pipe'] });
    const out: Buffer[] = [], err: Buffer[] = [];
    child.stdout.on('data', c => out.push(Buffer.from(c)));
    child.stderr.on('data', c => err.push(Buffer.from(c)));
    child.once('error', fail);
    child.once('close', code => done({ code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') }));
  });
}
function build(command: string, args: string[], cwd: string, env: Record<string, string> = {}) {
  const result = spawnSync(command, args, { cwd, env: { ...process.env, ...env }, encoding: 'utf8' });
  assert.equal(result.status, 0, `${command} ${args.join(' ')}: ${result.stderr}`);
}
const tail = (o: Outcome) => `código ${o.code}\n${o.stdout.slice(-1500)}\n${o.stderr.slice(-3000)}`;

test('HS2: impyla, gohive, dbt-hive, Hive JDBC and the URL of .tds connect with screen code', { skip: clients ? false : 'defina DATACUBE_TEST_HS2_CLIENTS (node test/hs2-clients/prepare.mjs <pasta>)', timeout: 900_000 }, async t => {
  const screen = await import(pathToFileURL(join(root, 'frontend/src/services/compute-connect-code.js')).href);
  let runs: RunsService | undefined;
  const w = await buildWorld({
    extraModules: [{ name: 'sql-proof-config', register(_app, context) { context.sqlGateway = { origin: `http://127.0.0.1:${PORT}` }; } }],
    runs: ({ versionKey, catalog }) => (runs = createRunsService({ policy: { versionKey }, publisher: createQueryResultPublisher(noPublication, { catalog, policy: { versionKey } }) })),
  });
  const work = mkdtempSync(join(tmpdir(), 'dc-hs2-clients-'));
  const cleanup: Array<() => Promise<unknown> | unknown> = [() => w.close(), () => rmSync(work, { recursive: true, force: true })];
  t.after(async () => { for (const step of cleanup.reverse()) await step(); });

  // Pool DuckDB, workspace.default catalog and table sales with a snapshot; ana uses the pool and reads the table.
  const dataset = await w.app.withTenant(A, async s => {
    const admin = adminContext(A, WS1);
    await seedDuckdbEngine(s, admin, WS1, { usersCanUse: false });
    for (const kind of ['compute_pool', 'catalog', 'schema', 'query']) await publishPolicy(s, admin, { policyId: 'hs2-ana-' + kind, workspaceId: WS1, subject: { kind: 'human', id: 'ana' }, resource: { kind }, operations: ['read', 'execute', 'create', 'write', ...(kind === 'catalog' ? ['use_catalog', 'use_schema'] : kind === 'schema' ? ['use_schema'] : [])] });
    await grantMembership(s, admin, { workspaceId: WS1, subjectId: 'svc-dispatcher', subjectKind: 'service' });
    await grantMembership(s, admin, { workspaceId: WS1, subjectId: 'svc-writer', subjectKind: 'service' });
    await publishPolicy(s, admin, { policyId: 'hs2-writer', workspaceId: WS1, subject: { kind: 'service', id: 'svc-writer' }, resource: { kind: 'dataset' }, operations: ['read', 'write'], allowedColumns: ['regiao', 'valor'] });
    await publishPolicy(s, admin, { policyId: 'hs2-admin-datasets', workspaceId: WS1, subject: { kind: 'human', id: 'admin' }, resource: { kind: 'dataset' }, operations: ['create', 'read', 'write'], allowedColumns: ['regiao', 'valor'] });
    await w.catalog.ensureDefaultNamespaces(s, WS1, { principal: identityOf(A, 'admin', { workspaceId: WS1 }).principal, requestId: ctx.requestId });
    const asset = unwrap(await w.catalog.createAsset(s, identityOf(A, 'admin', { workspaceId: WS1 }), { parent: null, kind: 'dataset', name: 'Vendas HS2', classification: 'internal' }, 'hs2-dataset', ctx));
    unwrap(await w.catalog.commitSnapshot(s, identityOf(A, 'svc-writer', { kind: 'service', workspaceId: WS1 }), { commit: { dataset: asset.ref, expectedSnapshotId: null, newSnapshotId: 'hs2-snap-1', metadataDigest: `sha256:${'1'.repeat(64)}`, runId: 'seed', attemptId: 'a1', fencingToken: 1, idempotencyKey: 'hs2-seed', validatedOutputDigest: `sha256:${'2'.repeat(64)}` }, schema, format: 'iceberg', physicalBinding: { ...asset.ref, kind: 'iceberg-binding' } }, ctx));
    await w.catalog.registerTable(s, WS1, { catalog: 'workspace', schema: 'default', table: 'vendas', datasetId: asset.ref.id, createdBy: 'admin', now: w.clock.current });
    await publishPolicy(s, admin, { policyId: 'hs2-ana-vendas', workspaceId: WS1, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'dataset', id: asset.ref.id }, operations: ['read'], allowedColumns: ['regiao', 'valor'] });
    return asset.ref;
  });

  // The production dispatcher with the real DuckDB (Docker) worker, reading the table lines.
  const profiles = loadProfiles(root, { libsDirs: libsDirsFromEnv(process.env) });
  assert.ok(profiles.some(p => p.dialect === 'duckdb'), 'truck driver unavailable (wheel adapters/engines/duckdb/libs?)');
  const proxy = createDockerProxy({ upstream: { socketPath: process.env.DATACUBE_DOCKER_SOCKET ?? '/var/run/docker.sock' }, profiles });
  const endpoint = await proxy.listen({ host: '127.0.0.1', port: 0 });
  const scanner = createWorkScanner({ connectionString: w.testDb.systemUrl });
  const events: unknown[] = [];
  const dispatcher = createDispatcher({
    db: w.app, runs: runs!, scanner, secrets: null, profiles, sandbox: dockerSandbox(createDockerClient(endpoint)), actor: { subjectId: 'svc-dispatcher', workerId: 'dc-hs2-clients' }, maxParallel: 1, log: event => events.push(event),
    inputs: { async read(_scope, spec) { return spec.inputs.length ? { [dataset.id]: { schema, rows } } : {}; } },
  });
  let pumping = true;
  const pump = (async () => { while (pumping) { await dispatcher.tick(); await dispatcher.idle(); await new Promise(r => setTimeout(r, 150)); } })();
  cleanup.push(async () => { pumping = false; await pump; await dispatcher.idle(); await scanner.close(); await proxy.close(); });

  // The API listens to a Unix socket; the bridge of each container talks to it.
  const sockets = join(work, 'sock'), bridge = join(work, 'bridge');
  mkdirSync(sockets); mkdirSync(bridge);
  // The API listens in TCP loopback (the customer's address enters the anonymous quota, as in the installation); a host transfer connects the Unix socket to it.
  await w.fastify.listen({ host: '127.0.0.1', port: 0 });
  const apiPort = (w.fastify.server.address() as AddressInfo).port;
  const relay = createServer(client => { const upstream = connect(apiPort, '127.0.0.1'); client.pipe(upstream).pipe(client); const end = () => { client.destroy(); upstream.destroy(); }; client.on('error', end); upstream.on('error', end); });
  await new Promise<void>(ready => relay.listen(join(sockets, 'api.sock'), ready));
  cleanup.push(() => new Promise(done => relay.close(done)));
  build('go', ['build', '-o', join(bridge, 'forward'), 'forward.go'], join(here, 'forward'), { CGO_ENABLED: '0', GO111MODULE: 'off', GOFLAGS: '' });

  const human = await w.token();
  const json = (method: 'GET' | 'POST', url: string, payload?: unknown) => w.fastify.inject({ method, url, headers: { authorization: 'Bearer ' + human, 'idempotency-key': randomUUID() }, ...(payload ? { payload: payload as object } : {}) });
  const pat = await json('POST', '/v1/access-tokens', { name: 'HS2 clients', expiresAt: new Date(Date.now() + 3_600_000).toISOString(), scopes: [{ family: 'fundacao', access: 'write' }, { family: 'transformacao', access: 'write' }, { family: 'dados', access: 'read' }] });
  assert.equal(pat.statusCode, 201, pat.body);
  const token: string = pat.json().secret;
  const details = await json('GET', '/v1/compute-pools/pool-duckdb/connection');
  assert.equal(details.statusCode, 200, details.body);
  const d = details.json();
  // The way the screen saves the details (services/compute-pools-api.js).
  const conn = { hostname: d.serverHostname, port: String(d.port), httpPath: d.httpPath, jdbcUrl: d.jdbcUrl };
  const sock = `${sockets}:/sock`, bridged = `${bridge}:/bridge:ro`;

  await t.test('Python: Impals with screen code', async () => {
    const dir = join(work, 'python'); mkdirSync(dir);
    writeFileSync(join(dir, 'main.py'), screen.connectToolCode('Python', conn));
    const out = await contained(PYTHON_IMAGE, [sock, bridged, `${dir}:/work:ro`, `${join(clients!, 'python', 'impyla')}:/deps:ro`], 'python -B /work/main.py', { PYTHONPATH: '/deps' }, token);
    assert.equal(out.code, 0, tail(out));
    assert.match(out.stdout, /\[\(1,\)\]/, tail(out));
    // The same connection reading the table: multiple lines, HiveServer2 types and operation log (GetLog drops in FetchResults log).
    writeFileSync(join(dir, 'table.py'), screen.connectToolCode('Python', conn).replace('SELECT 1 AS id', 'SELECT regiao, valor FROM vendas ORDER BY regiao').replace('print(cursor.fetchall())', 'print(cursor.fetchall())\nprint([c[:2] for c in cursor.description])'));
    const table = await contained(PYTHON_IMAGE, [sock, bridged, `${dir}:/work:ro`, `${join(clients!, 'python', 'impyla')}:/deps:ro`], 'python -B /work/table.py', { PYTHONPATH: '/deps' }, token);
    assert.equal(table.code, 0, tail(table));
    assert.match(table.stdout, /\[\('leste', 7\), \('norte', 5\), \('sul', 10\)\]/, tail(table));
    assert.match(table.stdout, /\('regiao', 'STRING'\), \('valor', 'BIGINT'\)/, tail(table));
  });

  await t.test('Go: gohive with screen code', async () => {
    const dir = join(work, 'go'); mkdirSync(dir);
    copyFileSync(join(here, 'go', 'go.mod'), join(dir, 'go.mod')); copyFileSync(join(here, 'go', 'go.sum'), join(dir, 'go.sum'));
    writeFileSync(join(dir, 'main.go'), screen.connectToolCode('Go', conn));
    build('go', ['build', '-o', join(dir, 'client'), '.'], dir, { CGO_ENABLED: '0', GOMODCACHE: join(clients!, 'go', 'mod'), GOFLAGS: '-mod=mod', GOPROXY: 'off', GOTOOLCHAIN: 'local' });
    const out = await contained(PYTHON_IMAGE, [sock, bridged, `${dir}:/work:ro`], '/work/client', {}, token);
    assert.equal(out.code, 0, tail(out));
    assert.equal(out.stdout.trim(), '1', tail(out));
  });

  await t.test('dbt: dbt-hive with the screen profiles.yml (dbt debug and dbt show)', async () => {
    const dir = join(work, 'dbt'); mkdirSync(dir);
    writeFileSync(join(dir, 'profiles.yml'), screen.connectToolCode('dbt', conn));
    writeFileSync(join(dir, 'dbt_project.yml'), 'name: datacube_hs2_proof\nversion: "1.0.0"\nconfig-version: 2\nprofile: datacube\n');
    const dbtEnv = { PYTHONPATH: '/dbt/lib/python3.12/site-packages', HOME: '/tmp', DO_NOT_TRACK: '1', DBT_SEND_ANONYMOUS_USAGE_STATS: 'false', DBT_USE_COLORS: 'false' };
    const out = await contained(PYTHON_IMAGE, [sock, bridged, `${dir}:/work`, `${join(clients!, 'python', 'dbt')}:/dbt:ro`], 'cd /work && python -B -c "import sys; from dbt.cli.main import cli; sys.argv[0] = \'dbt\'; cli()" debug --connection --profiles-dir /work --project-dir /work', dbtEnv, token);
    assert.equal(out.code, 0, tail(out));
    assert.match(out.stdout, /Connection test: \[OK connection ok\]/, tail(out));
    assert.match(out.stdout, /All checks passed!/, tail(out));
    // The dbt also reads the table by the warehouse (dbt show compiles and runs the SELECT by connecting the profile).
    const show = await contained(PYTHON_IMAGE, [sock, bridged, `${dir}:/work`, `${join(clients!, 'python', 'dbt')}:/dbt:ro`], 'cd /work && python -B -c "import sys; from dbt.cli.main import cli; sys.argv[0] = \'dbt\'; cli()" show --inline "select regiao, valor from vendas order by regiao" --limit 5 --profiles-dir /work --project-dir /work', dbtEnv, token);
    assert.equal(show.code, 0, tail(show));
    for (const line of [/\| leste\s+\|\s+7 \|/, /\| norte\s+\|\s+5 \|/, /\| sul\s+\|\s+10 \|/]) assert.match(show.stdout, line, tail(show));
  });

  await t.test('Java and Tableau: Apache Hive JDBC with screen code and URL of .tds', async () => {
    const dir = join(work, 'java'); mkdirSync(dir);
    writeFileSync(join(dir, 'Main.java'), screen.connectToolCode('Java', conn));
    // What Tableau's "Other Databases (JDBC)" connector asks when the driver enters and mounts the source: metadata, types and a SELECT.
    const tds: string = screen.connectionFile('Tableau', conn, 'Proof').content;
    const url = /jdbcurl='([^']+)'/.exec(tds)?.[1]?.replace(/&amp;/g, '&');
    assert.equal(url, conn.jdbcUrl, '.tds points to the JDBC URL of the warehouse');
    writeFileSync(join(dir, 'TableauProbe.java'), [
      'import java.sql.*;', 'public class TableauProbe {', '  public static void main(String[] args) throws Exception {',
      '    try (Connection c = DriverManager.getConnection(args[0], "token", System.getenv("DATACUBE_TOKEN"))) {',
      '      DatabaseMetaData m = c.getMetaData();', '      System.out.println("product=" + m.getDatabaseProductName() + " quote=" + m.getIdentifierQuoteString());',
      '      try (ResultSet r = m.getTypeInfo()) { int n = 0; while (r.next()) n++; System.out.println("types=" + n); }',
      '      try (ResultSet r = m.getSchemas()) { while (r.next()) System.out.println("schema=" + r.getString("TABLE_SCHEM")); }',
      '      try (ResultSet r = m.getTables(null, "default", "%", null)) { while (r.next()) System.out.println("table=" + r.getString("TABLE_NAME")); }',
      '      try (ResultSet r = m.getColumns(null, "default", "vendas", "%")) { while (r.next()) System.out.println("column=" + r.getString("COLUMN_NAME") + ":" + r.getString("TYPE_NAME")); }',
      '      try (Statement s = c.createStatement(); ResultSet r = s.executeQuery("SELECT \\"regiao\\", SUM(\\"valor\\") AS \\"total\\" FROM \\"default\\".\\"vendas\\" GROUP BY \\"regiao\\" ORDER BY \\"regiao\\"")) {',
      '        while (r.next()) System.out.println("row=" + r.getString(1) + "," + r.getLong(2));', '      }', '    }', '  }', '}'].join('\n'));
    build('javac', ['--release', '17', '-d', dir, join(dir, 'Main.java'), join(dir, 'TableauProbe.java')], dir);
    const jar = `${join(clients!, 'java', HIVE_JDBC_JAR)}:/jars/${HIVE_JDBC_JAR}:ro`, classpath = `/jars/${HIVE_JDBC_JAR}:/work`;
    const main = await contained(JAVA_IMAGE, [sock, bridged, `${dir}:/work:ro`, jar], `java -cp ${classpath} Main`, {}, token);
    assert.equal(main.code, 0, tail(main));
    assert.match(main.stdout, /^default$/m, tail(main));
    const probe = await contained(JAVA_IMAGE, [sock, bridged, `${dir}:/work:ro`, jar], `java -cp ${classpath} TableauProbe '${url}'`, {}, token);
    assert.equal(probe.code, 0, tail(probe));
    for (const line of ['product=Datacube quote=`', 'schema=default', 'table=vendas', 'column=regiao:STRING', 'column=valor:BIGINT', 'row=leste,7', 'row=norte,5', 'row=sul,10']) assert.ok(probe.stdout.includes(line), `${line}\n${tail(probe)}`);
    assert.match(probe.stdout, /^types=[1-9]\d*$/m, tail(probe));
    // Catalog › Open in › Tableau Desktop (DAT-264): The .tds of the table opens the session in her catalog.schema (use:database) and
    // reads the file relationship as Tableau quotes it in SQL-92 ([schema].[table] turns "schema"."table").
    const table: string = screen.connectionFile('Tableau', conn, 'Proof', screen.tableOf({ fullName: 'workspace.default.vendas' })).content;
    const tableUrl = /jdbcurl='([^']+)'/.exec(table)?.[1]?.replace(/&amp;/g, '&'), relation = /<relation [^>]*table='\[([^\]]+)\]\.\[([^\]]+)\]'/.exec(table);
    assert.equal(tableUrl, conn.jdbcUrl.replace('/default;', '/workspace.default;'), '.tds of the table opens the session in catalog.schema');
    assert.deepEqual(relation?.slice(1), ['default', 'vendas']);
    writeFileSync(join(dir, 'TableauTable.java'), [
      'import java.sql.*;', 'public class TableauTable {', '  public static void main(String[] args) throws Exception {',
      '    try (Connection c = DriverManager.getConnection(args[0], "token", System.getenv("DATACUBE_TOKEN"));',
      '         Statement s = c.createStatement(); ResultSet r = s.executeQuery("SELECT \\"regiao\\", \\"valor\\" FROM \\"" + args[1] + "\\".\\"" + args[2] + "\\" ORDER BY \\"regiao\\"")) {',
      '      while (r.next()) System.out.println("row=" + r.getString(1) + "," + r.getLong(2));', '    }', '  }', '}'].join('\n'));
    build('javac', ['--release', '17', '-d', dir, join(dir, 'TableauTable.java')], dir);
    const opened = await contained(JAVA_IMAGE, [sock, bridged, `${dir}:/work:ro`, jar], `java -cp ${classpath} TableauTable '${tableUrl}' ${relation![1]} ${relation![2]}`, {}, token);
    assert.equal(opened.code, 0, tail(opened));
    for (const line of ['row=leste,7', 'row=norte,5', 'row=sul,10']) assert.ok(opened.stdout.includes(line), `${line}\n${tail(opened)}`);
  });

  assert.ok(existsSync(join(sockets, 'api.sock')));
  assert.deepEqual(w.unexpected, []);
});
