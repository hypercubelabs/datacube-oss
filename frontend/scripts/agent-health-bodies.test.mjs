// DAT-178 T6: Agent monitor and Benchmark linked to the actual API: bodies match with schema v1, errors have seen the
// right warning, ACL detail hides response and sources, and no demo data on screen.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {healthPath, manualCaseBody, ratingCaseBody, runBody, errorText, MAX_CASES_PER_RUN} from '../src/services/agent-health-bodies.js';
import {monitorView, benchmarkView, newHealthState, isRunning} from '../src/components/genie-health.js';
const require = createRequire(new URL('../../contracts/package.json', import.meta.url));
const Ajv2020 = require('ajv/dist/2020.js');
const addFormats = require('ajv-formats');
const schema = JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({strict: false, allErrors: true});
addFormats(ajv);
ajv.addSchema(schema, 'datacube');
const ok = (name, body) => assert.ok(ajv.getSchema('datacube#/$defs/' + name)(body), JSON.stringify(ajv.getSchema('datacube#/$defs/' + name).errors));

test('the bodies follow schema v1', () => {
  ok('TessAgentBenchmarkRequest', manualCaseBody({question: ' Quantos pedidos? ', expected: ''}));
  assert.equal(manualCaseBody({question: 'q', expected: '  '}).referenceSql, null);
  ok('TessAgentBenchmarkRequest', manualCaseBody({question: 'q', expected: 'SELECT 1'}));
  ok('TessAgentBenchmarkRequest', ratingCaseBody('conversation-1', 'message-1'));
  ok('TessAgentBenchmarkRunRequest', runBody(null));
  ok('TessAgentBenchmarkRunRequest', runBody(['case-1']));
  assert.match(healthPath('agent-1', {range: '1d', rating: 'bad', status: 'error'}), /\/health\?range=1d&rating=bad&status=error$/);
});

test('invalid entries are refused before call', () => {
  assert.throws(() => manualCaseBody({question: '   '}), /question/);
  assert.throws(() => ratingCaseBody('', 'm'));
  assert.throws(() => runBody([]));
  assert.throws(() => runBody(Array.from({length: MAX_CASES_PER_RUN + 1}, (_, n) => 'c' + n)), /at most 20/);
  assert.throws(() => healthPath('a', {range: '30d'}));
});

test('server errors saw the right warning', () => {
  assert.match(errorText({status: 403}), /manage this agent/);
  assert.match(errorText({status: 409, details: [{field: 'caseIds'}]}), /already in progress/);
  assert.match(errorText({status: 409, details: []}), /no rating/);
  assert.match(errorText({status: 429}), /maximum/);
});

const q = (over = {}) => ({id: 'r1', at: '2026-11-02T09:41:00.000Z', userId: 'u1', question: 'Which orders are late?', rating: 'bad', status: 'fallback', latencyMs: 3180, costUsd: '0.041', promptVersion: 'tess.sql.generate:14', model: 'gpt-6.1-terra', computeWaitMs: 148000, coldStart: true, conversationId: 'c1', messageId: 'm1', ...over});
const data = () => ({range: '7d', generatedAt: '2026-11-02T10:00:00Z', questionsTotal: 1, questions: [q()], daily: [{day: '2026-11-02', questions: 1}],
  metrics: {questions: 1, users: 1, latencyP50Ms: 3180, latencyP95Ms: 3180, costPerQuestionUsd: '0.041', costTotalUsd: '0.041', errors: 0, errorRate: 0, fallbacks: 1, fallbackRate: 100, rated: 1, good: 0, bad: 1, goodShare: 0, computeWaitP95Ms: 148000, coldStarts: 1, lastColdStartMs: 148000},
  badRatings: [{id: 'r1', at: '2026-11-02T09:41:00.000Z', userId: 'u1', question: 'Which orders are late?', promptVersion: 'tess.sql.generate:14', model: 'gpt-6.1-terra', conversationId: 'c1', messageId: 'm1', inBenchmarks: false}]});

test('Monitor shows the real numbers, bad grade with version and model, and no demo mark', () => {
  const h = newHealthState(); h.loading = false; h.data = data();
  const html = monitorView({health: h});
  assert.match(html, /tess\.sql\.generate:14/);
  assert.match(html, /gpt-6\.1-terra/);
  assert.match(html, /Add to benchmarks/);
  assert.match(html, /Compute wait/);
  assert.ok(!/Demonstration|demonstration|simulated/i.test(html));
});

test('detail without access to sources shows no response or SQL', () => {
  const h = newHealthState(); h.loading = false; h.data = data(); h.open = 'r1';
  h.detail = {question: q(), answer: null, sql: null, sourcesHidden: true, sourceCount: 0, steps: [], errorCode: null};
  const html = monitorView({health: h});
  assert.match(html, /uses sources you cannot see/);
  assert.ok(!html.includes('gh-ans'));
  h.detail = {question: q(), answer: 'PED-1 is late.', sql: 'SELECT 1', sourcesHidden: false, sourceCount: 2, steps: [{name: 'Run SQL', ms: 1620}], errorCode: null};
  const open = monitorView({health: h});
  assert.match(open, /PED-1 is late\./);
  assert.match(open, /Run SQL/);
  assert.match(open, /waited 2\.5 min/);
});

test('who does not manage the agent receives clear refusal; Benchmark follows the execution in progress', () => {
  const h = newHealthState(); h.loading = false; h.forbidden = true;
  assert.match(monitorView({health: h}), /Managers only/);
  assert.match(benchmarkView({health: h}), /Managers only/);
  const b = newHealthState(); b.loading = false; b.bench = {maxCasesPerRun: 20, cases: [{id: 'c1', question: 'How many?', referenceSql: null, source: {kind: 'manual', askedBy: null}, createdBy: 'u1', createdAt: '2026-11-02T09:00:00Z', lastResult: 'manual', lastRunAt: '2026-11-02T09:30:00Z'}],
    evaluations: [{id: 'e1', startedBy: 'u1', startedAt: '2026-11-02T09:30:00Z', finishedAt: null, state: 'running', caseCount: 1, good: 0, bad: 0, manual: 0, errors: 0, accuracy: null, results: []}]};
  assert.ok(isRunning(b));
  const html = benchmarkView({health: b});
  assert.match(html, /Manual review needed/);
  assert.match(html, /No reference SQL/);
  assert.match(html, /Running…/);
  b.bench.evaluations[0].state = 'finished';
  assert.ok(!isRunning(b));
});

test('DAT-178: case with error shows the reason; empty field shows the pattern', async () => {
  const {errorReason, lastErrorCode} = await import('../src/components/genie-health.js');
  assert.match(errorReason('not_found'), /tables this agent can't use/);
  assert.match(errorReason('reference_sql_unavailable'), /reference SQL/);
  assert.match(errorReason('qualquer'), /could not be evaluated/);
  const h = {bench: {evaluations: [{results: [{caseId: 'c1', state: 'error', errorCode: 'not_found'}]}]}};
  assert.equal(lastErrorCode(h, 'c1'), 'not_found');
  assert.equal(lastErrorCode(h, 'c2'), null);
  const {defaultNote} = await import('../src/components/platform-config.js');
  assert.match(defaultNote({key: 'tess.model.name'}), /AI Gateway model/);
  assert.equal(defaultNote({key: 'email.from'}), 'Using the default');
});
