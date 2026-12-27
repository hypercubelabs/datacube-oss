// Front GOV (DAT-248): what Discover, Manage Discover and screens using domains send and read matches with the v1 contract.
// Domains, sections, pages, permissions, search, Compute for scans, column tree filter and Dry run tag automations.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
const require = createRequire(new URL('../../contracts/package.json', import.meta.url));
const Ajv2020 = require('ajv/dist/2020.js');
const addFormats = require('ajv-formats');
const schema = JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
const openapi = JSON.parse(readFileSync(new URL('../../contracts/v1/openapi.json', import.meta.url), 'utf8'));
const fixtures = JSON.parse(readFileSync(new URL('../../contracts/fixtures/valid.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({strict: false, allErrors: true});
addFormats(ajv);
ajv.addSchema(schema, 'datacube');
const valid = (name, body) => { const fn = ajv.getSchema('datacube#/$defs/' + name); assert.ok(fn(body), name + ': ' + JSON.stringify(fn.errors)); };
const copy = name => structuredClone(fixtures[name]);

// Fake server: responds by the way and guard each call (path, method, headers and body).
const sent = [];
let routes = [];
const answer = (match, reply) => routes.push({match, reply});
globalThis.window = {addEventListener() {}, dispatchEvent() {}, location: {hash: ''}};
globalThis.fetch = async (path, init = {}) => {
  if (path === '/auth/state') return {ok: true, status: 200, headers: new Headers(), json: async () => ({authenticated: false, setupRequired: false, recoveryRequired: false, csrfToken: 'c'.repeat(40)})};
  const method = init.method || 'GET', call = {path, method, headers: new Headers(init.headers), body: init.body ? JSON.parse(init.body) : undefined};
  sent.push(call);
  const route = routes.find(r => r.match(path, method));
  assert.ok(route, `unresponsive call: ${method} ${path}`);
  const {status = 200, body, etag} = route.reply(call);
  return {ok: status < 400, status, headers: new Headers(etag ? {etag} : {}), json: async () => body};
};
await (await import('../src/real/auth.js')).initializeAuth();
const last = (method, prefix) => sent.findLast(c => c.method === method && c.path.startsWith(prefix));
const reset = () => { sent.length = 0; routes = []; };

test('contract: the routes of Manage Discover, Compute for scans and Dry run exist', () => {
  for (const [path, methods] of [['/v1/discover/domains', ['get', 'post']], ['/v1/discover/domains/{id}', ['get', 'put']], ['/v1/discover/domains/{id}/trash', ['post']], ['/v1/discover/domains/{id}/restore', ['post']], ['/v1/discover/settings', ['get', 'put']], ['/v1/discover/pages', ['get', 'post']], ['/v1/discover/pages/{id}', ['get', 'put']], ['/v1/discover/pages/{id}/trash', ['post']], ['/v1/data-classification/settings', ['get', 'put']], ['/v1/tag-automations:dry-run', ['post']]])
    for (const method of methods) assert.ok(openapi.paths[path]?.[method], `${method.toUpperCase()} ${path}`);
  const kinds = openapi.paths['/v1/permissions/{kind}/{id}'].get.parameters.find(p => p.name === 'kind').schema.enum;
  assert.ok(kinds.includes('discover'));
});

test('domains (GOV-03): list with count, creation, editing, trash and restoration with contract bodies', async () => {
  reset();
  const item = copy('DiscoverDomainItem');
  answer((p, m) => m === 'GET' && p.startsWith('/v1/discover/domains'), () => ({body: {items: [item], canManage: true}}));
  answer((p, m) => m === 'GET' && p === '/v1/discover', () => ({body: {assets: [], domains: [{...copy('DiscoverDomain'), id: item.id, assetCount: 3}]}}));
  answer((p, m) => m === 'POST' && p === '/v1/discover/domains', () => ({status: 201, body: item, etag: '"1"'}));
  answer((p, m) => m === 'PUT' && p.startsWith('/v1/discover/domains/'), () => ({body: {...item, revision: 2}, etag: '"2"'}));
  answer((p, m) => m === 'POST' && /\/(trash|restore)$/.test(p), call => ({body: {...item, deletedAt: call.path.endsWith('/trash') ? '2026-11-02T00:00:00.000Z' : null, revision: 3}}));
  const {discoverApi, domainBody} = await import('../src/services/discover-api.js');
  const [domain] = await discoverApi.listDomains({signal: new AbortController().signal});
  assert.equal(domain.name, 'Finance'); assert.equal(domain.tag, 'Finance'); assert.equal(domain.assetCount, 3); assert.equal(domain.derived, false);
  const draft = {name: '  Finance ', source: 'new', subtitle: 'Receitas', description: 'Contas', descriptionDoc: null, icon: '', color: 'textSecondary', technicalContacts: [{kind: 'human', id: 'ana', displayName: 'Ana'}], businessContacts: []};
  valid('DiscoverDomainRequest', domainBody(draft)); assert.equal(domainBody(draft).name, 'Finance'); assert.deepEqual(domainBody(draft).technicalContacts, [{kind: 'human', id: 'ana'}]);
  await discoverApi.saveDomain(draft);
  const post = last('POST', '/v1/discover/domains');
  valid('DiscoverDomainRequest', post.body); assert.ok(post.headers.get('idempotency-key'));
  await discoverApi.saveDomain({...draft, source: 'existing', revision: 1}, {id: item.id});
  const put = last('PUT', '/v1/discover/domains/');
  assert.equal(put.path, `/v1/discover/domains/${item.id}`); assert.equal(put.headers.get('if-match'), '"1"'); valid('DiscoverDomainRequest', put.body); assert.equal(put.body.source, 'existing');
  await discoverApi.trashDomain({id: item.id, revision: 2});
  assert.equal(last('POST', '/v1/discover/domains/').path, `/v1/discover/domains/${item.id}/trash`); assert.equal(last('POST', '/v1/discover/domains/').headers.get('if-match'), '"2"');
  await discoverApi.restoreDomain({id: item.id, revision: 3});
  assert.equal(last('POST', '/v1/discover/domains/').path, `/v1/discover/domains/${item.id}/restore`);
  await discoverApi.listDomains({includeDeleted: true, signal: new AbortController().signal});
  assert.ok(sent.some(c => c.path === '/v1/discover/domains?includeDeleted=true'));
});

test('sections (GOV-04): Save draft and Publisher send the six sections with If-Match of the read review', async () => {
  reset();
  const sections = ['localDomains', 'domains', 'certified', 'pages', 'popular', 'assets'].map(id => ({id, hidden: false}));
  let revision = 0;
  answer((p, m) => m === 'GET' && p === '/v1/discover/settings', () => ({body: {draftSections: sections, publishedSections: sections, revision, updatedAt: null, canManage: true}}));
  answer((p, m) => m === 'PUT' && p === '/v1/discover/settings', call => ({body: {draftSections: call.body.draftSections, publishedSections: call.body.publish ? call.body.draftSections : sections, revision: ++revision, updatedAt: '2026-11-02T00:00:00.000Z', canManage: true}}));
  const {discoverApi} = await import('../src/services/discover-api.js');
  const settings = await discoverApi.getSettings();
  assert.equal(settings.draftSections.length, 6);
  await discoverApi.saveSettings({draftSections: [...sections.slice(0, 5), {id: 'assets', hidden: true}]});
  let put = last('PUT', '/v1/discover/settings');
  valid('DiscoverSettingsRequest', put.body); assert.equal(put.headers.get('if-match'), '"0"'); assert.equal(put.body.publish, false); assert.ok(put.headers.get('idempotency-key'));
  await discoverApi.saveSettings({draftSections: sections, publish: true});
  put = last('PUT', '/v1/discover/settings');
  valid('DiscoverSettingsRequest', put.body); assert.equal(put.headers.get('if-match'), '"1"'); assert.equal(put.body.publish, true);
});

test('pages (GOV-07): create, edit, read and delete with contract bodies; search for the Pages chip', async () => {
  reset();
  const page = copy('DiscoverKnowledgePage');
  answer((p, m) => m === 'GET' && p.startsWith('/v1/discover/pages/'), () => ({body: page, etag: '"1"'}));
  answer((p, m) => m === 'GET' && p.startsWith('/v1/discover/pages'), () => ({body: {items: [page], canManage: true}}));
  answer((p, m) => m === 'POST' && p === '/v1/discover/pages', () => ({status: 201, body: page}));
  answer((p, m) => m === 'PUT' && p.startsWith('/v1/discover/pages/'), () => ({body: {...page, revision: 2}}));
  answer((p, m) => m === 'POST' && p.endsWith('/trash'), () => ({body: {...page, deletedAt: '2026-11-02T00:00:00.000Z', revision: 3}}));
  const {discoverApi, pageBody} = await import('../src/services/discover-api.js');
  const draft = {title: ' Como achar dados ', subtitle: '', content: 'Comece pelo domínio Sales.', contentDoc: null, domainId: 'dom-1'};
  valid('DiscoverKnowledgePageRequest', pageBody(draft)); valid('DiscoverKnowledgePageRequest', pageBody({...draft, domainId: ''}));
  await discoverApi.savePage(draft);
  valid('DiscoverKnowledgePageRequest', last('POST', '/v1/discover/pages').body); assert.ok(last('POST', '/v1/discover/pages').headers.get('idempotency-key'));
  await discoverApi.savePage({...draft, revision: 1}, {id: page.id});
  assert.equal(last('PUT', '/v1/discover/pages/').headers.get('if-match'), '"1"');
  assert.equal((await discoverApi.getPage(page.id)).title, page.title);
  valid('DiscoverKnowledgePageRequest', pageBody({...draft, state: 'DRAFT'})); assert.equal(pageBody(draft).state, undefined);
  answer((p, m) => m === 'POST' && /\/(publish|unpublish)$/.test(p), call => ({body: {...page, state: call.path.endsWith('/publish') ? 'PUBLISHED' : 'DRAFT', revision: 3}}));
  assert.equal((await discoverApi.setPageState({id: page.id, revision: 2}, true)).state, 'PUBLISHED');
  assert.equal(last('POST', '/v1/discover/pages/').path, `/v1/discover/pages/${page.id}/publish`); assert.equal(last('POST', '/v1/discover/pages/').headers.get('if-match'), '"2"');
  await discoverApi.setPageState({id: page.id, revision: 3}, false); assert.ok(last('POST', '/v1/discover/pages/').path.endsWith('/unpublish'));
  await discoverApi.trashPage({id: page.id, revision: 2});
  assert.equal(last('POST', '/v1/discover/pages/').path, `/v1/discover/pages/${page.id}/trash`); assert.equal(last('POST', '/v1/discover/pages/').headers.get('if-match'), '"2"');
  const found = await discoverApi.search({types: ['Pages'], query: 'vendas', domain: 'dom-1'});
  assert.equal(found.total, 1); assert.equal(found.assets[0].type, 'Page'); assert.equal(found.assets[0].href, '#/discover?view=page&id=page-1');
  assert.equal(last('GET', '/v1/discover/pages').path, '/v1/discover/pages?q=vendas&domain=dom-1');
});

test('search (GOV-01, GOV-06): types, owner, certification, domain and location have seen GET /v1/search parameters', async () => {
  reset();
  answer((p, m) => m === 'GET' && p.startsWith('/v1/search?'), () => ({body: {items: [], nextCursor: null}}));
  const {discoverApi, discoverKinds, supportsDiscoverType} = await import('../src/services/discover-api.js');
  assert.deepEqual(discoverKinds(['Tables', 'Tess Agents', 'Apps', 'Visual data prep']), {types: ['Table', 'Tess Agent', 'Visual data prep'], kinds: ['hosted_app']});
  assert.deepEqual(discoverKinds(['Connections', 'Migration Projects', 'constructor']), {types: ['Migration Project'], kinds: []});
  assert.equal(supportsDiscoverType('Connections'), false);
  assert.equal(supportsDiscoverType('Pages'), true);
  await discoverApi.search({types: ['Tables', 'Tess Agents', 'Apps'], query: 'orders', certified: true, domain: 'dom-1', domains: [{id: 'dom-1', name: 'Finance'}], locationLabel: 'main.sales'});
  const params = new URLSearchParams(last('GET', '/v1/search?').path.split('?')[1]);
  assert.equal(params.get('q'), 'orders'); assert.deepEqual(params.get('types').split(',').sort(), ['hosted_app', 'table', 'tess_agent']);
  assert.equal(params.get('certification'), 'certified'); assert.equal(params.get('domain'), 'Finance'); assert.equal(params.get('location'), 'main.sales');
  await discoverApi.search({certified: true, deprecated: true});
  assert.deepEqual(sent.filter(c => c.path.startsWith('/v1/search?')).slice(-2).map(c => new URLSearchParams(c.path.split('?')[1]).get('certification')), ['certified', 'deprecated']);
  await discoverApi.search({scope: 'all', query: 'x'});
  assert.equal(new URLSearchParams(last('GET', '/v1/search?').path.split('?')[1]).get('scope'), 'all');
  await discoverApi.search({scope: 'current', query: 'x'});
  assert.equal(new URLSearchParams(last('GET', '/v1/search?').path.split('?')[1]).get('scope'), 'current');
  await assert.rejects(discoverApi.search({scope: 'other'}));
});

test('Manage Discover (GOV-05): /v1/permissions/discover/page permissions with the body of the contract', async () => {
  reset();
  const grant = {...copy('PermissionGrant'), policyId: 'pol-1', level: 'manage', operations: ['read', 'write', 'grant']};
  answer((p, m) => m === 'GET' && p === '/v1/permissions/discover/page', () => ({body: {grants: [grant]}, etag: '"4"'}));
  answer((p, m) => m === 'PUT' && p === '/v1/permissions/discover/page', () => ({body: {grants: []}, etag: '"5"'}));
  answer((p, m) => m === 'GET' && p === '/v1/principals', () => ({body: {items: [{kind: 'human', id: 'bob', displayName: 'Bob'}, {kind: 'group', id: 'admins', displayName: 'admins'}], truncated: false}}));
  const {discoverPermissions} = await import('../src/services/discover-permissions.js');
  const current = await discoverPermissions.get();
  assert.equal(current.canManage, true); assert.equal(current.rows[0].principalId, 'human:ana'); assert.equal(current.rows[0].role, 'Manage Discover');
  const people = await discoverPermissions.principals();
  assert.deepEqual(people.map(p => p.id), ['human:bob', 'group:admins']);
  await discoverPermissions.grant(people[0].principal);
  let put = last('PUT', '/v1/permissions/discover/page');
  valid('PermissionsRequest', put.body); assert.equal(put.headers.get('if-match'), '"4"'); assert.deepEqual(put.body, {changes: [{principal: {kind: 'human', id: 'bob'}, level: 'manage'}]});
  await discoverPermissions.revoke(current.rows[0]);
  put = last('PUT', '/v1/permissions/discover/page');
  valid('PermissionsRequest', put.body); assert.deepEqual(put.body, {changes: [{principal: {kind: 'human', id: 'ana'}, level: null, policyId: 'pol-1'}]});
  routes.unshift({match: (p, m) => m === 'GET' && p === '/v1/permissions/discover/page', reply: () => ({status: 404, body: {error: 'not_found'}})});
  assert.deepEqual(await discoverPermissions.get(), {rows: [], canManage: false});
});

test('one item domain: same server rule (domain tag or domain:Nome) for Discover, Catalog and Dashboards', async () => {
  reset();
  answer((p, m) => m === 'GET' && p === '/v1/discover/domains', () => ({body: copy('DiscoverDomainPage')}));
  const {domainMatchesTags, discoverDomains} = await import('../src/services/discover-domains.js');
  const finance = {id: 'dom-1', name: 'Finance', tagKey: 'Finance'};
  assert.equal(domainMatchesTags(finance, ['Finance']), true);
  assert.equal(domainMatchesTags(finance, ['Finance:receitas']), true);
  assert.equal(domainMatchesTags(finance, [{key: 'Finance', value: null}]), true);
  assert.equal(domainMatchesTags(finance, ['domain:finance']), true);
  assert.equal(domainMatchesTags(finance, ['domain=Finance']), true);
  assert.equal(domainMatchesTags(finance, [{key: 'domain', value: 'Finance'}]), true);
  assert.equal(domainMatchesTags(finance, ['domain:Sales', 'finance_old', 'pii']), false);
  assert.deepEqual(await discoverDomains.list(), [{id: 'dom-1', name: 'Finance', tagKey: 'Finance'}]);
  // Dashboards: options are only the Manage Discover domains; home filter by domain tag or domain:Nome.
  const {dashboardDomains, visibleDashboards, emptyFilters} = await import('../src/services/dashboard-list.js');
  const domainOptions = [finance, {id: 'dom-2', name: 'Ops', tagKey: 'operations'}];
  const items = [{id: 'a', name: 'A', tags: ['Finance']}, {id: 'b', name: 'B', tags: ['domain:Ops']}, {id: 'c', name: 'C', tags: ['operations:core']}, {id: 'd', name: 'D', tags: ['domain:Sales']}];
  assert.deepEqual(dashboardDomains({domainOptions, items}).map(d => d.name), ['Finance', 'Ops'], 'domain:Sales of a dashboard does not become an option');
  const shown = domains => visibleDashboards({items, domainOptions, filters: {...emptyFilters(), domains}}).map(i => i.id);
  assert.deepEqual(shown(['Finance']), ['a']); assert.deepEqual(shown(['Ops']), ['b', 'c']); assert.deepEqual(shown(['Finance', 'Ops']), ['a', 'b', 'c']);
});

test('Compute for scans (GOV-08): GET and PUT /v1/data-classification/settings with If-Match', async () => {
  reset();
  const settings = copy('DataClassificationSettings');
  answer((p, m) => m === 'GET' && p === '/v1/data-classification/settings', () => ({body: settings, etag: '"1"'}));
  answer((p, m) => m === 'PUT' && p === '/v1/data-classification/settings', call => ({body: {...settings, computePoolId: call.body.computePoolId, computePoolName: null, revision: 2}}));
  const {dataClassificationApi} = await import('../src/services/data-classification-api.js');
  assert.equal((await dataClassificationApi.settings()).computePoolName, 'Starter Warehouse');
  await dataClassificationApi.saveSettings('', 1);
  const put = last('PUT', '/v1/data-classification/settings');
  valid('DataClassificationSettingsRequest', put.body); assert.deepEqual(put.body, {computePoolId: null}); assert.equal(put.headers.get('if-match'), '"1"'); assert.ok(put.headers.get('idempotency-key'));
  await dataClassificationApi.saveSettings('pool-scan', 2);
  assert.deepEqual(last('PUT', '/v1/data-classification/settings').body, {computePoolId: 'pool-scan'});
});

test('Column tree filter (GOV-09): each combination becomes a search for tables with the facets of the Catalog', async () => {
  const {treeFilterQueries, treeFilterCount} = await import('../src/services/data-classification-api.js');
  const filter = {tags: ['pii', 'class.email:x'], domains: ['Finance'], locations: ['main', 'lake.raw'], certification: ['certified']};
  assert.equal(treeFilterCount(filter), 6); assert.equal(treeFilterCount(null), 0);
  const queries = treeFilterQueries(filter).map(q => new URLSearchParams(q));
  assert.equal(queries.length, 2);
  for (const q of queries) { assert.equal(q.get('types'), 'table'); assert.deepEqual(q.getAll('tag'), ['pii', 'class.email:x']); assert.equal(q.get('domain'), 'Finance'); assert.equal(q.get('certification'), 'certified'); }
  assert.deepEqual(queries.map(q => q.get('location')), ['main', 'lake.raw']);
  const plain = new URLSearchParams(treeFilterQueries({tags: [], domains: [], locations: [], certification: []})[0]);
  assert.equal(plain.get('types'), 'table'); assert.equal(plain.get('domain'), null); assert.equal(plain.get('location'), null);
});

test('Dry run (GOV-10): POST /v1/tag-automations:dry-run with the body of creation; nothing is recorded', async () => {
  reset();
  answer((p, m) => m === 'POST' && p === '/v1/tag-automations:dry-run', () => ({body: copy('TagAutomationDryRun')}));
  const {automations} = await import('../src/services/governance-api.js');
  const body = copy('TagAutomationRequest');
  const result = await automations.dryRun(body);
  const post = last('POST', '/v1/tag-automations:dry-run');
  valid('TagAutomationRequest', post.body); assert.deepEqual(post.body, body);
  assert.equal(result.assetsTargeted, 1); assert.equal(result.assetsChanged, 1); assert.equal(result.truncated, false);
  assert.deepEqual(result.items[0], {kind: 'dataset', id: 'ds-1', name: 'clientes', schema: 'default', add: [{key: 'pii', value: 'email'}], remove: []});
  assert.equal(sent.filter(c => c.method !== 'GET' && c.path !== '/v1/tag-automations:dry-run').length, 0, 'only simulation');
});
