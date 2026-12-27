// E4 tip: SDK and `datacube` binary against the actual platform API, with disposable PostgreSQL and personal token (dcpat).
// PostgreSQL: DATACUBE_TEST_PG_ADMIN_URL, if defined (disposable seat already standing); otherwise the container dc98-e4-pg (256 MiB, 1 CPU, free
// door in 127.0.0.1), removed at the end, always. Nothing touches the installation of the door 8470.
//
// real: API Fastify with all modules, identity by personal token, politics, catalog, ontology, functions, collaboration,
//       Data Quality, Data Classification, tags, certification and preferences about PostgreSQL. No fake server and no demo mode.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PermissionDenied, WorkspaceClient, collect } from '@datacube/sdk';

const PG_IMAGE = 'postgres@sha256:192a387c789cac29fcc7ac9a3a99060642a052fa293fd1953954c0956ebb3aed';
const CONTAINER = 'dc98-e4-pg';
const launcher = fileURLToPath(new URL('../../bin/datacube.mjs', import.meta.url));
const platform = (path: string) => pathToFileURL(fileURLToPath(new URL(`../../../platform/${path}`, import.meta.url))).href;
const families = ['fundacao', 'dados', 'transformacao', 'ontologia', 'acoes', 'aplicacoes', 'tess', 'operacao'];
const ownContainer = !process.env.DATACUBE_TEST_PG_ADMIN_URL;

const removeContainer = () => {
  if (!ownContainer) return;
  try { execFileSync('docker', ['rm', '-f', CONTAINER], { stdio: 'ignore' }); } catch { /* did not exist */ }
};
process.on('exit', removeContainer);

const freePort = () => new Promise<number>((resolve, reject) => {
  const s = createServer();
  s.once('error', reject);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address() as { port: number }; s.close(() => resolve(port)); });
});

/* eslint-disable @typescript-eslint/no-explicit-any */
let world: any;
let fastify: any;
let idp: any;
let baseUrl = '';
let pat = '';
let w: WorkspaceClient;
let dataset: { id: string; snapshot: { resource: unknown } };

interface Result { code: number; stdout: string; stderr: string }
function datacube(args: string[]): Promise<Result> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('DATACUBE_')) env[k] = v;
  env.DATACUBE_HOST = baseUrl;
  env.DATACUBE_TOKEN = pat;
  return new Promise(resolve => {
    const child = execFile(process.execPath, [launcher, ...args], { env, timeout: 90_000, windowsHide: true }, (error, stdout, stderr) => {
      resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout, stderr });
    });
    child.stdin?.end('');
  });
}
const json = async (args: string[]) => {
  const r = await datacube([...args, '-o', 'json']);
  assert.equal(r.code, 0, `datacube ${args.join(' ')}\n${r.stdout}\n${r.stderr}`);
  return JSON.parse(r.stdout);
};

before(async () => {
  if (ownContainer) {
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
  }

  const { buildWorld, A, WS, ordersSchema } = await import(platform('queries/test/pg/world.ts'));
  const { adminContext } = await import(platform('runs/src/testing.ts'));
  const { grantMembership, createIdentityService } = await import(platform('identity/src/index.ts'));
  const { TestIdp } = await import(platform('identity/src/testing.ts'));
  const { createSearchService } = await import(platform('search/src/index.ts'));
  const { publishPolicy } = await import(platform('policy/src/index.ts'));
  const { buildApp, modules } = await import(platform('api/src/index.ts'));
  const { createOntologyService } = await import(platform('ontology/src/index.ts'));
  const { createActionsService } = await import(platform('actions/src/index.ts'));
  // Metastore administrator = `admin` group in the standard workspace (ruled tags require).
  process.env.DATACUBE_DEFAULT_WORKSPACE = WS;

  world = await buildWorld();
  world.clock.current = new Date();
  const policy = { versionKey: world.policyKey, now: () => world.clock.current };
  const ontology = createOntologyService({ cursorKey: randomBytes(32), policy, catalog: world.catalog });
  const actions = createActionsService({ ontology, policy });
  dataset = await world.dataset(A, 'PedidosE4', ordersSchema);
  await world.app.withTenant(A, async (s: unknown) => {
    const admin = adminContext(A, WS);
    // ana manages workspace (groups `admin` and `admins`) and models ontology.
    await grantMembership(s, admin, { workspaceId: WS, subjectId: 'ana', subjectKind: 'human', groups: ['analysts', 'admins', 'admin', 'modelers'] });
    await publishPolicy(s, admin, { policyId: 'modelers-types', workspaceId: WS, subject: { kind: 'group', id: 'modelers' }, resource: { kind: 'object-type' }, operations: ['create', 'read', 'write'], allowedColumns: [] });
    await publishPolicy(s, admin, { policyId: 'admins-catalog', workspaceId: WS, subject: { kind: 'group', id: 'admins' }, resource: { kind: 'catalog', id: 'workspace' }, operations: ['read', 'write', 'apply_tag', 'use_catalog'], allowedColumns: [] });
    await publishPolicy(s, admin, { policyId: 'modelers-functions', workspaceId: WS, subject: { kind: 'group', id: 'modelers' }, resource: { kind: 'function' }, operations: ['create', 'read', 'write', 'execute', 'publish'], allowedColumns: [] });
    await world.catalog.ensureDefaultNamespaces(s, WS, { principal: admin.actor, requestId: 'e4-namespaces' });
  });
  await world.allow(A, [{ id: dataset.id, columns: ['id', 'region', 'amount'] }]);

  idp = await TestIdp.start();
  fastify = buildApp({
    modules,
    context: {
      readiness: [], db: world.app, runs: world.runs.runs,
      security: { identity: createIdentityService({ config: idp.config() }), search: createSearchService({ cursorKey: randomBytes(32), policyVersionKey: world.policyKey }), policy, catalog: world.catalog, ontology, actions },
    },
    onError: (error: unknown) => { console.error('API unexpected error:', error); world.unexpectedErrors = [...(world.unexpectedErrors ?? []), error]; },
  });
  await fastify.ready();
  await fastify.listen({ port: 0, host: '127.0.0.1' });
  baseUrl = `http://127.0.0.1:${(fastify.server.address() as { port: number }).port}`;

  // Token personnel issued by the human trial session, written in all families.
  const human = await idp.token({ sub: 'ana', tenant: A, workspace: WS, scope: 'datacube.read' });
  const minted = await fastify.inject({
    method: 'POST', url: '/v1/access-tokens', headers: { authorization: `Bearer ${human}`, 'idempotency-key': randomUUID() },
    payload: { name: 'e2e E4', expiresAt: new Date(Date.now() + 3_600_000).toISOString(), scopes: families.map(family => ({ family, access: 'write' })) },
  });
  assert.equal(minted.statusCode, 201, minted.body);
  pat = minted.json().secret;
  w = new WorkspaceClient({ host: baseUrl, token: pat, env: {} });
});

after(async () => {
  try {
    if (fastify) await fastify.close();
    if (idp) await idp.stop();
    if (world) await world.close();
    assert.deepEqual(world?.unexpectedErrors ?? [], [], 'API recorded unexpected errors');
  } finally {
    removeContainer();
  }
});

test('ontology: groups of types by SDK and CLI, functions, runtimes and action lists', async () => {
  const created = await w.objectTypeGroups.create({ name: 'Vendas E4', description: 'grupo criado pelo SDK' } as never);
  assert.equal(created.name, 'Vendas E4');
  assert.equal((await w.objectTypeGroups.get(created.ref.id)).description, 'grupo criado pelo SDK');
  const viaCli = await json(['object-type-groups', 'create', '--json', '{"name":"Clientes E4","description":"pela CLI"}']);
  const listed = await json(['object-type-groups', 'list']);
  assert.deepEqual(listed.map((g: { name: string }) => g.name).sort(), ['Clientes E4', 'Vendas E4']);
  assert.equal((await json(['object-type-groups', 'get', viaCli.ref.id])).name, 'Clientes E4');

  const fn = await w.ontologyFunctions.create({ apiName: 'totalPedidos', displayName: 'Total de pedidos', language: 'typescript' } as never);
  assert.equal(fn.revision, 1);
  assert.equal((await w.ontologyFunctions.get(fn.id)).apiName, 'totalPedidos');
  assert.ok((await collect(w.ontologyFunctions.list())).some(f => f.id === fn.id));
  assert.ok((await json(['ontology-functions', 'list'])).some((f: { id: string }) => f.id === fn.id));
  assert.deepEqual(await collect(w.ontologyFunctions.listVersions(fn.id)), []);

  assert.ok(Array.isArray(await collect(w.runtimes.list())));
  assert.deepEqual(await collect(w.objectTypes.list()), []);
  assert.deepEqual(await json(['action-definitions', 'list']), []);
  assert.deepEqual(await json(['action-proposals', 'list']), []);
  assert.deepEqual(await json(['approvals', 'list']), []);
  assert.deepEqual(await json(['analyses', 'list']), []);
});

test('Token border: approve proposal still refused (403) by SDK', async () => {
  await assert.rejects(() => w.apiClient.do('POST', '/v1/action-proposals/qualquer/approval', { body: { decision: 'approve' }, etag: '"1"' }), PermissionDenied);
});

test('collaboration: comments, presence and versions of a saved query', async () => {
  const query = await w.queries.create({ queryId: 'vendas-e4', sql: `SELECT id, region FROM "${dataset.id}"`, dialect: 'duckdb', parameters: null, datasets: [dataset.snapshot.resource] } as never);
  const id = query.ref.id;
  const thread = await w.comments.createThread('query', id, { text: 'esse filtro está certo?' });
  assert.equal(thread.state, 'open');
  const replied = await json(['comments', 'reply', 'query', id, thread.id, 'sim, conferi']);
  assert.equal(replied.comments.length, 2);
  const mine = replied.comments[1].id;
  assert.equal((await w.comments.editComment('query', id, thread.id, mine, 'sim, conferi duas vezes')).comments[1].text, 'sim, conferi duas vezes');
  assert.equal((await json(['comments', 'resolve', 'query', id, thread.id])).state, 'resolved');
  assert.equal((await w.comments.reopen('query', id, thread.id)).state, 'open');
  assert.equal((await collect(w.comments.listThreads('query', id))).length, 1);
  await w.comments.deleteComment('query', id, thread.id, mine);

  const presence = await w.presence.heartbeat('query', id);
  assert.ok(presence.items.length >= 1);
  assert.ok((await json(['presence', 'list', 'query', id])).items.length >= 1);

  const v2 = await w.queries.update(id, { sql: `SELECT region FROM "${dataset.id}"`, dialect: 'duckdb', parameters: null, datasets: [dataset.snapshot.resource] } as never);
  const versions = await json(['queries', 'list-versions', id]);
  assert.ok(versions.length >= 2);
  const first = versions.find((v: { ref: { version: string } }) => v.ref.version !== v2.ref.version).ref.version;
  assert.equal((await w.queries.getVersion(id, first)).sql, query.sql);
  const restored = await w.queries.restoreVersion(id, first);
  assert.equal(restored.sql, query.sql);
});

test('governance: governed tags, catalog tags and certification, preferences, quality and classification', async () => {
  const tag = await w.governedTags.create({ key: 'dominio_e4', description: 'domínio de negócio', allowedValues: ['vendas', 'financas'] });
  assert.equal((await w.governedTags.get(tag.id)).key, 'dominio_e4');
  const changed = await w.governedTags.update(tag.id, { key: 'dominio_e4', description: 'domínio', allowedValues: ['vendas', 'financas', 'rh'] });
  assert.deepEqual(changed.allowedValues, ['vendas', 'financas', 'rh']);
  assert.ok((await json(['governed-tags', 'list'])).some((t: { id: string }) => t.id === tag.id));

  const tagged = await w.tags.set('catalog', 'workspace', [{ key: 'dominio_e4', value: 'vendas' }]);
  assert.deepEqual(tagged.tags.map(t => `${t.key}=${t.value}`), ['dominio_e4=vendas']);
  const viaCli = await json(['tags', 'get', 'catalog', 'workspace']);
  assert.equal(viaCli.tags[0].key, 'dominio_e4');
  assert.ok((await w.tags.listKeys()).some(k => k.key === 'dominio_e4'));
  await w.tags.set('catalog', 'workspace', []);
  await w.governedTags.delete(tag.id);

  const cert = await json(['certification', 'set', 'catalog', 'workspace', 'certified']);
  assert.equal(cert.certification, 'certified');
  assert.equal((await w.certification.get('catalog', 'workspace')).certification, 'certified');
  assert.equal((await w.certification.set('catalog', 'workspace', null)).certification, null);

  const prefs = await w.preferences.get();
  const { subjectId: _s, revision: _r, ...rest } = prefs as unknown as Record<string, unknown>;
  const updated = await w.preferences.update({ ...rest, theme: 'dark' } as never);
  assert.equal(updated.theme, 'dark');
  assert.equal((await json(['preferences', 'get'])).theme, 'dark');

  assert.ok(typeof (await w.dataQuality.overview()) === 'object');
  assert.ok(Array.isArray(await w.dataQuality.listIncidents()));
  assert.ok(Array.isArray(await json(['data-classification', 'list-catalogs'])));
  assert.ok(Array.isArray(await w.tagAutomations.list()));
  assert.ok(Array.isArray(await w.groupNesting.list()));
});
