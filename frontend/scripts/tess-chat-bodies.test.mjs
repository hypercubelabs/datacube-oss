// Tess chat: request bodies match the v1 schemas, commands and menus parse as the composer shows them, and the renderers draw the
// panel, the history, the steps and Customizations (run in a child process with the loader that stubs the browser).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';
import {conversationBody, invocationBody, patchBody, forgetBody, forkBody, feedbackBody, stepDecisionBody, memoryEditBody, memoryListQuery, parseCommand, EFFORTS} from '../src/services/tess-chat-bodies.js';
import {stepCsv, rowsLabel, ageLabel, durationLabel, menuTrigger, insertMention, insertCommand, nextRating, answerHtml, chipsFor, columnKind, toggledOpen} from '../src/services/tess-chat-model.js';
const require = createRequire(new URL('../../contracts/package.json', import.meta.url));
const Ajv2020 = require('ajv/dist/2020.js');
const addFormats = require('ajv-formats');
const schema = JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({strict: false, allErrors: true});
addFormats(ajv);
ajv.addSchema(schema, 'datacube');
const ok = (name, body) => assert.ok(ajv.getSchema('datacube#/$defs/' + name)(body), JSON.stringify(ajv.getSchema('datacube#/$defs/' + name).errors));
const ref = (kind, id = '6e9d6391-6912-4a35-86c8-f08f04598af5') => ({tenantId: 'installation', workspaceId: 'default', kind, id, version: 'v2'});

test('conversation, invocation, forget and memory bodies match the schemas', () => {
  ok('TessConversationRequest', conversationBody(ref('agent')));
  const body = invocationBody({conversation: ref('conversation'), prompt: '  quantos pedidos?  ', mode: 'act', effort: 'low', sources: [ref('dataset'), ref('dataset')]});
  const {effort, ...schemaPart} = body;
  ok('AgentRequest', schemaPart);
  assert.equal(effort, 'low'); assert.equal(body.prompt, 'quantos pedidos?'); assert.equal(body.sources.length, 1);
  ok('DeletionCommand', forgetBody(ref('conversation')));
  ok('ConversationStepRequest', stepDecisionBody('inv-1.0'));
  assert.throws(() => stepDecisionBody(''), /step/);
  const memory = {ref: ref('memory'), scope: 'personal', binding: null, kind: 'preference', text: 'Prefere tabelas em português', sources: [{resource: ref('conversation')}]};
  ok('MemoryRequest', memoryEditBody(memory, ' Prefere respostas curtas '));
  assert.equal(memoryEditBody({...memory, sources: []}, 'x').sources[0].kind, 'memory');
});
test('patch, fork and feedback bodies carry only what changed and refuse bad input', () => {
  assert.deepEqual(patchBody({pinned: true}), {pinned: true});
  assert.deepEqual(patchBody({title: ' Pedidos '}), {title: 'Pedidos'});
  assert.deepEqual(patchBody({approvalMode: 'auto'}), {approvalMode: 'auto'});
  assert.throws(() => patchBody({}), /Nothing/);
  assert.throws(() => patchBody({title: '  '}));
  assert.throws(() => patchBody({approvalMode: 'maybe'}));
  assert.deepEqual(forkBody('m1'), {messageId: 'm1'});
  assert.throws(() => forkBody(''));
  assert.deepEqual(feedbackBody('good'), {rating: 'good'}); assert.deepEqual(feedbackBody(null), {rating: null});
  assert.throws(() => feedbackBody('up'));
  assert.throws(() => invocationBody({conversation: ref('conversation'), prompt: '   '}));
  assert.throws(() => invocationBody({conversation: ref('conversation'), prompt: 'a', effort: 'max'}));
  assert.throws(() => invocationBody({conversation: {id: 'x'}, prompt: 'a'}));
  assert.deepEqual(EFFORTS.map(e => e.value), ['low', 'auto', 'high']);
});
test('memory filters become the list query', () => {
  assert.equal(memoryListQuery('mine'), 'scope=personal&limit=50&state=active');
  assert.equal(memoryListQuery('pending'), 'state=pending&limit=50');
  assert.match(memoryListQuery('objects'), /scope=object/);
  assert.throws(() => memoryListQuery('all'));
});
test('slash commands choose the mode and the words sent', () => {
  assert.deepEqual(parseCommand('quantos pedidos?'), {mode: 'ask', prompt: 'quantos pedidos?', command: null});
  assert.equal(parseCommand('/explain').mode, 'explain');
  assert.match(parseCommand('/findTables vendas').prompt, /vendas/);
  assert.equal(parseCommand('/propose criar tabela').mode, 'act');
  assert.equal(parseCommand('/btw o que é isso?').mode, 'ask');
  assert.throws(() => parseCommand('/findQueries'), /few words/);
  assert.equal(parseCommand('/unknown x').command, null);
});
test('composer triggers, ages, durations and ratings', () => {
  assert.deepEqual(menuTrigger('/ex'), {type: 'slash', query: 'ex'});
  assert.deepEqual(menuTrigger('olhe @ped'), {type: 'at', query: 'ped'});
  assert.equal(menuTrigger('sem gatilho'), null);
  assert.equal(menuTrigger('a /b'), null);
  assert.equal(insertMention('olhe @ped', 'pedidos'), 'olhe @pedidos ');
  assert.equal(insertCommand('/ex', '/explain'), '/explain ');
  const now = Date.parse('2026-10-27T12:00:00Z');
  assert.equal(ageLabel('2026-10-27T11:59:50Z', now), 'now'); assert.equal(ageLabel('2026-10-27T11:30:00Z', now), '30m');
  assert.equal(ageLabel('2026-10-25T12:00:00Z', now), '2d'); assert.equal(ageLabel('nope', now), '');
  // No date, or the 1970 placeholder, never an alleywayes an age like "56y".
  for (const missing of [null, undefined, '', '1970-01-01T00:00:00.000Z']) assert.equal(ageLabel(missing, now), '');
  assert.equal(durationLabel(30000), '30s'); assert.equal(durationLabel(65000), '1m 05s');
  assert.equal(nextRating(null, 'good'), 'good'); assert.equal(nextRating('good', 'good'), null); assert.equal(nextRating('good', 'bad'), 'bad');
});
test('an answer shows source names as chips and escapes everything else', () => {
  const sources = [{resource: {id: 'd1'}, kind: 'dataset'}, {resource: {id: 'd1'}, kind: 'dataset'}, {resource: {id: 'o2'}, kind: 'object'}];
  const labels = new Map([['d1', {name: 'main.sales.pedidos', href: '#/catalog?table=main.sales.pedidos'}]]);
  const chips = chipsFor(sources, labels);
  assert.equal(chips.length, 2); assert.equal(chips[1].name, 'object o2');
  const html = answerHtml('A tabela `main.sales.pedidos` (ou `pedidos`) tem **3** pedidos <script>', chips, chip => `<a class="tc-chip" href="${chip.href}">${chip.short}</a>`);
  assert.equal((html.match(/<a class="tc-chip" href="#\/catalog\?table=main\.sales\.pedidos">pedidos<\/a>/g) || []).length, 2); assert.doesNotMatch(html, /<code>/);
  assert.match(html, /<strong>3<\/strong>/); assert.doesNotMatch(html, /<script>/);
});
test('the panel, history and Customizations render from the state', () => {
  const run = spawnSync(process.execPath, ['--import', new URL('./loader/register.mjs', import.meta.url).href, new URL('./tess-chat-view-probe.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')], {encoding: 'utf8', timeout: 60000});
  assert.equal(run.status, 0, run.stdout + run.stderr);
});

test('Auto-approve and its arrow stay on one line', async () => {
  const css = (await import('node:fs')).readFileSync(new URL('../src/styles/pages/tess-chat.css', import.meta.url), 'utf8');
  assert.match(css, /.tc-link-btn{[^}]*white-space:nowrap/); assert.match(css, /.tc-pop-host{[^}]*white-space:nowrap/);
});

test('run_sql step: row label and CSV escape quotes, commas, newlines and formula cells', () => {
  assert.equal(rowsLabel(1), '1 row'); assert.equal(rowsLabel(0), '0 rows'); assert.equal(rowsLabel(120), '120 rows');
  const csv = stepCsv({columns: ['a', 'b'], rows: [['x,y', 'he said "hi"'], [null, '=1+1'], ['l1\nl2', '3']]});
  assert.equal(csv, 'a,b\n"x,y","he said ""hi"""\n,\'=1+1\n"l1\nl2",3\n');
});

import {stepChips, nameChip, shortName, isTransportError, replyTo} from '../src/services/tess-chat-model.js';
test('step chips show the table name, never a raw citation id', () => {
  assert.equal(shortName('workspace.default.pedidos'), 'pedidos');
  const named = stepChips({found: ['workspace.default.pedidos']}, [], new Map());
  assert.deepEqual(named, [nameChip('workspace.default.pedidos')]);
  assert.equal(named[0].short, 'pedidos'); assert.equal(named[0].href, '#/catalog?table=workspace.default.pedidos');
  const sources = [{citationId: 's-831257ab', resource: {id: 'd1'}, kind: 'dataset'}];
  const mapped = stepChips({sources: ['s-831257ab']}, sources, new Map([['d1', {name: 'workspace.default.pedidos', href: '#/catalog?table=workspace.default.pedidos'}]]));
  assert.equal(mapped[0].short, 'pedidos'); assert.doesNotMatch(JSON.stringify(mapped), /s-831257/);
  assert.deepEqual(stepChips({sources: ['s-unknown']}, sources, new Map()), []);
});
test('a dropped connection is not an answer error when the server answered', () => {
  assert.ok(isTransportError(new Error('The server returned an unexpected response.')));
  assert.ok(!isTransportError(Object.assign(new Error('x'), {status: 429})));
  const conv = {messages: [{role: 'user', content: 'q'}, {role: 'assistant', content: 'a', steps: [{kind: 'tool', toolName: 'run_sql', state: 'failed', output: 'still running'}]}]};
  assert.equal(replyTo(conv, 'q').content, 'a');
  assert.equal(replyTo({messages: [{role: 'user', content: 'q'}]}, 'q'), null);
});

test('result column kinds are read from the values', () => {
  const rows = [['3', 'a', 'true', '2026-10-27', null, ''], [4.5, 'b', 'false', '2026-10-28T10:00:00Z', null, '']];
  assert.deepEqual([0, 1, 2, 3, 4, 5].map(i => columnKind(rows, i)), ['number', 'text', 'boolean', 'date', 'text', 'text']);
  assert.equal(columnKind([['1'], ['x']], 0), 'text');
});
test('the top button opens what is not on screen and closes what is', () => {
  assert.equal(toggledOpen(false), true); assert.equal(toggledOpen(true), false);
});
