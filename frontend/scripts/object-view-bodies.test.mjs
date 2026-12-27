// DAT-248 (front OBJ, object page): bodies and responses in the v1 contract (standard view of type, object favorite, object list, comment moderation)
// and screen proof in object-view-probe.mjs (personalize view, tabs and widgets in draft, collect, restore, favorite, Add to list and Delete comment).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';
import {layoutBody} from '../src/services/object-view-state.js';
import {explorationBody, changedBody} from '../src/services/explorations-api.js';
const require = createRequire(new URL('../../contracts/package.json', import.meta.url));
const Ajv = require('ajv/dist/2020.js'), formats = require('ajv-formats'), ajv = new Ajv({strict: false, allErrors: true});
formats(ajv);
ajv.addSchema(JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8')), 'dc');
const check = name => ajv.getSchema('dc#/$defs/' + name);
const accepts = (name, value) => assert.ok(check(name)(value), name + ' ' + JSON.stringify(check(name).errors));
const ref = (kind, id, version = 'v1') => ({tenantId: 't', workspaceId: 'w', kind, id, version});

test('default view of the server comes in layout and returns as valid body of publication', () => {
  const standard = {typeVersion: ref('object-type', 'Fotografia', 'v2'), tabs: [{id: 'overview', name: 'Overview', widgets: [{id: 'properties', kind: 'properties', width: 12}, {id: 'comments', kind: 'comments', width: 12}]}]};
  accepts('ObjectViewLayout', {revision: 2, canEdit: true, isDefault: false, layout: standard, standard});
  accepts('ObjectViewLayout', {revision: 0, canEdit: false, isDefault: true, layout: standard});
  const ui = {tabs: standard.tabs.map(tab => ({...tab, widgets: tab.widgets.map(w => ({...w, w: 'full'}))}))};
  const body = layoutBody(ui, standard.typeVersion);
  accepts('ObjectViewLayoutRequest', body);
  assert.deepEqual(body, standard);
});

test('object favorite and comment moderation follow the contract', () => {
  accepts('ActivityItem', {resource: ref('object', 'Fotografia:F1', 'current'), kind: 'object', title: 'Casa de máquinas', name: 'Casa de máquinas', path: 'Fotografia', favorite: true, at: '2026-11-02T10:00:00Z'});
  assert.equal(check('ActivityItem')({resource: ref('object', 'Fotografia:F1', 'current'), kind: 'objeto', title: 'x', name: 'x', path: null, favorite: true, at: '2026-11-02T10:00:00Z'}), false);
  const page = {items: [], nextCursor: null, counts: {open: 0, resolved: 0}};
  accepts('CommentThreadPage', page);
  accepts('CommentThreadPage', {...page, canModerate: true});
  assert.equal(check('CommentThreadPage')({...page, canModerate: 'yes'}), false);
});

test('Add to list: the object enters the saved list (PUT with the whole body) or a new list with it only (POST)', () => {
  const list = {id: 'l1', kind: 'list', name: 'To restore', typeId: 'Fotografia', folderId: null, state: {q: '', mode: 'explore', filters: [], charts: [], base: null}, objectIds: ['Fotografia:F9'], ownerSubjectId: 'ana', owned: true, access: 'edit', revision: 4, createdAt: '2026-11-02T10:00:00Z', updatedAt: '2026-11-02T10:00:00Z'};
  accepts('ObjectExploration', list);
  const put = changedBody(list, {objectIds: [...list.objectIds, 'Fotografia:F1']});
  accepts('ObjectExplorationRequest', put);
  assert.deepEqual(put.objectIds, ['Fotografia:F9', 'Fotografia:F1']);
  const post = explorationBody({kind: 'list', name: ' Pending review ', typeId: 'Fotografia', state: {}, objectIds: ['Fotografia:F1']});
  accepts('ObjectExplorationRequest', post);
  assert.equal(post.name, 'Pending review');
});

test('object page: customize, tabs, widgets, collect, restore, bookmark, lists and comments linked to the server', () => {
  const run = spawnSync(process.execPath, ['--import', new URL('./loader/register.mjs', import.meta.url).href, new URL('./object-view-probe.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')], {encoding: 'utf8', timeout: 60000});
  assert.equal(run.status, 0, run.stdout + run.stderr);
});
