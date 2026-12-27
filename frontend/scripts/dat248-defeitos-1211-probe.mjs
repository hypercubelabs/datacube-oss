import assert from 'node:assert/strict';
import {dxi} from '../src/pages/dx-kit.js';
import {agentConfigView} from '../src/components/ai-gateway-govern.js';

const tools = ['cursor', 'select', 'around', 'edit', 'ruler', 'trash'].map(n => dxi(n));
assert.equal(new Set(tools).size, tools.length, 'Map tools must not share a glyph');
for (const n of ['select', 'edit', 'line-tool', 'point', 'polygon']) assert.doesNotMatch(dxi(n), /M8 1\.5 2 4\.5v7L8 14\.5/, n + ' fell back to the cube');
assert.notEqual(dxi('select'), dxi('cube'));
assert.notEqual(dxi('edit'), dxi('select'));

const agent = {ref: {id: 'ag-1'}, name: 'Triage', kind: 'ie', state: 'published', latestVersion: 2, ownerSubjectId: 'subject-0123456789'};
const html = agentConfigView({status: 'ready', agentConfig: {status: 'ready', items: [{agent, spec: null}], storage: null}});
assert.doesNotMatch(html, /subject-0123456789/, 'the raw owner id must never reach the screen');
assert.match(html, /Unknown user/);
console.log('ok');
