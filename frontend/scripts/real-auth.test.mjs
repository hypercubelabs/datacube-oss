// Network doubles are confined to this boundary test; production never substitutes identity.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {initializeAuth, csrfToken, clearAuth, authMutation, takeSetupTicket} from '../src/real/auth.js';
import {request} from '../src/real/api.js';
const csrf = 'c'.repeat(43);
const state = {authenticated:true,setupRequired:false,recoveryRequired:false,csrfToken:csrf,profile:{email:'account@datacube.invalid'}};

test('BFF session uses cookies and CSRF, never browser bearer tokens', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => { calls.push({url,options}); return new Response(JSON.stringify(url === '/auth/state' ? state : {ok:true}), {status:200}); });
  assert.equal((await initializeAuth()).authenticated, true);
  await authMutation('/auth/logout');
  await request('/v1/queries', {method:'POST', body:{query:'example'}, key:'test-key', etag:'"v1"'});
  assert.equal(calls[0].url, '/auth/state');
  for (const {options} of calls) {
    assert.equal(options.credentials, 'same-origin');
    assert.equal(options.cache, 'no-store');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers?.Authorization, undefined);
  }
  assert.equal(calls[1].options.headers['X-Datacube-CSRF'],csrf);
  assert.equal(calls[2].options.headers['X-Datacube-CSRF'],csrf);
  assert.equal(calls[2].options.headers['Idempotency-Key'],'test-key');
  assert.equal(calls[2].options.headers['If-Match'],'"v1"');
  await authMutation('/auth/setup/account', {email:'account@datacube.invalid',password:'test-only-password'});
  assert.equal(calls[3].url,'/auth/setup/account');
  assert.equal(calls[3].options.headers['X-Datacube-CSRF'],csrf);
  clearAuth();
  await assert.rejects(authMutation('/auth/logout'));
  assert.equal(calls.length,4);
});

test('failed or malformed session refresh clears previous credential and fails closed', async t => {
  t.mock.method(globalThis,'fetch',async () => new Response(JSON.stringify(state)));
  await initializeAuth();
  globalThis.fetch = async () => new Response(JSON.stringify({...state,csrfToken:'bad'}));
  await assert.rejects(initializeAuth());
  assert.throws(csrfToken);
  globalThis.fetch = async () => new Response(JSON.stringify({...state,profile:undefined}));
  await assert.rejects(initializeAuth());
  assert.throws(csrfToken);
  globalThis.fetch = async () => new Response('',{status:503});
  await assert.rejects(initializeAuth());
  await assert.rejects(authMutation('/auth/other'));
});

test('authentication refusal keeps safe HTTP status for fresh sign-in without reflecting upstream content', async t => {
  t.mock.method(globalThis,'fetch',async () => new Response(JSON.stringify(state)));
  await initializeAuth();
  globalThis.fetch = async () => new Response(JSON.stringify({error:'unauthenticated',detail:'upstream-private-detail'}), {status:401});
  await assert.rejects(authMutation('/auth/recovery/enroll',{replace:true}), error => error.status === 401 && !error.message.includes('upstream-private-detail'));
});

test('installation ticket is removed from URL before validation and consumed once', t => {
  const location = {hash:'#setup='+'s'.repeat(43), pathname:'/auth/setup'};
  const oldLocation = Object.getOwnPropertyDescriptor(globalThis,'location'), oldHistory = Object.getOwnPropertyDescriptor(globalThis,'history');
  t.after(() => { for (const [key,descriptor] of [['location',oldLocation],['history',oldHistory]]) { if (descriptor) Object.defineProperty(globalThis,key,descriptor); else delete globalThis[key]; } });
  Object.defineProperty(globalThis,'location',{configurable:true,value:location});
  const replacements=[];
  Object.defineProperty(globalThis,'history',{configurable:true,value:{replaceState:(_state,_unused,url)=>{replacements.push(url);location.hash='';}}});
  assert.equal(takeSetupTicket(),'s'.repeat(43));
  assert.deepEqual(replacements,['/auth/setup']);
  assert.equal(takeSetupTicket(),null);
  location.hash='#setup=bad';
  assert.throws(takeSetupTicket);
  assert.equal(location.hash,'');
});

test('authentication gate statically imports no prototype state; the product loads only after a valid session', () => {
  const visited = new Set();
  const sourceRoot = new URL('../src/', import.meta.url).href;
  // Services that the gate uses before the session: only mount requests to the server. The rest of services/ arrives after the login.
  const services = new Set(['tess-account.js', 'mfa-bodies.js', 'console-api.js', 'console-bodies.js']);
  // Who reads the browser before the session: the language of the entry, the new attempt to load, the request of CLI and cleaning in the workspace exchange.
  const storage = new Set(['core/start-locale.js', 'real/main.js', 'real/cli-login.js', 'shell/workspace-switcher.js']);
  function visit(url) {
    if (visited.has(url.href)) return;
    visited.add(url.href);
    assert.ok(url.href.startsWith(sourceRoot), 'módulo fora de src: ' + url.href);
    const file = url.href.slice(sourceRoot.length);
    assert.doesNotMatch('/' + file, /\/(?:data|demo)\/|\/core\/(?:store|theme|editor-state)\.js|\/shell\/layout\.js/);
    if (file.startsWith('services/')) assert.ok(services.has(file.slice(9)), 'o portão carrega ' + file + ' antes da sessão');
    const source = readFileSync(url, 'utf8');
    if (!storage.has(file)) assert.doesNotMatch(source, /localStorage|sessionStorage/, file);
    assert.doesNotMatch(source, /databricks\.local|demoTransport/, file);
    for (const match of source.matchAll(/import\s+(?:[^;]*?from\s+)?['"]([^'"]+\.js)['"]/g)) visit(new URL(match[1], url));
  }
  // app.js loads the gate after the language phrases; both count as the one that runs before the session.
  visit(new URL('../src/app.js', import.meta.url));
  assert.ok(readFileSync(new URL('../src/app.js', import.meta.url), 'utf8').includes("import('./real/main.js')"));
  visit(new URL('../src/real/main.js', import.meta.url));
  assert.ok([...visited].some(url=>url.endsWith('core/session-info.js')));
  assert.ok(![...visited].some(url=>url.endsWith('product/boot.js')),'the product must be a dynamic import');
  assert.ok(readFileSync(new URL('../src/real/main.js', import.meta.url), 'utf8').includes("await import('../product/boot.js')"));
});
