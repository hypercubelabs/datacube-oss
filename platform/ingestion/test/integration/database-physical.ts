// Physical proof: PostgreSQL18 and real driver in the Docker worker via Unix gateway.
// Gate uses fixture authorization; policy/RLS/cofre/commit are separately proven in test/pg/database.test.ts.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import pg from 'pg';
import { createDockerProxy } from '../../../../workers/dispatcher/src/docker-proxy.ts';
import { createDockerClient } from '../../../../workers/dispatcher/src/docker-client.ts';
import { dockerSandbox } from '../../../../workers/dispatcher/src/sandbox.ts';
import { profileFromAdapter } from '../../../../workers/dispatcher/src/profiles.ts';
import { databaseFunctionSource } from '../../src/generated/database-source.ts';
import { signDatabaseCapability } from '../../src/database-egress.ts';
const root = fileURLToPath(new URL('../../../../', import.meta.url)), local = join(root, '.local/dat-78');
const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const adminPassword = readFileSync(join(local, 'pg-password.txt'), 'utf8');
const admin = new pg.Client({ connectionString: `postgres://postgres:${encodeURIComponent(adminPassword)}@127.0.0.1:55481/postgres` });
await admin.connect();
const key = randomBytes(32), password = randomBytes(24).toString('hex'), database = 'dat78_source', volume = 'dc-dat78-socket', gateName = 'dc-dat78-gate';
const address = JSON.parse(docker('inspect', 'dc-dat78-pg'))[0].NetworkSettings.Networks.bridge.IPAddress;
const image = docker('image', 'inspect', 'datacube-api:local', '--format', '{{.Id}}');
let source: pg.Client | undefined, proxy: ReturnType<typeof createDockerProxy> | undefined;
try {
    await admin.query(`CREATE ROLE dat78_reader LOGIN PASSWORD '${password}'`);
    await admin.query(`CREATE DATABASE ${database}`);
    source = new pg.Client({ connectionString: `postgres://postgres:${encodeURIComponent(adminPassword)}@127.0.0.1:55481/${database}` });
    await source.connect();
    await source.query('CREATE TABLE sales(id bigint NOT NULL,value text);INSERT INTO sales VALUES(1,\'a\'),(2,\'b\'),(2,\'tie\');CREATE TABLE "odd\"\"table"(id bigint NOT NULL,value text);INSERT INTO "odd\"\"table" VALUES(7,\'quoted\');GRANT CONNECT ON DATABASE dat78_source TO dat78_reader;GRANT USAGE ON SCHEMA public TO dat78_reader;GRANT SELECT ON ALL TABLES IN SCHEMA public TO dat78_reader;');
    docker('volume', 'create', volume);
    docker('run', '--rm', '--network', 'none', '--memory', '32m', '--memory-swap', '32m', '--cpus', '0.25', '-v', `${volume}:/socket`, 'python@sha256:c00fc7b44d844b6da22861ec24af43968a5200eac4ec607b4725d585165d6b49', 'python', '-c', 'import os;os.chmod("/socket",0o777)');
    const mount = JSON.parse(docker('volume', 'inspect', volume))[0].Mountpoint;
    mkdirSync(local, { recursive: true });
    writeFileSync(join(local, 'gate.json'), JSON.stringify({ key: key.toString('base64'), destinations: [{ host: address, port: 5432, addresses: [address], tls: false }] }));
    docker('run', '-d', '--name', gateName, '--memory', '128m', '--memory-swap', '128m', '--cpus', '0.5', '--pids-limit', '32', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true', '--user', '10001:10001', '-v', `${root}:/repo:ro`, '-v', `${local}:/proof:ro`, '-v', `${volume}:/socket`, '--entrypoint', 'node', image, '--max-old-space-size=64', '/repo/connectors/database/tests/gate-fixture.ts');
    for (let n = 0; n < 30; n++) {
        try {
            docker('exec', gateName, 'node', '-e', "require('fs').accessSync('/socket/ready')");
            break;
        }
        catch {
            if (n === 29)
                throw new Error('gate did not start');
            await new Promise(r => setTimeout(r, 100));
        }
    }
    const adapter = JSON.parse(readFileSync(join(root, 'adapters/engines/database-python/adapter.json'), 'utf8')), profile = profileFromAdapter(adapter, root);
    profile.databaseSocket = `${mount}/database-egress.sock`;
    proxy = createDockerProxy({ upstream: { socketPath: process.platform === 'win32' ? '//./pipe/dockerDesktopLinuxEngine' : '/var/run/docker.sock' }, profiles: [profile] });
    const endpoint = await proxy.listen({ host: '127.0.0.1', port: 0 });
    const sandbox = dockerSandbox(createDockerClient(endpoint));
    const config = { operation: 'test', driver: 'postgresql', host: address, port: 5432, database, username: 'dat78_reader', passwordId: 'source', tls: false };
    const execute = async (extra: Record<string, unknown>, foreign = false) => { const attempt = randomUUID(), token = signDatabaseCapability(key, { v: 1, tenantId: foreign ? 'foreign' : 'proof-tenant', workspaceId: 'proof-workspace', connectionId: 'proof-connection', runId: 'proof-run', attemptId: attempt, fencingToken: 1, host: address, port: 5432, expiresAt: Date.now() + 60000, nonce: randomUUID() }); return sandbox({ profile, attempt, worker: 'dat78-physical', memoryBytes: 268435456, timeoutMs: 60000, cpuSeconds: 30, outputBytes: 1048576, job: { source: databaseFunctionSource, entrypoint: 'main', parameters: { config: { type: 'string', value: JSON.stringify({ ...config, ...extra }) } }, secrets: { source: password, __database_egress: token } } }); };
    const discovery = await execute({});
    assert.equal(discovery.outcome, 'ok');
    const tables = (discovery.value as any).tables;
    assert.equal(tables.length, 2);
    const columns = tables.find((t: any) => t.name === 'sales').columns;
    const full = await execute({ operation: 'ingestion', sourceSchema: 'public', sourceTable: 'sales', dataset: 'output', columns, mode: 'full', watermarkColumn: 'id', watermark: null });
    assert.equal(full.outcome, 'ok');
    assert.deepEqual(full.value, { rows: 3, watermark: { type: 'integer', value: '2' } });
    assert.equal(full.files?.[0]?.bytes.subarray(0, 4).toString(), 'PAR1');
    await source.query("INSERT INTO sales VALUES(3,'c'),(3,'same watermark'),(4,'d')");
    const incremental = await execute({ operation: 'ingestion', sourceSchema: 'public', sourceTable: 'sales', dataset: 'output', columns, mode: 'incremental', watermarkColumn: 'id', watermark: { type: 'integer', value: '2' } });
    assert.equal(incremental.outcome, 'ok');
    assert.deepEqual(incremental.value, { rows: 3, watermark: { type: 'integer', value: '4' } });
    const quoted = await execute({ operation: 'ingestion', sourceSchema: 'public', sourceTable: 'odd"table', dataset: 'output', columns, mode: 'full', watermarkColumn: 'id', watermark: null });
    assert.equal(quoted.outcome, 'ok');
    assert.equal((quoted.value as any).rows, 1);
    const noNew = await execute({ operation: 'ingestion', sourceSchema: 'public', sourceTable: 'sales', dataset: 'output', columns, mode: 'incremental', watermarkColumn: 'id', watermark: { type: 'integer', value: '4' } });
    assert.equal(noNew.outcome, 'ok');
    assert.deepEqual(noNew.value, { rows: 0, watermark: { type: 'integer', value: '4' } });
    const denied = await execute({}, true);
    assert.equal(denied.outcome, 'user_error');
    console.log(JSON.stringify({ proof: 'PostgreSQL18 + pg8000 + Unix CONNECT + dockerSandbox real', discovery: tables.length, fullRows: 3, incrementalRows: 3, watermark: '4', equalWatermarks: 'included', quotedIdentifier: 'passed', emptyIncremental: 'passed', foreignTenant: 'denied', networkMode: 'none', parquet: 'PAR1', proxyDenied: proxy.stats.denied }));
}
finally {
    await proxy?.close();
    try {
        docker('rm', '-f', gateName);
    }
    catch { }
    try {
        docker('volume', 'rm', volume);
    }
    catch { }
    await source?.end();
    await admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
    await admin.query('DROP ROLE IF EXISTS dat78_reader');
    await admin.end();
}
