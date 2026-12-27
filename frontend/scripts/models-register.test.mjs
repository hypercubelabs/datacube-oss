// Models (DAT-248, MLX-11): Register version dialog -- experiment, run and artifact selectors, paging and the reload after the registration.
import test from 'node:test';
import assert from 'node:assert/strict';

// Background timers of the app (polling, refresh) must not keep the test process alive.
const nativeInterval = globalThis.setInterval;
globalThis.setInterval = (...args) => nativeInterval(...args).unref();
await import('./loader/register.mjs');
(await import('./loader/dom-stub.mjs')).installDom({hash: '#/models?id=m1'});
const listeners = {};
document.addEventListener = (type, fn) => { (listeners[type] ??= []).push(fn); };
const {S} = await import('../src/core/store.js');
const live = await import('../src/actions/models-live.js');

const json = body => ({ok: true, status: 200, headers: {get: () => null}, json: async () => body});
const gates = [];
let versions = 1, registered = 0, versionTags = [];
const model = () => ({model: {ref: {id: 'm1'}, name: 'm', location: 'c.s', canEdit: true, revision: 3, aliases: [], tags: [], ownerSubjectId: 'u', createdBy: 'u', createdAt: '2026-01-01T00:00:00Z'}, versions: Array.from({length: versions}, (_, i) => ({number: i + 1, state: 'registered', tags: [], description: ''})), canConfigureDeployment: false, deploymentJob: null, nextVersionsCursor: null});
const experiments = Array.from({length: 30}, (_, i) => ({ref: {id: 'e' + (i + 1)}, name: 'Experiment ' + (i + 1)}));
globalThis.fetch = async (path, options = {}) => {
  const url = new URL(String(path), 'http://x');
  const p = url.pathname;
  if (p === '/auth/state') return json({authenticated: false, setupRequired: false, recoveryRequired: false, csrfToken: 'c'.repeat(40)});
  if (p === '/v1/registered-models/m1') return json(model());
  if (p === '/v1/tracking/experiments') {
    const q = url.searchParams.get('q') || '', cursor = url.searchParams.get('cursor');
    const all = experiments.filter(e => e.name.includes(q));
    const page = cursor ? all.slice(25) : all.slice(0, 25);
    return json({items: page, nextCursor: !cursor && all.length > 25 ? 'next' : null, canCreate: true});
  }
  if (/^\/v1\/tracking\/experiments\/e\d+\/runs$/.test(p)) {
    await new Promise(resolve => gates.push({id: p, resolve}));
    return json({items: [{ref: {id: 'r-' + p.split('/')[4]}, name: 'Run of ' + p.split('/')[4]}], nextCursor: null});
  }
  if (p === '/v1/tracking/runs/r-e2') return json({run: {revision: 7}, artifacts: [{id: 'a1', label: 'model', state: 'available', canRegister: true}]});
  if (p === '/v1/tracking/runs/r-e2/artifacts/a1/register' && options.method === 'POST') { registered++; versions++; return json({}); }
  if (p === '/v1/registered-models/m1/versions/1') return json({ref: {id: 'm1'}, number: 1, state: 'registered', tags: versionTags, description: '', lineage: {experimentId: 'e2', runId: 'r-e2'}, serving: {supported: true, enabled: false}});
  if (p === '/v1/registered-models/m1/versions/1/traces') return json({items: []});
  return {ok: false, status: 404, headers: {get: () => null}, json: async () => ({code: 'not_found'})};
};
await (await import('../src/real/auth.js')).initializeAuth();
const tick = () => new Promise(resolve => setTimeout(resolve, 5));
const click = (action, value) => {
  const el = {tagName: 'BUTTON', dataset: {modelsA: action, ...(value ? {value} : {})}, disabled: false, matches: () => false};
  const event = {target: {closest: s => s === '[data-models-live]' ? {} : s === '[data-models-a]' ? el : null}, preventDefault() {}, stopImmediatePropagation() {}};
  for (const fn of listeners.click) fn(event);
};
const type = (key, value) => {
  const el = {dataset: {modelsIn: key}, value, type: 'text'};
  const event = {target: {...el, closest: s => s === '[data-models-live]' ? {} : null, dataset: el.dataset}, stopImmediatePropagation() {}};
  for (const fn of listeners.input) fn(event);
};
const html = () => live.pageModelsLive();

test('Register version: switching experiments fast keeps the selector locked, then the 26th experiment is found by Load more and the table reloads', async () => {
  S.ui.route = 'models'; S.ui.params = {id: 'm1'};
  await live.loadModels(); await tick();
  assert.match(html(), /data-models-a="registerVersion"/);
  click('registerVersion'); await tick(); await tick();
  assert.match(html(), /Load more/);
  click('registerMore', 'experiment'); await tick(); await tick();
  assert.match(html(), /Experiment 26/);
  // fast switch e1 -> e2: the first request is still pending when the second starts
  type('experiment', 'e1'); await tick();
  type('experiment', 'e2'); await tick();
  assert.equal(gates.length, 2);
  gates[0].resolve(); await tick();
  assert.match(html(), /id="model-run"[^>]*disabled/, 'the run selector stays locked while the newest request is pending');
  gates[1].resolve(); await tick(); await tick();
  assert.doesNotMatch(html(), /id="model-run"[^>]*disabled/);
  assert.match(html(), /Run of e2/);
  type('run', 'r-e2'); await tick(); await tick();
  type('artifact', 'a1'); await tick();
  click('submit'); await tick(); await tick(); await tick();
  assert.equal(registered, 1, html().match(/role="alert"[^<]*<[^>]*>[^<]*/)?.[0] || html().slice(-600));
  assert.match(html(), /Version 2/, 'the versions table was reloaded');
  live.cancelModels();
});

test('Traces tab of a version without serving traces shows an empty state inside the normal layout', async () => {
  S.ui.route = 'models'; S.ui.params = {id: 'm1', version: '1', panel: 'traces'};
  await live.loadModels(); await tick();
  const page = html();
  assert.doesNotMatch(page, /Invalid identifier/);
  assert.match(page, /No traces yet/);
  assert.match(page, /class="amd-catalog"/, 'the Catalog panel stays');
  assert.match(page, /id="model-trace-id"/);
  live.cancelModels();
});

test('Version page: the About panel shows the version tags and its tag button edits the version, not the model', async () => {
  versionTags = [{key: 'stage', value: 'staging'}];
  S.ui.route = 'models'; S.ui.params = {id: 'm1', version: '1'};
  await live.loadModels(); await tick();
  const page = html();
  const tags = page.slice(page.indexOf('<h4>Tags</h4>'));
  assert.match(tags, /stage: staging/);
  assert.match(tags.slice(0, tags.indexOf('<h4>Deployment')), /data-models-a="versionTags"[^>]*data-version="1"|data-version="1"[^>]*data-models-a="versionTags"/);
  assert.doesNotMatch(tags.slice(0, tags.indexOf('<h4>Deployment')), /data-models-a="edit"/);
  versionTags = [];
  live.cancelModels();
});
