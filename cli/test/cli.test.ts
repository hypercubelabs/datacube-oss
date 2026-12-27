import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { run, registry } from '../src/main.ts';
import { parity } from '../src/parity.ts';
import { CLI_VERSION } from '../src/version.ts';
import { startFakeServer, json, problem, TOKEN } from '../../sdk/test/fake-server.ts';

const SECRET = 'SEGREDOSUPERSECRETO1234567890abcd';
const session = { principal: { tenantId: 't1', workspaceId: 'ws1', subjectId: 'ana', subjectKind: 'human', groups: ['g'], purpose: 'p', sessionExpiresAt: '2030-01-01T00:00:00.000Z' }, policyVersion: 'v1', authentication: 'api-token', issuer: 'https://x' };

async function cli(args: string[], env: Record<string, string | undefined>, stdin = '') {
  let stdout = '';
  let stderr = '';
  const code = await run(args, { stdout: t => { stdout += t; }, stderr: t => { stderr += t; }, env, stdin: Readable.from([stdin]) });
  return { code, stdout, stderr, all: stdout + stderr };
}
const tmpFile = () => join(mkdtempSync(join(tmpdir(), 'dc-cli-')), 'cfg');

test('parity: Every ok command on the map (E1, E2 and E3) is registered and every registered command is on the map', () => {
  const registered = new Set(registry.map(c => c.path.join(' ')));
  for (const row of parity.filter(r => r.state === 'ok')) {
    assert.ok(row.commands.length > 0, `commandless line: ${row.databricks}`);
    for (const c of row.commands) assert.ok(registered.has(c), `unregistered map command ok: ${c}`);
  }
  for (const row of parity.filter(r => r.state !== 'ok')) assert.deepEqual(row.commands, [], `${row.databricks} should not list commands`);
  const mapped = new Set(parity.flatMap(r => r.commands));
  for (const c of registered) if (c !== 'help') assert.ok(mapped.has(c), `command registered outside parity map: ${c}`);
  assert.ok(parity.length > 50);
});

test('--parity help prints table and version matches package.json', async () => {
  const r = await cli(['help', '--parity'], {});
  assert.equal(r.code, 0);
  assert.match(r.stdout, /DATABRICKS\s+DATACUBE\s+STATE\s+STAGE\s+ROUTE/);
  assert.match(r.stdout, /alerts update\/delete\s+-\s+gap/);
  assert.match(r.stdout, /catalogs delete, catalogs workspace-bindings\s+catalogs delete\/get-workspaces\/update-workspaces\s+ok\s+E4/);
  const v = await cli(['version'], {});
  assert.equal(v.stdout.trim(), `datacube ${CLI_VERSION}`);
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
  assert.equal(CLI_VERSION, pkg.version);
  const unknown = await cli(['nada'], {});
  assert.equal(unknown.code, 1);
  assert.match(unknown.stderr, /Unknown command/);
});

test('the token never appears: auth describe, auth env, --debug, -o json and error message', async () => {
  const secretToken = `dcpat.t1.cred.${SECRET}`;
  const server = await startFakeServer((req, res) => {
    if (req.url === '/v1/session') return json(res, 200, session);
    // server echoing the error credential
    json(res, 403, { ...problem(403, 'forbidden', 'req-9'), message: `negado: ${req.headers.authorization}` });
  });
  try {
    const file = tmpFile();
    const env = { DATACUBE_HOST: server.url, DATACUBE_TOKEN: secretToken, DATACUBE_CONFIG_FILE: file };
    for (const args of [['auth', 'describe'], ['auth', 'describe', '-o', 'json'], ['auth', 'env'], ['auth', 'env', '-o', 'json'], ['current-user', 'me', '--debug'], ['current-user', 'me', '-o', 'json', '--log-level', 'debug'], ['catalogs', 'list', '--debug'], ['api', 'get', '/v1/qualquer', '--debug']]) {
      const r = await cli(args, env);
      assert.ok(!r.all.includes(SECRET), `segredo vazou em: datacube ${args.join(' ')}\n${r.all}`);
      if (args.join(' ') === 'auth env') assert.match(r.stdout, /DATACUBE_TOKEN=dcpat\.…abcd/);
      if (args.includes('--debug') || args.includes('debug')) assert.match(r.stderr, /authorization/);
    }
    const denied = await cli(['catalogs', 'list'], env);
    assert.equal(denied.code, 1);
    assert.match(denied.stderr, /^Error: .*forbidden/);
    assert.match(denied.stderr, /req-9/);
    const describe = await cli(['auth', 'describe'], env);
    assert.match(describe.stdout, /host\s+\S+ \(environment\)/);
    assert.match(describe.stdout, /user\s+ana/);
  } finally {
    await server.close();
  }
});

test('configure validate with the server and then save the profile (token by stdin)', async () => {
  const server = await startFakeServer((req, res) => {
    if (req.headers.authorization === `Bearer ${TOKEN}`) return json(res, 200, session);
    json(res, 401, problem(401, 'unauthenticated'));
  });
  try {
    const file = tmpFile();
    const env = { DATACUBE_CONFIG_FILE: file };
    const bad = await cli(['configure', '--host', server.url, '--token-stdin'], env, 'dcpat.t1.cred.TOKENERRADO0000000000');
    assert.equal(bad.code, 1);
    assert.match(bad.stderr, /unauthenticated/);
    assert.equal(existsSync(file), false);
    assert.ok(!bad.all.includes('TOKENERRADO'));
    const good = await cli(['configure', '--host', server.url, '--token-stdin', '--profile', 'dev'], env, `${TOKEN}\n`);
    assert.equal(good.code, 0, good.all);
    assert.ok(!good.all.includes('SEGREDOSUPER'));
    assert.match(readFileSync(file, 'utf8'), /\[dev\]\nhost = http:\/\/127\.0\.0\.1:\d+\ntoken = dcpat\.tenant-a\.cred01\.SEGREDOSUPERSECRETO/);
    const me = await cli(['current-user', 'me', '-p', 'dev'], env);
    assert.equal(me.code, 0, me.all);
    assert.match(me.stdout, /subjectId\s+ana/);
    const profiles = await cli(['auth', 'profiles'], env);
    assert.match(profiles.stdout, /dev\s+http:\/\/127\.0\.0\.1:\d+\s+dcpat\.…abcd\s+yes/);
    assert.ok(!profiles.all.includes('SEGREDOSUPER'));
  } finally {
    await server.close();
  }
});

test('catalogs: list in table and JSON, create with body and write with If-Match read before', async () => {
  const server = await startFakeServer((req, res) => {
    if (req.method === 'GET' && req.url!.startsWith('/v1/catalogs/vendas')) return json(res, 200, { name: 'vendas' }, { etag: '"4"' });
    if (req.method === 'GET') return json(res, 200, { items: [{ ref: { id: 'c1' }, name: 'vendas', ownerSubjectId: 'ana', createdAt: '2026-10-27T00:00:00Z', description: null }], nextCursor: null });
    if (req.method === 'PUT') return json(res, 200, { name: 'vendas', description: JSON.parse(req.body).description, metadataRevision: 5 });
    json(res, 201, { ref: { id: 'c2' }, name: JSON.parse(req.body).name, ownerSubjectId: 'ana', createdAt: '2026-10-27T00:00:00Z' });
  });
  try {
    const env = { DATACUBE_HOST: server.url, DATACUBE_TOKEN: TOKEN, DATACUBE_CONFIG_FILE: tmpFile() };
    const text = await cli(['catalogs', 'list'], env);
    assert.match(text.stdout, /^NAME\s+OWNER\s+CREATED AT\s+DESCRIPTION\nvendas\s+ana/);
    const asJson = await cli(['catalogs', 'list', '-o', 'json'], env);
    assert.equal(JSON.parse(asJson.stdout)[0].name, 'vendas');
    const created = await cli(['catalogs', 'create', 'novo'], env);
    assert.equal(created.code, 0, created.all);
    assert.match(created.stdout, /name\s+novo/);
    const viaJson = await cli(['catalogs', 'create', '--json', '{"name":"outro"}'], env);
    assert.match(viaJson.stdout, /name\s+outro/);
    const updated = await cli(['catalogs', 'update', 'vendas', '--comment', 'dados de vendas'], env);
    assert.equal(updated.code, 0, updated.all);
    const put = server.seen.find(s => s.method === 'PUT')!;
    assert.equal(put.headers['if-match'], '"4"');
    assert.ok(put.headers['idempotency-key']);
    assert.equal(String(put.headers["user-agent"]), `datacube-sdk-ts/0.1.0 datacube-cli/${CLI_VERSION}`);
    const noName = await cli(['catalogs', 'create'], env);
    assert.equal(noName.code, 1);
    const badJson = await cli(['catalogs', 'create', '--json', '{x'], env);
    assert.match(badJson.stderr, /Invalid --json/);
  } finally {
    await server.close();
  }
});

test('api: method and free path, body by --json @file, JSON output', async () => {
  const server = await startFakeServer((req, res) => json(res, 200, { method: req.method, url: req.url, body: req.body ? JSON.parse(req.body) : null }));
  try {
    const env = { DATACUBE_HOST: server.url, DATACUBE_TOKEN: TOKEN, DATACUBE_CONFIG_FILE: tmpFile() };
    const file = tmpFile();
    writeFileSync(file, '{"a":1}');
    const r = await cli(['api', 'post', '/v1/qualquer?x=1', '--json', `@${file}`], env);
    assert.equal(r.code, 0, r.all);
    assert.deepEqual(JSON.parse(r.stdout), { method: 'POST', url: '/v1/qualquer?x=1', body: { a: 1 } });
    const bad = await cli(['api', 'get', 'sem-barra'], env);
    assert.equal(bad.code, 1);
    const sh = await cli(['completion', 'bash'], env);
    assert.match(sh.stdout, /complete -F _datacube datacube/);
    assert.match((await cli(['completion', 'powershell'], env)).stdout, /Register-ArgumentCompleter/);
    assert.match((await cli(['completion', 'zsh'], env)).stdout, /compdef _datacube datacube/);
  } finally {
    await server.close();
  }
});

test('--json accepts snake_case, volumes refuse EXTERNAL and configure reads the entry token alone', async () => {
  const server = await startFakeServer((req, res) => {
    if (req.url === '/v1/session') return json(res, 200, session);
    if (req.method === 'POST') return json(res, 201, { ref: { id: 'v1' }, ...JSON.parse(req.body) });
    json(res, 200, { items: [], nextCursor: null }, { etag: '"1"' });
  });
  try {
    const file = tmpFile();
    const env = { DATACUBE_HOST: server.url, DATACUBE_TOKEN: TOKEN, DATACUBE_CONFIG_FILE: file };
    const ok = await cli(['volumes', 'create', '--json', '{"catalog_name":"vendas","schema_name":"bruto","name":"landing","volume_type":"MANAGED","comment":"x"}'], env);
    assert.equal(ok.code, 0, ok.all);
    const post = server.seen.find(s => s.method === 'POST')!;
    assert.equal(post.url, '/v1/catalogs/vendas/schemas/bruto/volumes');
    assert.deepEqual(JSON.parse(post.body), { name: 'landing', comment: 'x' });
    const external = await cli(['volumes', 'create', 'vendas', 'bruto', 'landing', 'EXTERNAL'], env);
    assert.equal(external.code, 1);
    assert.match(external.stderr, /EXTERNAL volumes are not available in Datacube/);
    // configure without --token-stdin: input that is not terminal is read alone
    const cfg = await cli(['configure', '--host', server.url], { DATACUBE_CONFIG_FILE: file }, `${TOKEN}\n`);
    assert.equal(cfg.code, 0, cfg.all);
    assert.match(readFileSync(file, 'utf8'), /token = dcpat\./);
    // explicit profile nonexistent even with host and token in the environment
    const missing = await cli(['catalogs', 'list', '-p', 'nao-existe'], env);
    assert.equal(missing.code, 1);
    assert.match(missing.stderr, /profile "nao-existe" does not exist/);
    // description via comment no json
    const upd = await cli(['catalogs', 'update', 'vendas', '--json', '{"comment":"via json"}'], env);
    const put = server.seen.find(s => s.method === 'PUT');
    assert.ok(put, upd.all);
    assert.equal(JSON.parse(put.body).description, 'via json');
  } finally {
    await server.close();
  }
});

test('jobs run-now: Job If-Match, wait until the final state and exit with 1 if not succeeded', async () => {
  let polls = 0;
  let finalState = 'succeeded';
  const server = await startFakeServer((req, res) => {
    const run = (state: string) => ({ ref: { id: 'r1' }, job: { id: 'j1' }, trigger: 'manual', state, tasks: [{ taskId: 't', execution: { id: 'x1' }, state }], failureCode: state === 'failed' ? 'quota_exceeded' : null, createdAt: '2026-10-27T00:00:00Z', finishedAt: null });
    if (req.method === 'GET' && req.url === '/v1/jobs/j1') return json(res, 200, { revision: 3 }, { etag: '"3"' });
    if (req.method === 'POST' && req.url === '/v1/jobs/j1/runs') return json(res, 202, run('running'));
    if (req.method === 'GET' && req.url === '/v1/jobs/j1/runs/r1') return json(res, 200, run(++polls >= 2 ? finalState : 'running'));
    json(res, 404, problem(404, 'not_found'));
  });
  try {
    const env = { DATACUBE_HOST: server.url, DATACUBE_TOKEN: TOKEN, DATACUBE_CONFIG_FILE: tmpFile() };
    const noWait = await cli(['jobs', 'run-now', 'j1', '--no-wait'], env);
    assert.equal(noWait.code, 0, noWait.all);
    assert.match(noWait.stdout, /state\s+running/);
    assert.equal(polls, 0);
    const post = server.seen.find(s => s.method === 'POST')!;
    assert.equal(post.headers['if-match'], '"3"');
    assert.ok(post.headers['idempotency-key']);
    const waited = await cli(['jobs', 'run-now', 'j1', '--timeout', '30s'], env);
    assert.equal(waited.code, 0, waited.all);
    assert.match(waited.stdout, /state\s+succeeded/);
    finalState = 'failed';
    polls = 0;
    const failed = await cli(['jobs', 'run-now', 'j1', '--timeout', '30s'], env);
    assert.equal(failed.code, 1);
    assert.match(failed.stderr, /ended in failed \(quota_exceeded\)/);
    const bad = await cli(['jobs', 'run-now', 'j1', '--timeout', 'abc'], env);
    assert.match(bad.stderr, /Invalid duration/);
  } finally {
    await server.close();
  }
});

test('jobs get-run accepts <run-id> --job-id and both forms; list-runs without job gives clear error; warehouses start wait ready', async () => {
  let polls = 0;
  const server = await startFakeServer((req, res) => {
    const run = { ref: { id: 'r1' }, job: { id: 'j1' }, trigger: 'manual', state: 'succeeded', tasks: [], failureCode: null, createdAt: 'x', finishedAt: null };
    if (req.url === '/v1/jobs/j1/runs/r1') return json(res, 200, run);
    if (req.method === 'POST' && req.url === '/v1/compute-pools/p1/start') return json(res, 200, { ref: { id: 'p1' }, state: 'starting', name: 'p' }, { etag: '"2"' });
    if (req.method === 'GET' && req.url === '/v1/compute-pools/p1') return json(res, 200, { ref: { id: 'p1' }, state: ++polls >= 2 ? 'ready' : 'starting', name: 'p' }, { etag: '"2"' });
    json(res, 404, problem(404, 'not_found'));
  });
  try {
    const env = { DATACUBE_HOST: server.url, DATACUBE_TOKEN: TOKEN, DATACUBE_CONFIG_FILE: tmpFile() };
    assert.match((await cli(['jobs', 'get-run', 'r1', '--job-id', 'j1'], env)).stdout, /state\s+succeeded/);
    assert.match((await cli(['jobs', 'get-run', 'j1', 'r1'], env)).stdout, /state\s+succeeded/);
    const bad = await cli(['jobs', 'get-run', 'r1'], env);
    assert.equal(bad.code, 1);
    assert.match(bad.stderr, /--job-id/);
    const noJob = await cli(['jobs', 'list-runs'], env);
    assert.match(noJob.stderr, /runs list/);
    const started = await cli(['warehouses', 'start', 'p1', '--timeout', '30s'], env);
    assert.equal(started.code, 0, started.all);
    assert.match(started.stdout, /state\s+ready/);
    const refused = await cli(['sql', 'execute', 'select 1', '--warehouse-id', 'w1'], env);
    assert.equal(refused.code, 1);
    assert.match(refused.stderr, /warehouse-id is not supported yet/);
    const alias = await cli(['statement-execution', 'execute-statement', '--statement', 'select 1', '--warehouse-id', 'w1'], env);
    assert.equal(alias.code, 1);
    assert.match(alias.stderr, /warehouse-id is not supported yet/);
  } finally {
    await server.close();
  }
});

test('missing mandatory argument: every command shows the use and exits with 1, also by binary', async () => {
  const env = { DATACUBE_HOST: 'http://127.0.0.1:9', DATACUBE_TOKEN: TOKEN, DATACUBE_CONFIG_FILE: tmpFile() };
  for (const command of registry.filter(c => (c.minArgs ?? 0) > 0)) {
    const r = await cli(command.path, env);
    assert.equal(r.code, 1, `${command.path.join(' ')} without arguments left with ${r.code}`);
    assert.match(r.stderr, /Usage: datacube /, command.path.join(' '));
  }
  const { spawnSync } = await import('node:child_process');
  const bin = join(import.meta.dirname, '..', 'bin', 'datacube.mjs');
  for (const args of [['policies', 'list'], ['policies']]) {
    const p = spawnSync(process.execPath, [bin, ...args], { env: { ...process.env, ...env }, encoding: 'utf8' });
    assert.equal(p.status, 1, `Datacube ${args.join(' ')} left with ${p.status}`);
  }
});

test('CLI bundle shows the injected version (the published package), not the source code', async () => {
  const { execFileSync } = await import('node:child_process');
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const out = mkdtempSync(join(tmpdir(), 'dc-bundle-'));
  execFileSync(process.execPath, [join(import.meta.dirname, '../build/bundle.mjs'), '--out', out, '--version', '9.8.7'], { stdio: 'pipe' });
  const shown = execFileSync(process.execPath, [join(out, 'datacube.mjs'), '--version'], { encoding: 'utf8' });
  assert.equal(shown.trim(), 'datacube 9.8.7');
});
