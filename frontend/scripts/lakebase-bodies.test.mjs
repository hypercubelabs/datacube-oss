// Datacube Database Postgres (DAT-279, CMP-05, SHL-07): what the screens send matches with the contract v1 (LakebaseProject*), the actual routes take
// Idempotency-Key and If-Match, and the screens draw the project of the server without demonstration track, without fixed e-mail and without simulated number.
// What the server does not do yet is turned off with the reason; token and password only appear in the Connect dialog when the person asks to see.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
const require = createRequire(new URL('../../contracts/package.json', import.meta.url));
const Ajv2020 = require('ajv/dist/2020.js');
const addFormats = require('ajv-formats');
const schema = JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({strict: false, allErrors: true});
addFormats(ajv);
ajv.addSchema(schema, 'datacube');
const valid = (name, body) => { const fn = ajv.getSchema('datacube#/$defs/' + name); assert.ok(fn(body), name + ': ' + JSON.stringify(fn.errors)); };

await import('./loader/register.mjs');
(await import('./loader/dom-stub.mjs')).installDom({hash: '#/lakebase'});
const {examples} = await import('../../contracts/src/lakebase.mjs');
const {lakebaseApi, validName, psqlSnippet} = await import('../src/services/lakebase.js');
const {S} = await import('../src/core/store.js');
const {pageLakebase, lbState} = await import('../src/pages/lakebase.js');
const {lakebaseOverlay} = await import('../src/overlays/lakebase.js');
const {enabledRoute, isCreatable} = await import('../src/core/capabilities.js');
const project = (extra = {}) => ({...structuredClone(examples.LakebaseProject), ...extra});
const SECRET = 'segredo-de-teste-' + 'x'.repeat(20);

test('project name by reference rule; valid contract examples', () => {
  for (const bad of ['', '  ', 'Bad Name', '1abc', '-abc', 'a_b', 'x'.repeat(64)]) assert.throws(() => validName(bad), Error, bad);
  assert.equal(validName(' pedidos-app '), 'pedidos-app');
  valid('LakebaseProject', project());
  valid('LakebaseProjectPage', examples.LakebaseProjectPage);
  assert.equal(psqlSnippet(project().connection, 'lb_role'), "psql 'postgresql://lb_role@lakebase.example.invalid:5432/lb_b1f0c2d45e6f4a7b?sslmode=require'");
});

test('real routes: create, suspend, start, Connect, SQL and delete with Idempotency-Key and If-Match', async () => {
  const calls = [];
  globalThis.fetch = async (path, init = {}) => {
    if (path === '/auth/state') return {ok: true, status: 200, json: async () => ({authenticated: false, setupRequired: false, recoveryRequired: false, csrfToken: 'c'.repeat(40)})};
    calls.push({path, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null, key: init.headers?.['Idempotency-Key'] ?? null, etag: init.headers?.['If-Match'] ?? null});
    const method = init.method || 'GET';
    const answer = method === 'DELETE' ? null : path === '/v1/lakebase/projects' && method === 'GET' ? examples.LakebaseProjectPage : path.endsWith('/credentials') ? {...examples.LakebaseCredential, password: SECRET} : path.endsWith('/statements') ? examples.LakebaseStatementResult : project({revision: 2});
    return {ok: true, status: init.method === 'DELETE' ? 204 : 200, json: async () => answer, headers: {get: () => null}};
  };
  await (await import('../src/real/auth.js')).initializeAuth();
  const page = await lakebaseApi.list();
  assert.equal(page.items[0].name, 'pedidos-app');
  await lakebaseApi.create({name: ' novo-projeto ', pgVersion: '18'});
  assert.deepEqual([calls.at(-1).path, calls.at(-1).method, typeof calls.at(-1).key, calls.at(-1).etag], ['/v1/lakebase/projects', 'POST', 'string', null]);
  valid('LakebaseProjectCreateRequest', calls.at(-1).body);
  assert.deepEqual(calls.at(-1).body, {name: 'novo-projeto', pgVersion: '18'});
  const p = project();
  await lakebaseApi.setCompute(p, 'SUSPENDED');
  assert.deepEqual([calls.at(-1).path, calls.at(-1).method, calls.at(-1).etag, typeof calls.at(-1).key], [`/v1/lakebase/projects/${p.id}/suspend`, 'POST', '"1"', 'string']);
  await lakebaseApi.setCompute(p, 'ACTIVE');
  assert.equal(calls.at(-1).path, `/v1/lakebase/projects/${p.id}/start`);
  const credential = await lakebaseApi.credential(p);
  assert.equal(credential.password, SECRET);
  valid('LakebaseCredentialRequest', calls.at(-1).body);
  assert.deepEqual([calls.at(-1).etag, typeof calls.at(-1).key], ['"1"', 'string']);
  await lakebaseApi.run(p, 'SELECT 1');
  valid('LakebaseStatementRequest', calls.at(-1).body);
  await assert.rejects(lakebaseApi.run(p, '   '));
  await lakebaseApi.remove(p);
  assert.deepEqual([calls.at(-1).path, calls.at(-1).method, calls.at(-1).etag, calls.at(-1).body], [`/v1/lakebase/projects/${p.id}`, 'DELETE', '"1"', null]);
  assert.ok(calls.every(c => !c.path.includes(SECRET)), 'secret never in URL');
  const keys = calls.filter(c => c.key).map(c => c.key);
  assert.equal(new Set(keys).size, keys.length, 'each action, a new key');
});

test('screens: server projects, no demo; what does not exist is turned off with the reason', () => {
  assert.equal(enabledRoute('lakebase'), true);
  assert.equal(isCreatable('Datacube Database'), true, 'New › Datacube Database connected');
  const u = lbState();
  Object.assign(u, {status: 'ready', data: structuredClone(examples.LakebaseProjectPage), project: project(), projectStatus: 'ready'});
  const pages = ['', 'projects/' + project().id, 'projects/' + project().id + '/branches', 'projects/' + project().id + '/settings', 'projects/' + project().id + '/branches/production', 'projects/' + project().id + '/branches/production/sql-editor', 'projects/' + project().id + '/branches/production/monitoring'];
  for (const sub of pages) {
    const html = pageLakebase({sub});
    assert.ok(!html.includes('demo-note'), sub);
    assert.ok(!/@gmail|morgan/i.test(html), sub + ': sem e-mail fixo');
    assert.ok(!html.includes('rea-test'), sub);
    for (const tag of html.match(/<(?:button|span)[^>]*aria-disabled="true"[^>]*>/g) || []) assert.match(tag, /title="/, sub + ': desligado sem motivo ' + tag);
  }
  const list = pageLakebase({sub: ''});
  assert.match(list, /pedidos-app/);
  assert.match(list, /data-type="lbCreateProject"(?![^>]*disabled)/, 'create connected with configured server');
  const dashboard = pageLakebase({sub: 'projects/' + project().id});
  assert.match(dashboard, /lb_b1f0c2d45e6f4a7b/);
  assert.match(dashboard, /data-type="lbConnect"/);
  assert.ok(!/ALLOCATED CU|RAM USAGE/.test(dashboard), 'no simulated graph');
  const overview = pageLakebase({sub: 'projects/' + project().id + '/branches/production'});
  assert.match(overview, /data-a="lbComputeMenu"/, 'Suspend/Start for the manager');
  const settings = pageLakebase({sub: 'projects/' + project().id + '/settings'});
  assert.match(settings, /data-type="lbDeleteProject"/);
  const viewer = project({access: {canUse: true, canManage: false}});
  u.project = viewer;
  assert.ok(!pageLakebase({sub: 'projects/' + viewer.id + '/branches/production'}).includes('data-a="lbComputeMenu"'), 'Can use does not suspend');
  assert.match(pageLakebase({sub: 'projects/' + viewer.id + '/branches/production/sql-editor'}), /data-a="lbSqlRun"[^>]*disabled/);
  // No Postgres server: the list says why and create is turned off with motive.
  u.data = {items: [], host: {configured: false, pgVersion: null, message: null}};
  const empty = pageLakebase({sub: ''});
  assert.match(empty, /data-type="lbCreateProject"[^>]*disabled aria-disabled="true" title="[^"]+"/);
  assert.match(empty, /PostgreSQL server/);
});

test('Connect: connection data always; token only when requested and masked until show', () => {
  const u = lbState();
  Object.assign(u, {status: 'ready', data: structuredClone(examples.LakebaseProjectPage), project: project()});
  let html = lakebaseOverlay({type: 'lbConnect', values: {role: 'oauth'}, secret: null});
  assert.match(html, /postgresql:\/\//);
  assert.ok(!html.includes(SECRET));
  const secret = {...examples.LakebaseCredential, password: SECRET};
  html = lakebaseOverlay({type: 'lbConnect', values: {role: 'oauth'}, secret, reveal: false});
  assert.ok(!html.includes(SECRET), 'mascarado');
  assert.match(html, /data-a="lbCopySecret"/);
  html = lakebaseOverlay({type: 'lbConnect', values: {role: 'oauth'}, secret, reveal: true});
  assert.ok(html.includes(SECRET));
  assert.ok(!lakebaseOverlay({type: 'lbConnect', values: {role: 'oauth'}}).includes('value="password"'), 'Nobody asks for the password of the owner, not even with Can manage');
  const del = lakebaseOverlay({type: 'lbDeleteProject', id: project().id, values: {confirm: ''}});
  assert.match(del, /class="lb-btn danger" disabled/);
  assert.match(lakebaseOverlay({type: 'lbDeleteProject', id: project().id, values: {confirm: 'pedidos-app'}}), /class="lb-btn danger" >/);
  const create = lakebaseOverlay({type: 'lbCreateProject', values: {name: '', version: '18'}});
  assert.match(create, /<option value="17"[^>]*disabled title="[^"]*Postgres 18/);
  assert.match(create, /<option value="18" selected/);
  void S;
});
