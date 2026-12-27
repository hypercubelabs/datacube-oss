// E1 tip to tip: `datacube` binary (child process) against the actual platform API with disposable PostgreSQL.
// PostgreSQL: dc98-pg container (256 MiB, 1 CPU, 127.0.0.1 free port), platform/README.md standard; removed at the end, always.
// The API rises in the test itself, importing (without editing) the platform testing world. Nothing touches the installation of port 8470.
// Volume storage: False S3 in process (the same as platform tests).
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PG_IMAGE = 'postgres@sha256:192a387c789cac29fcc7ac9a3a99060642a052fa293fd1953954c0956ebb3aed';
const CONTAINER = 'dc98-pg';
const launcher = fileURLToPath(new URL('../../bin/datacube.mjs', import.meta.url));
const platform = (path: string) => pathToFileURL(fileURLToPath(new URL(`../../../platform/${path}`, import.meta.url))).href;
// Same operations that the installation administrator receives in catalog, schema and dataset (platform/installation/src/first-admin.ts).
const adminBase = ['create', 'read', 'write', 'delete', 'execute', 'cancel', 'invoke', 'publish'];
const families = ['fundacao', 'dados', 'transformacao', 'ontologia', 'acoes', 'aplicacoes', 'tess', 'operacao'];

const removeContainer = () => {
  try { execFileSync('docker', ['rm', '-f', CONTAINER], { stdio: 'ignore' }); } catch { /* did not exist */ }
};
process.on('exit', removeContainer);

const freePort = () => new Promise<number>((resolve, reject) => {
  const s = createServer();
  s.once('error', reject);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address() as { port: number }; s.close(() => resolve(port)); });
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let w: any;
let aws: { stop(): Promise<void> } | undefined;
let baseUrl = '';
let configFile = '';
let fullToken = '';
let readToken = '';
const outputs: string[] = [];

interface Result { code: number; stdout: string; stderr: string }
function datacube(args: string[], options: { env?: Record<string, string>; stdin?: string } = {}): Promise<Result> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('DATACUBE_')) env[k] = v;
  env.DATACUBE_CONFIG_FILE = configFile;
  Object.assign(env, options.env);
  return new Promise(resolve => {
    const child = execFile(process.execPath, [launcher, ...args], { env, timeout: 60_000, windowsHide: true }, (error, stdout, stderr) => {
      const code = error ? (typeof error.code === 'number' ? error.code : 1) : 0;
      outputs.push(stdout, stderr);
      resolve({ code, stdout, stderr });
    });
    child.stdin?.end(options.stdin ?? '');
  });
}
const json = async (args: string[]) => {
  const r = await datacube([...args, '-o', 'json']);
  assert.equal(r.code, 0, `datacube ${args.join(' ')}\n${r.stdout}\n${r.stderr}`);
  return JSON.parse(r.stdout);
};

before(async () => {
  removeContainer();
  const port = await freePort();
  const password = randomBytes(18).toString('hex');
  execFileSync('docker', ['run', '-d', '--name', CONTAINER, '--memory', '256m', '--cpus', '1', '-e', `POSTGRES_PASSWORD=${password}`, '-p', `127.0.0.1:${port}:5432`, PG_IMAGE], { stdio: 'ignore' });
  let ready = false;
  for (let i = 0; i < 90 && !ready; i++) {
    try { execFileSync('docker', ['exec', CONTAINER, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres'], { stdio: 'ignore' }); ready = true; } catch { await new Promise(r => setTimeout(r, 1000)); }
  }
  assert.ok(ready, 'PostgreSQL disposable wasn\'t ready');
  await new Promise(r => setTimeout(r, 1500));
  process.env.DATACUBE_TEST_PG_ADMIN_URL = `postgres://postgres:${password}@127.0.0.1:${port}/postgres`;

  // Platform test world (only imported). The extra module connects the storage of false volumes (S3) to the API context.
  const { buildWorld, A, WS1, installer } = await import(platform('api/test/pg/world.ts'));
  const { FakeAws } = await import(platform('storage/test/support/fake-aws.ts'));
  const { createStorage } = await import(platform('storage/src/index.ts'));
  const { grantMembership } = await import(platform('identity/src/index.ts'));
  const { publishPolicy } = await import(platform('policy/src/index.ts'));
  const { ensureWorkspaceHome } = await import(platform('catalog/src/index.ts'));

  const fake = new FakeAws();
  fake.addStatic('e2e-key', 'e2e-secret');
  await fake.start();
  aws = fake;
  const storageModule = {
    name: 'e2e-storage',
    register(_app: unknown, context: { security: { storage?: unknown; policy: { versionKey: Buffer }; catalog: unknown } }) {
      context.security.storage = createStorage({
        endpoint: fake.url, bucket: fake.bucket, region: 'us-east-1', accessKey: 'e2e-key', secretKey: 'e2e-secret', polarisEndpoint: fake.url, polarisCatalog: 'datacube',
        polarisCredentialFile: 'unused', readerRoleArn: 'arn:aws:iam::123456789012:role/reader', credentialTtlSeconds: 900,
      }).bind(context.security.catalog, context.security.policy.versionKey);
    },
  };
  w = await buildWorld({ extraModules: [storageModule] });
  await w.app.withTenant(A, async (s: unknown) => {
    const ctx = { actor: installer(A), requestId: 'e2e-setup' };
    await grantMembership(s, ctx, { workspaceId: WS1, subjectId: 'admin', subjectKind: 'human', groups: ['admin'] });
    await ensureWorkspaceHome(s, WS1, { subjectId: 'admin', email: 'admin@example.invalid' }, { principal: installer(A), requestId: 'e2e-home' });
    for (const kind of ['catalog', 'schema', 'dataset', 'folder', 'notebook']) await publishPolicy(s, ctx, { policyId: `e2e-admin-${kind}`, workspaceId: WS1, subject: { kind: 'group', id: 'admin' }, resource: { kind }, operations: [...adminBase, ...(kind === 'dataset' ? [] : ['create_volume'])] });
  });
  await w.fastify.ready();
  await w.fastify.listen({ port: 0, host: '127.0.0.1' });
  const address = w.fastify.server.address() as { port: number };
  baseUrl = `http://127.0.0.1:${address.port}`;

  // Personal Tokens issued by the human test session (POST /v1/access-tokens).
  const human = await w.token({ sub: 'admin' });
  const mint = async (access: 'read' | 'write', name: string) => {
    const response = await w.fastify.inject({
      method: 'POST', url: '/v1/access-tokens', headers: { authorization: `Bearer ${human}`, 'idempotency-key': randomUUID() },
      payload: { name, expiresAt: new Date(Date.now() + 3_600_000).toISOString(), scopes: families.map(family => ({ family, access })) },
    });
    assert.equal(response.statusCode, 201, response.body);
    return response.json().secret as string;
  };
  fullToken = await mint('write', 'e2e escrita');
  readToken = await mint('read', 'e2e leitura');
  configFile = join(mkdtempSync(join(tmpdir(), 'dc98-e2e-')), 'datacubecfg');
});

after(async () => {
  try { if (w) { assert.deepEqual(w.unexpected, []); await w.close(); } } finally {
    try { await aws?.stop(); } finally { removeContainer(); }
  }
});

test('E1 tip by tip: configure, current-user, catalog, schema, volume, 403 and 401', async () => {
  // configure: token by stdin, validated with GET /v1/session before recording
  const configured = await datacube(['configure', '--host', baseUrl, '--token-stdin'], { stdin: `${fullToken}\n` });
  assert.equal(configured.code, 0, configured.stderr + configured.stdout);
  assert.ok(existsSync(configFile));
  const cfg = readFileSync(configFile, 'utf8');
  assert.match(cfg, /^\[DEFAULT\]\nhost = http:\/\/127\.0\.0\.1:\d+\ntoken = dcpat\./);

  const me = await json(['current-user', 'me']);
  assert.equal(me.principal.subjectId, 'admin');
  assert.equal(me.authentication, 'api-token');
  const described = await datacube(['auth', 'describe']);
  assert.equal(described.code, 0, described.stderr);
  assert.match(described.stdout, /user\s+admin/);

  // catalogue, scheme, lists
  assert.equal((await datacube(['catalogs', 'create', 'vendas'])).code, 0);
  const catalogs = await json(['catalogs', 'list']);
  assert.ok(catalogs.some((c: { name: string }) => c.name === 'vendas'), JSON.stringify(catalogs));
  const updated = await datacube(['catalogs', 'update', 'vendas', '--comment', 'dados de vendas']);
  assert.equal(updated.code, 0, updated.stderr);
  assert.equal((await json(['catalogs', 'get', 'vendas'])).description, 'dados de vendas');

  const created = await datacube(['schemas', 'create', 'bruto', 'vendas']);
  assert.equal(created.code, 0, created.stderr);
  const schemas = await json(['schemas', 'list', 'vendas']);
  assert.ok(schemas.some((s: { name: string }) => s.name === 'bruto'));
  assert.equal((await datacube(['schemas', 'update', 'vendas.bruto', '--description', 'camada bruta'])).code, 0);
  assert.equal((await json(['schemas', 'get', 'vendas.bruto'])).description, 'camada bruta');
  const text = await datacube(['catalogs', 'list']);
  assert.match(text.stdout, /^NOME\s+DONO/);
  assert.match(text.stdout, /vendas\s+admin/);

  // tables (empty) and removed
  assert.match((await datacube(['tables', 'list', 'vendas', 'bruto'])).stdout, /\(vazio\)/);
  assert.deepEqual(await json(['tables', 'list-dropped']), []);

  // volume: create, list, read by name, remove (If-Match read by SDK)
  const volume = await datacube(['volumes', 'create', 'vendas', 'bruto', 'landing', '--comment', 'chegada']);
  assert.equal(volume.code, 0, `volumes create: ${volume.stderr}${volume.stdout}`);
  const volumes = await json(['volumes', 'list', 'vendas', 'bruto']);
  assert.equal(volumes.length, 1);
  assert.equal(volumes[0].name, 'landing');
  const read = await json(['volumes', 'read', 'vendas.bruto.landing']);
  assert.equal(read.comment, 'chegada');
  assert.equal((await datacube(['volumes', 'delete', 'vendas.bruto.landing'])).code, 0);
  assert.deepEqual(await json(['volumes', 'list', 'vendas', 'bruto']), []);

  // generic api
  const viaApi = JSON.parse((await datacube(['api', 'get', '/v1/catalogs'])).stdout);
  assert.ok(viaApi.items.some((c: { name: string }) => c.name === 'vendas'));

  // 403: read-only token trying to write
  const readConfigured = await datacube(['configure', '--profile', 'leitura', '--host', baseUrl, '--token-stdin'], { stdin: readToken });
  assert.equal(readConfigured.code, 0, readConfigured.stderr);
  assert.equal((await datacube(['catalogs', 'list', '-p', 'leitura'])).code, 0);
  const denied = await datacube(['catalogs', 'create', 'proibido', '-p', 'leitura']);
  assert.equal(denied.code, 1);
  assert.match(denied.stderr, /^Erro: .*forbidden/i, denied.stderr);
  assert.match(denied.stderr, /requisição /);
  assert.equal(denied.stdout, '');

  // 401: invalid token (last adulterated snippet)
  const tampered = `${fullToken.slice(0, -4)}XXXX`;
  const unauth = await datacube(['current-user', 'me'], { env: { DATACUBE_HOST: baseUrl, DATACUBE_TOKEN: tampered } });
  assert.equal(unauth.code, 1);
  assert.match(unauth.stderr, /^Erro: .*unauthenticated/i, unauth.stderr);
  const debug = await datacube(['current-user', 'me', '--debug'], { env: { DATACUBE_HOST: baseUrl, DATACUBE_TOKEN: tampered } });
  assert.equal(debug.code, 1);
  assert.match(debug.stderr, /\[debug\]/);

  // profiles
  const profiles = await datacube(['auth', 'profiles']);
  assert.match(profiles.stdout, /DEFAULT\s+http:\/\/127\.0\.0\.1:\d+\s+dcpat\.…\w{4}\s+sim/);
  assert.match(profiles.stdout, /leitura/);

  // no secret (integer, or secret snippet) on any exit of any command
  for (const token of [fullToken, readToken, tampered]) {
    const secretPart = token.split('.').at(-1)!;
    assert.ok(secretPart.length >= 16);
    for (const out of outputs) assert.ok(!out.includes(secretPart), 'Secret appeared on a CLI exit');
  }
});

test('E3 tip to tip: workspace mkdirs and list, local fs cp for volume (in parts) and fs cat, trash, tokens', async () => {
  const { writeFileSync, readFileSync: read } = await import('node:fs');
  // workspace: mkdirs + list + get-status + delete (waste) + Trash list/restore
  const home = '/Users/admin@example.invalid';
  const made = await json(['workspace', 'mkdirs', `${home}/e2e/dados/bruto`]);
  assert.equal(made.kind, 'folder');
  assert.equal(made.name, 'bruto');
  const listed = await json(['workspace', 'list', `${home}/e2e/dados`]);
  assert.deepEqual(listed.map((e: { name: string }) => e.name), ['bruto']);
  assert.equal((await json(['workspace', 'get-status', `${home}/e2e/dados/bruto`])).path.endsWith(`${home}/e2e/dados/bruto`), true);
  const root = await json(['workspace', 'list', home]);
  assert.ok(root.some((e: { name: string }) => e.name === 'e2e'));
  const missing = await datacube(['workspace', 'list', `${home}/e2e/nao-existe`]);
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /caminho não encontrado/);

  // fs: new volume, mkdir, local cp -> volume (2,5 MiB = 3 parts), ls, cat, cp volume -> local, rm
  assert.equal((await datacube(['volumes', 'create', 'vendas', 'bruto', 'arquivos'])).code, 0);
  const base = 'dc:/Volumes/vendas/bruto/arquivos';
  assert.equal((await datacube(['fs', 'mkdir', `${base}/entrada/2026`])).code, 0);
  const dir = mkdtempSync(join(tmpdir(), 'dc98-fs-'));
  const small = join(dir, 'pequeno.csv');
  writeFileSync(small, 'id,valor\n1,10\n2,20\n');
  const sent = await datacube(['fs', 'cp', small, `${base}/entrada/2026/pequeno.csv`]);
  assert.equal(sent.code, 0, sent.stderr);
  const big = join(dir, 'grande.bin');
  const bytes = randomBytes(2.5 * 1024 * 1024);
  writeFileSync(big, bytes);
  const sentBig = await datacube(['fs', 'cp', big, `${base}/entrada/grande.bin`]);
  assert.equal(sentBig.code, 0, sentBig.stderr);
  const ls = await json(['fs', 'ls', `${base}/entrada`]);
  assert.deepEqual(ls.map((e: { name: string; kind: string }) => `${e.name}:${e.kind}`).sort(), ['2026:directory', 'grande.bin:file']);
  assert.equal(ls.find((e: { name: string }) => e.name === 'grande.bin').sizeBytes, bytes.length);
  const cat = await datacube(['fs', 'cat', `${base}/entrada/2026/pequeno.csv`]);
  assert.equal(cat.stdout, 'id,valor\n1,10\n2,20\n');
  const back = join(dir, 'volta.bin');
  assert.equal((await datacube(['fs', 'cp', `${base}/entrada/grande.bin`, back])).code, 0);
  assert.ok(Buffer.compare(read(back), bytes) === 0, 'downloaded file differs from sent');
  assert.ok((await json(['fs', 'ls', 'dc:/Volumes'])).some((e: { name: string }) => e.name === 'vendas'));
  assert.ok((await json(['fs', 'ls', 'dc:/Volumes/vendas/bruto'])).some((e: { name: string }) => e.name === 'arquivos'));
  const notEmpty = await datacube(['fs', 'rm', `${base}/entrada`]);
  assert.equal(notEmpty.code, 1);
  assert.equal((await datacube(['fs', 'rm', '-r', `${base}/entrada`])).code, 0);
  assert.deepEqual(await json(['fs', 'ls', base]), []);

  // notebook workspace import/export ( .py file becomes a cell) and delete to trash + restor
  const nbFile = join(dir, 'analise.py');
  writeFileSync(nbFile, 'print("oi")\n');
  const imported = await datacube(['workspace', 'import', `${home}/e2e/dados/analise`, '--file', nbFile]);
  assert.equal(imported.code, 0, imported.stderr);
  const exported = await datacube(['workspace', 'export', `${home}/e2e/dados/analise`, '--format', 'SOURCE']);
  assert.equal(exported.stdout, 'print("oi")\n\n');
  const exportedJson = JSON.parse((await datacube(['workspace', 'export', `${home}/e2e/dados/analise`])).stdout);
  assert.equal(exportedJson.language, 'python');
  const trashed = await datacube(['workspace', 'delete', `${home}/e2e/dados/analise`]);
  assert.equal(trashed.code, 0, trashed.stderr);
  const inTrash = await json(['trash', 'list']);
  const item = inTrash.find((i: { name: string }) => i.name === 'analise');
  assert.ok(item, JSON.stringify(inTrash));
  assert.equal((await datacube(['trash', 'restore', item.resource.id])).code, 0);
  assert.ok((await json(['workspace', 'list', `${home}/e2e/dados`])).some((e: { name: string }) => e.name === 'analise'));

  // Trash: list (empty or not) and refusal of token to criar/revogar token
  assert.ok(Array.isArray(await json(['trash', 'list'])));
  assert.ok((await json(['tokens', 'list'])).length >= 2);
  const refused = await datacube(['tokens', 'create', '--json', '{"name":"x"}']);
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /faça isso na tela do Datacube/);

  for (const token of [fullToken, readToken]) {
    const secretPart = token.split('.').at(-1)!;
    for (const out of outputs) assert.ok(!out.includes(secretPart), 'Secret appeared on a CLI exit');
  }
});
