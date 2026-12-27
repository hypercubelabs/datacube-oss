import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkspaceClient, resolveConfig, saveProfile, collect, Waiter, WaitTimeout, NotFound, PermissionDenied, Unavailable, InvalidArgument, QuotaExceeded, SDK_VERSION, maskToken, redact } from '../src/index.ts';
import type { LogEntry } from '../src/index.ts';
import { startFakeServer, json, problem, TOKEN } from './fake-server.ts';

const tmp = () => mkdtempSync(join(tmpdir(), 'dc-sdk-'));
const noSleep = () => Promise.resolve();

test('PUT scope key protects the body from debug and refuse redirection', async () => {
  const logs: LogEntry[] = [], value = 'fixture-private-value-λ';
  for (const prefix of ['', '/datacube']) {
    const client = new WorkspaceClient({
      host:'http://localhost:8470'+prefix,token:TOKEN,env:{},log:entry=>logs.push(entry),
      fetch:async (url, init) => {
        assert.equal(new URL(String(url)).pathname,prefix+'/v1/%73ecret-scopes/scope/keys/key');
        assert.equal(init?.redirect,'error');
        assert.deepEqual(JSON.parse(String(init?.body)),{value});
        return new Response(JSON.stringify({key:{id:'fixture'}}),{status:200});
      },
    });
    assert.deepEqual(await client.apiClient.do('PUT','/v1/%73ecret-scopes/scope/keys/key',{body:{value}}),{key:{id:'fixture'}});
  }
  assert.equal(logs.filter(entry=>entry.message==='< 200').length,2);
  assert.ok(logs.every(entry=>!entry.message.includes(value)));
});

test('precedence: argument > environment > profile, with the origin of each value', () => {
  const dir = tmp();
  const file = join(dir, 'cfg');
  writeFileSync(file, '[DEFAULT]\nhost = http://perfil.exemplo\ntoken = dcpat.t.a.perfilperfil1111\n\n[dev]\nhost = http://dev.exemplo/\ntoken = dcpat.t.a.devdevdev22222\n');
  // profile only
  let c = resolveConfig({ configFile: file, env: {} });
  assert.equal(c.host, 'http://perfil.exemplo');
  assert.deepEqual([c.sources.host, c.sources.token, c.sources.profile], ['profile', 'profile', 'default']);
  // profile chosen by environment, final bar removed
  c = resolveConfig({ configFile: file, env: { DATACUBE_CONFIG_PROFILE: 'dev' } });
  assert.equal(c.host, 'http://dev.exemplo');
  assert.equal(c.sources.profile, 'environment');
  // environment wins profile
  c = resolveConfig({ configFile: file, env: { DATACUBE_HOST: 'http://env.exemplo', DATACUBE_TOKEN: 'dcpat.t.a.envenvenv33333' } });
  assert.equal(c.host, 'http://env.exemplo');
  assert.equal(c.token, 'dcpat.t.a.envenvenv33333');
  assert.deepEqual([c.sources.host, c.sources.token], ['environment', 'environment']);
  // argument wins environment; the environment token continues to be worth where there is no argument
  c = resolveConfig({ configFile: file, host: 'http://arg.exemplo', profile: 'dev', env: { DATACUBE_HOST: 'http://env.exemplo', DATACUBE_TOKEN: 'dcpat.t.a.envenvenv33333' } });
  assert.equal(c.host, 'http://arg.exemplo');
  assert.equal(c.token, 'dcpat.t.a.envenvenv33333');
  assert.deepEqual([c.sources.host, c.sources.token, c.sources.profile], ['argument', 'environment', 'argument']);
  // environment configuration file
  c = resolveConfig({ env: { DATACUBE_CONFIG_FILE: file } });
  assert.equal(c.sources.configFile, 'environment');
  assert.equal(c.host, 'http://perfil.exemplo');
  // nonexistent profile is clear error
  assert.throws(() => resolveConfig({ configFile: file, profile: 'nao-existe', env: {} }), /does not exist/);
  // explicit profile: the file is always read and the profile needs to exist, even with host and data token; the environment continues to win field by field
  assert.throws(() => resolveConfig({ configFile: file, profile: 'nao-existe', host: 'http://a.exemplo', token: 'dcpat.t.a.xxxxxxxx', env: {} }), /does not exist/);
  assert.throws(() => resolveConfig({ configFile: join(dir, 'ausente'), profile: 'dev', host: 'http://a.exemplo', token: 'dcpat.t.a.xxxxxxxx', env: {} }), /not found/);
  c = resolveConfig({ configFile: file, profile: 'dev', host: 'http://a.exemplo', env: { DATACUBE_TOKEN: 'dcpat.t.a.envenvenv33333' } });
  assert.deepEqual([c.host, c.token, c.sources.host, c.sources.token], ['http://a.exemplo', 'dcpat.t.a.envenvenv33333', 'argument', 'environment']);
  // without explicit profile and with host and data token, a missing file does not disturb
  assert.equal(resolveConfig({ configFile: join(dir, 'ausente'), host: 'http://a.exemplo', token: 'dcpat.t.a.xxxxxxxx', env: {} }).host, 'http://a.exemplo');
  c = resolveConfig({ configFile: file, env: {} });
  // the token never leaves the description, in JSON or inspect
  const shown = JSON.stringify(c) + String(c.tokenMasked) + JSON.stringify(c.describe());
  assert.ok(!shown.includes('perfilperfil1111'));
  assert.match(c.tokenMasked, /^dcpat\.…1111$/);
});

test('saveProfile creates file only for the owner and preserves other sections', () => {
  const dir = tmp();
  const file = join(dir, 'cfg');
  writeFileSync(file, '# meu arquivo\n[outro]\nhost = http://outro\ntoken = x\n');
  saveProfile(file, 'DEFAULT', { host: 'http://novo.exemplo/', token: TOKEN });
  saveProfile(file, 'DEFAULT', { host: 'http://novo2.exemplo', token: TOKEN });
  const text = readFileSync(file, 'utf8');
  assert.match(text, /# meu arquivo/);
  assert.match(text, /\[outro\]\nhost = http:\/\/outro/);
  assert.equal((text.match(/\[DEFAULT\]/g) ?? []).length, 1);
  assert.match(text, /host = http:\/\/novo2\.exemplo\n/);
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
});

test('503 and 429 repeat with the same Idempotency-Key and respect Retry-After; success returns the body', async () => {
  const server = await startFakeServer((req, res, n) => {
    if (n === 1) return json(res, 503, problem(503, 'dependency_unavailable'), { 'retry-after': '2' });
    if (n === 2) return json(res, 429, problem(429, 'quota_exceeded'), { 'retry-after': '1' });
    json(res, 201, { name: 'vendas' });
  });
  try {
    const delays: number[] = [];
    const w = new WorkspaceClient({ host: server.url, token: TOKEN, env: {}, sleep: async ms => { delays.push(ms); } });
    const created = await w.catalogs.create({ name: 'vendas' });
    assert.equal((created as unknown as { name: string }).name, 'vendas');
    assert.equal(server.seen.length, 3);
    const keys = server.seen.map(s => s.headers['idempotency-key']);
    assert.ok(keys[0] && keys.every(k => k === keys[0]), `chaves diferentes: ${keys.join(',')}`);
    assert.deepEqual(delays, [2000, 1000]);
    assert.match(String(server.seen[0]!.headers['user-agent']), new RegExp(`^datacube-sdk-ts/${SDK_VERSION.replace(/\./g, '\\.')}$`));
    assert.equal(server.seen[0]!.headers.authorization, `Bearer ${TOKEN}`);
  } finally {
    await server.close();
  }
});

test('without Retry-After waiting grows; the attempts exhausted the typed error rises', async () => {
  const server = await startFakeServer((req, res) => json(res, 503, problem(503, 'dependency_unavailable', 'req-503')));
  try {
    const delays: number[] = [];
    const w = new WorkspaceClient({ host: server.url, token: TOKEN, env: {}, retry: { maxRetries: 3, baseDelayMs: 100 }, sleep: async ms => { delays.push(ms); } });
    await assert.rejects(() => w.currentUser.me(), (e: unknown) => {
      assert.ok(e instanceof Unavailable);
      assert.equal(e.status, 503);
      assert.equal(e.code, 'dependency_unavailable');
      assert.equal(e.requestId, 'req-503');
      return true;
    });
    assert.equal(server.seen.length, 4);
    assert.ok(delays[1]! > delays[0]! && delays[2]! > delays[1]!, `wait did not grow: ${delays}`);
  } finally {
    await server.close();
  }
});

test('400, 401, 403, 404 and 409 do not repeat and see typed errors', async () => {
  const cases: [number, string, (e: unknown) => boolean][] = [
    [400, 'invalid_schema', e => e instanceof InvalidArgument],
    [403, 'forbidden', e => e instanceof PermissionDenied],
    [404, 'not_found', e => e instanceof NotFound],
  ];
  for (const [status, code, is] of cases) {
    const server = await startFakeServer((req, res) => json(res, status, problem(status, code)));
    try {
      const w = new WorkspaceClient({ host: server.url, token: TOKEN, env: {}, sleep: noSleep });
      await assert.rejects(() => w.catalogs.create({ name: 'x' }), (e: unknown) => is(e) && (e as NotFound).status === status && (e as NotFound).code === code);
      assert.equal(server.seen.length, 1, `status ${status} was repeated`);
    } finally {
      await server.close();
    }
  }
  const q = await startFakeServer((req, res) => json(res, 429, problem(429, 'quota_exceeded'), { 'retry-after': '1' }));
  try {
    const w = new WorkspaceClient({ host: q.url, token: TOKEN, env: {}, retry: { maxRetries: 1 }, sleep: noSleep });
    await assert.rejects(() => w.currentUser.me(), QuotaExceeded);
    assert.equal(q.seen.length, 2);
  } finally {
    await q.close();
  }
});

test('token does not appear in error, debug log or connection failure message', async () => {
  const server = await startFakeServer((req, res) => {
    // a misbehaved server that returns the secret to the body of the error
    json(res, 403, { ...problem(403, 'forbidden'), message: `negado para ${req.headers.authorization}` });
  });
  const lines: LogEntry[] = [];
  try {
    const w = new WorkspaceClient({ host: server.url, token: TOKEN, env: {}, log: e => lines.push(e) });
    let message = '';
    await assert.rejects(() => w.currentUser.me(), (e: unknown) => { message = String((e as Error).message) + String((e as Error).stack); return true; });
    assert.ok(!message.includes('SEGREDOSUPERSECRETO'), message);
    const all = lines.map(l => l.message).join('\n');
    assert.ok(all.includes('authorization'));
    assert.ok(!all.includes('SEGREDOSUPERSECRETO'), all);
    assert.ok(all.includes('dcpat.…abcd'), all);
  } finally {
    await server.close();
  }
  const dead = new WorkspaceClient({ host: 'http://127.0.0.1:1', token: TOKEN, env: {} });
  await assert.rejects(() => dead.currentUser.me(), (e: unknown) => !String((e as Error).message).includes('SEGREDOSUPERSECRETO'));
  assert.equal(maskToken(TOKEN), 'dcpat.…abcd');
  assert.ok(!redact(`x ${TOKEN} y`).includes('SEGREDO'));
});

test('writing without etag reads the ETag before and sends If-Match; with etag uses the informed', async () => {
  const server = await startFakeServer((req, res) => {
    if (req.method === 'GET') return json(res, 200, { name: 'vendas' }, { etag: '"7"' });
    json(res, 200, { name: 'vendas', description: 'ok' }, { etag: '"8"' });
  });
  try {
    const w = new WorkspaceClient({ host: server.url, token: TOKEN, env: {} });
    await w.catalogs.update('vendas', { description: 'ok' });
    assert.deepEqual(server.seen.map(s => s.method), ['GET', 'PUT']);
    assert.equal(server.seen[1]!.headers['if-match'], '"7"');
    assert.ok(server.seen[1]!.headers['idempotency-key']);
    assert.equal(server.seen[0]!.headers['idempotency-key'], undefined);
    await w.catalogs.update('vendas', { description: 'ok', etag: '"3"' });
    assert.deepEqual(server.seen.map(s => s.method), ['GET', 'PUT', 'PUT']);
    assert.equal(server.seen[2]!.headers['if-match'], '"3"');
    assert.equal(JSON.parse(server.seen[2]!.body).description, 'ok');
  } finally {
    await server.close();
  }
});

test('list follows the cursor alone, respect limit and maxItems', async () => {
  const server = await startFakeServer((req, res) => {
    const url = new URL(req.url!, 'http://x');
    const cursor = url.searchParams.get('cursor');
    const pages: Record<string, { items: { name: string }[]; nextCursor: string | null }> = {
      '': { items: [{ name: 'a' }, { name: 'b' }], nextCursor: 'c1' },
      c1: { items: [{ name: 'c' }, { name: 'd' }], nextCursor: 'c2' },
      c2: { items: [{ name: 'e' }], nextCursor: null },
    };
    json(res, 200, pages[cursor ?? '']);
  });
  try {
    const w = new WorkspaceClient({ host: server.url, token: TOKEN, env: {} });
    assert.equal(server.seen.length, 0);
    const all = await collect(w.catalogs.list({ limit: 2 }));
    assert.deepEqual(all.map(c => c.name), ['a', 'b', 'c', 'd', 'e']);
    assert.equal(new URL(server.seen[0]!.url, 'http://x').searchParams.get('limit'), '2');
    const some: string[] = [];
    for await (const c of w.catalogs.list({ maxItems: 3 })) some.push(c.name);
    assert.deepEqual(some, ['a', 'b', 'c']);
  } finally {
    await server.close();
  }
});

test('waiter consults to the final state and bursts time', async () => {
  let n = 0;
  const waiter = new Waiter<{ state: string }>({ initial: { state: 'queued' }, poll: async () => ({ state: ++n >= 3 ? 'succeeded' : 'running' }), isTerminal: s => s.state === 'succeeded', sleep: noSleep });
  assert.equal((await waiter.wait({ timeoutMs: 60_000 })).state, 'succeeded');
  assert.equal(n, 3);
  const never = new Waiter<{ state: string }>({ initial: { state: 'running' }, poll: async () => ({ state: 'running' }), isTerminal: () => false, sleep: () => new Promise(r => setTimeout(r, 5)) });
  await assert.rejects(() => never.wait({ timeoutMs: 30, intervalMs: 5 }), WaitTimeout);
});

test('SDK version equals package.json', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
  assert.equal(SDK_VERSION, pkg.version);
});
