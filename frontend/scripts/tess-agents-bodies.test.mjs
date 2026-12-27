// Tess Agents: the bodies match the v1 schemas, the 8000-character limit warns and blocks, and the answers the room reads match the contract.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {definitionBody, promptBody, conversationBody, feedbackBody, contextSize, contextWarning, CONTEXT_LIMIT, lines, ratingOf} from '../src/services/tess-agents-bodies.js';
const require = createRequire(new URL('../../contracts/package.json', import.meta.url));
const Ajv2020 = require('ajv/dist/2020.js');
const addFormats = require('ajv-formats');
const schema = JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({strict: false, allErrors: true});
addFormats(ajv);
ajv.addSchema(schema, 'datacube');
const ok = (name, body) => assert.ok(ajv.getSchema('datacube#/$defs/' + name)(body), JSON.stringify(ajv.getSchema('datacube#/$defs/' + name).errors));
const ref = {tenantId: 'installation', workspaceId: 'default', kind: 'dataset', id: '6e9d6391-6912-4a35-86c8-f08f04598af5', version: 'v2'};

test('agent definition, prompt, conversation and feedback match the schemas', () => {
  ok('TessAgentDefinition', definitionBody({name: 'Pedidos', description: 'Perguntas sobre pedidos', datasets: [ref], instructions: 'Use sempre a tabela pedidos.', sqlExamples: [{question: 'Quantos pedidos?', sql: 'SELECT count(*) FROM pedidos'}]}));
  ok('TessAgentDefinition', definitionBody({name: 'Só nome', datasets: [ref]}));
  assert.equal(definitionBody({name: 'Só nome', datasets: [ref]}).description, 'Só nome');
  ok('TessAgentMessageRequest', promptBody('  qual o total?  '));
  ok('TessAgentConversationRequest', conversationBody('x'.repeat(500)));
  ok('TessAgentFeedbackRequest', feedbackBody('up'));
  ok('TessAgentFeedbackRequest', feedbackBody('down'));
  assert.equal(feedbackBody('up').rating, 'good');
  assert.equal(ratingOf('bad'), 'down');
});
test('the context limit warns near 8000 characters and refuses above it', () => {
  const near = 'a'.repeat(7300), over = 'a'.repeat(8001);
  assert.equal(contextWarning({instructions: 'curto'}), '');
  assert.match(contextWarning({instructions: near}), /7300 of 8000/);
  assert.match(contextWarning({instructions: over}), /Shorten them by 1/);
  assert.equal(contextSize({instructions: 'ab', sqlExamples: [{question: 'cd', sql: 'efg'}]}), 7);
  assert.equal(CONTEXT_LIMIT, 8000);
  assert.throws(() => definitionBody({name: 'a', datasets: [ref], instructions: over}), /Shorten/);
  assert.throws(() => definitionBody({name: 'a', datasets: [ref], instructions: 'a'.repeat(7000), sqlExamples: [{question: 'q'.repeat(500), sql: 's'.repeat(600)}]}));
  assert.doesNotThrow(() => definitionBody({name: 'a', datasets: [ref], instructions: 'a'.repeat(8000)}));
});
test('bad input is refused before the call', () => {
  assert.throws(() => definitionBody({name: '', datasets: [ref]}));
  assert.throws(() => definitionBody({name: 'a', datasets: []}));
  assert.throws(() => definitionBody({name: 'a', datasets: [{...ref, kind: 'query'}]}));
  assert.throws(() => definitionBody({name: 'a', datasets: [ref], sqlExamples: [{question: 'só pergunta', sql: ''}]}));
  assert.throws(() => promptBody('   '));
  assert.throws(() => feedbackBody('meh'));
});
test('a server message becomes the question and the answer with its SQL and result rows', () => {
  const message = {id: 'm1', prompt: 'quantos?', answer: 'São 3.', sql: 'SELECT 3', queryId: 'q', run: null, result: null, feedback: 'good', createdAt: '2026-10-24T10:00:00Z'};
  ok('TessAgentMessage', message);
  const page = {schema: {columns: [{name: 'total'}, {name: 'nome'}]}, rows: [[{type: 'integer', value: '3'}, {type: 'null', value: null}]]};
  const [question, answer] = lines(message, {state: 'succeeded', page});
  assert.equal(question.role, 'user');
  assert.equal(answer.status, 'completed');
  assert.equal(answer.feedback, 'up');
  assert.deepEqual(answer.preview, {columns: ['total', 'nome'], rows: [{total: '3', nome: null}]});
  assert.equal(lines(message, {state: 'running'})[1].status, 'pending');
  assert.equal(lines(message, {state: 'failed'})[1].status, 'failed');
});
