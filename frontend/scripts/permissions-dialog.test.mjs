// Common permission dialogue (Grant on ...): combobox keyboard, two-step Esc and limited height.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

// Background timers of the app (polling, refresh) must not keep the test process alive; a failure keeps its exit code.
const nativeInterval = globalThis.setInterval, nativeTimeout = globalThis.setTimeout;
globalThis.setInterval = (...args) => nativeInterval(...args).unref();
globalThis.setTimeout = (...args) => { const timer = nativeTimeout(...args); timer?.unref?.(); return timer; };
await import('./loader/register.mjs');
(await import('./loader/dom-stub.mjs')).installDom({hash: '#/home'});
const {S} = await import('../src/core/store.js');
const {shareDialog} = await import('../src/components/share-dialog.js');
const {PM, shareKeydown} = await import('../src/actions/permissions.js');
const {permissionsApi} = await import('../src/services/permissions-api.js');
permissionsApi.principals = async () => ({items: people, truncated: false});

const people = Array.from({length: 18}, (_, i) => ({kind: i % 3 ? 'human' : 'group', id: `p${i}`, displayName: `Person ${i}`}));
const overlay = (over = {}) => ({type: 'itemShare', mode: 'grant', kind: 'lakebase_project', id: 'proj', name: 'proj', status: 'ready', error: null, saving: false, rowMenu: null,
  perms: {kind: 'lakebase_project', id: 'proj', etag: '"e"', grants: []},
  d: {query: '', selected: [], level: 'view', menu: null, open: true, active: true, results: people, truncated: false, searching: false, privs: [], activeIndex: -1}, ...over});
const key = name => ({key: name, target: {matches: s => s === '.share-combo input'}, preventDefault() { this.stopped = true; }});

test('choose a suggestion closes the list and clears the field', () => {
  S.ui.overlay = overlay();
  assert.match(shareDialog(S.ui.overlay), /class="share-suggest"/);
  PM.ishareSharePick({dataset: {kind: 'group', id: 'p0'}});
  const d = S.ui.overlay.d;
  assert.deepEqual([d.open, d.query, d.selected.length], [false, '', 1]);
  assert.doesNotMatch(shareDialog(S.ui.overlay), /class="share-suggest"/);
  assert.match(shareDialog(S.ui.overlay), /class="share-chip"/);
});

const settle = () => new Promise(resolve => nativeTimeout(resolve, 20));

test('ArrowDown opens and moves the active suggestion; Enter chooses', async () => {
  S.ui.overlay = overlay();
  S.ui.overlay.d.open = false;
  assert.equal(shareKeydown(key('ArrowDown')), true);
  assert.deepEqual([S.ui.overlay.d.open, S.ui.overlay.d.activeIndex], [true, 0]);
  await settle();
  shareKeydown(key('ArrowDown'));
  assert.equal(S.ui.overlay.d.activeIndex, 1);
  const html = shareDialog(S.ui.overlay);
  assert.match(html, /aria-activedescendant="share-opt-1"/);
  assert.match(html, /id="share-opt-1" class="share-suggest-item is-active"/);
  shareKeydown(key('ArrowUp'));
  shareKeydown(key('ArrowDown'));
  assert.equal(shareKeydown(key('Enter')), true);
  await settle();
  const d = S.ui.overlay.d;
  assert.deepEqual([d.selected.map(p => p.id), d.open], [['p1'], false]);
});

test('Esc closes the list first; the second Esc is left for dialogue', () => {
  S.ui.overlay = overlay();
  assert.equal(shareKeydown(key('Escape')), true);
  assert.equal(S.ui.overlay.d.open, false);
  assert.equal(shareKeydown(key('Escape')), false, 'with the closed list Esc follows to close the dialog');
});

test('the dialogue fits on screen: maximum height, internal scrolling and fixed footer', () => {
  const css = readFileSync(new URL('../src/styles/pages/notebook-collab.css', import.meta.url), 'utf8');
  assert.match(css, /\.share-modal\{[^}]*max-height:calc\(100dvh - 32px\)/);
  assert.match(css, /\.share-modal form\{[^}]*overflow-y:auto/);
  assert.match(css, /\.share-modal \.share-actions\{[^}]*position:sticky;bottom:0/);
  assert.match(css, /\.share-suggest\{max-height:260px;overflow-y:auto;/);
  assert.doesNotMatch(css, /\.share-modal\{overflow:visible;max-height:none\}/);
});


test('with the empty field, arrows travel through the suggestions and enter chooses', () => {
  S.ui.overlay = overlay();
  assert.equal(S.ui.overlay.d.query, '');
  shareKeydown(key('ArrowDown'));
  assert.equal(S.ui.overlay.d.activeIndex, 0);
  shareKeydown(key('ArrowDown'));
  shareKeydown(key('ArrowDown'));
  assert.equal(S.ui.overlay.d.activeIndex, 2);
  shareKeydown(key('ArrowUp'));
  assert.equal(S.ui.overlay.d.activeIndex, 1);
  assert.equal(shareKeydown(key('Enter')), true);
  assert.deepEqual(S.ui.overlay.d.selected.map(p => p.id), ['p1']);
});

test('during Searching... the list counts as empty: no arrow, no Enter, no ghost id', () => {
  S.ui.overlay = overlay();
  S.ui.overlay.d.searching = true;
  S.ui.overlay.d.activeIndex = 0;
  const html = shareDialog(S.ui.overlay);
  assert.match(html, /Searching…/);
  assert.doesNotMatch(html, /aria-activedescendant/);
  shareKeydown(key('ArrowDown'));
  assert.equal(S.ui.overlay.d.activeIndex, 0);
  shareKeydown(key('Enter'));
  assert.deepEqual(S.ui.overlay.d.selected, []);
});

test('modal shrinks to content and the list rolls under fixed header', () => {
  const css = readFileSync(new URL('../src/styles/pages/notebook-collab.css', import.meta.url), 'utf8');
  assert.doesNotMatch(css, /share-combo\.active\) form\{min-height/);
  assert.match(css, /\.share-suggest\{[^}]*scroll-padding-top:\d+px/);
});
