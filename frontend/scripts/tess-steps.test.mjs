// DAT-203: Step labels, timeline from events and steps, and font summary.
import test from 'node:test';
import assert from 'node:assert/strict';
import {describeStep, timelineSteps, timelineHeader, sourceSummary, stepArgs, mergeStepStates, stopSteps, wasStopped} from '../src/services/tess-steps.js';

const step = (toolName, extra = {}) => ({id: 'i.0', kind: 'tool', title: 'x', state: 'done', toolName, input: '{}', output: '', sources: [], ...extra});

test('table search: counting and consultation', () => {
  const done = describeStep(step('find_tables', {input: '{"query":"visão geral dos projetos"}', found: ['main.sales.pedidos', 'main.sales.clientes']}));
  assert.equal(done.text, 'Found 2 results for'); assert.equal(done.quote, 'visão geral dos projetos'); assert.equal(done.icon, 'search');
  assert.deepEqual(done.chips.map(c => c.short), ['pedidos', 'clientes']);
  assert.equal(describeStep(step('find_tables', {input: '{"query":"a"}', found: ['main.a.b']})).text, 'Found 1 result for');
  assert.equal(describeStep(step('find_tables', {input: '{"query":"notebooks"}', found: []})).text, 'No results found for');
  assert.equal(describeStep(step('find_tables', {input: '{"query":"a"}', state: 'running'})).text, 'Searching tables for');
});
test('other searches: sources, policies and memories use the citation count', () => {
  const s = describeStep(step('semantic_search', {input: '{"query":"dashboards de vendas"}', sources: ['c1', 'c2', 'c3']}));
  assert.equal(s.text, 'Found 3 results for'); assert.equal(s.quote, 'dashboards de vendas');
  assert.equal(describeStep(step('memory_recall', {input: '{"query":"q"}', state: 'running'})).text, 'Searching memories for');
  assert.equal(describeStep(step('policy_search', {input: '{"query":"q"}', state: 'running'})).running, true);
});
test('ontology: results count and chip type with count', () => {
  const s = describeStep(step('query_objects', {input: '{"typeId":"delivery","limit":10}', sources: ['c1']}));
  assert.equal(s.text, 'Found 1 ontology result for'); assert.equal(s.icon, 'ontology');
  assert.deepEqual(s.chips, [{name: 'delivery', short: 'delivery', kind: 'object-type', count: 1}]);
  assert.equal(describeStep(step('query_objects', {input: '{"typeId":"delivery"}', sources: []})).text, 'No ontology results found for');
});
test('read object, relation, dataset and query saved: "Read info for:" with chip', () => {
  const s = describeStep(step('dataset', {input: '{"resource":{"id":"main.default.clientes","kind":"dataset"}}'}));
  assert.equal(s.text, 'Read info for:'); assert.equal(s.chips[0].short, 'clientes'); assert.equal(s.icon, 'table');
  assert.equal(describeStep(step('object', {input: '{"resource":{"id":"delivery:ENT-01"}}', state: 'running'})).text, 'Reading info for:');
});
test('SQL: Query queued... with bar and ball while running, Executed SQL wanty when finishing', () => {
  const running = describeStep(step('run_sql', {input: 'SELECT 1', state: 'running'}));
  assert.equal(running.text, 'Query queued…'); assert.ok(running.progress && running.dot);
  const done = describeStep(step('run_sql', {input: 'SELECT 1'}));
  assert.equal(done.text, 'Executed SQL query'); assert.ok(!done.progress && !done.dot && done.expandable);
  assert.equal(describeStep(step('run_sql', {state: 'failed'})).text, 'SQL query failed');
});
test('SQL waiting for the computer to turn on: "Waiting for computer..." with the cube spinning, without the query bar; while running back to normal', () => {
  const waiting = describeStep(step('run_sql', {input: 'SELECT 1', state: 'running', output: 'Waiting for compute…'}));
  assert.equal(waiting.text, 'Waiting for compute…'); assert.ok(waiting.running && !waiting.progress && waiting.dot);
  const started = describeStep(step('run_sql', {input: 'SELECT 1', state: 'running', output: 'Running'}));
  assert.equal(started.text, 'Query queued…'); assert.ok(started.progress);
  assert.equal(describeStep(step('run_sql', {input: 'SELECT 1', state: 'failed', output: 'Waiting for compute…'})).text, 'SQL query failed');
});
test('tools without equivalent use a generic label and the title recorded', () => {
  assert.equal(describeStep(step('propose_action')).text, 'Proposed an action');
  assert.equal(describeStep(step('call_function', {input: '{"functionId":"f1"}'})).text, 'Ran function');
  assert.equal(describeStep(step('algo_novo', {title: 'Algo'})).text, 'Algo');
  assert.equal(describeStep({state: 'running'}).text, 'Working…');
  assert.deepEqual(stepArgs(step('x', {input: 'não é json'})), {});
});
test('timeline: more interim read steps of events that reading has not yet brought', () => {
  const events = [
    {seq: 2, kind: 'step_started', payload: {step: 0, tool: 'find_tables'}},
    {seq: 3, kind: 'step_completed', payload: {step: 0, tool: 'find_tables'}},
    {seq: 4, kind: 'step_started', payload: {step: 1, tool: 'run_sql'}},
  ];
  const first = timelineSteps({steps: [step('find_tables')], events});
  assert.equal(first.length, 2); assert.equal(first[1].toolName, 'run_sql'); assert.equal(first[1].state, 'running');
  assert.equal(describeStep(first[1]).text, 'Query queued…');
  // When the reading already brought step 1, the provisional does not duplicate.
  assert.equal(timelineSteps({steps: [step('find_tables'), step('run_sql', {state: 'running'})], events}).length, 2);
  // step_completed closes the provisional.
  assert.equal(timelineSteps({steps: [], events: [events[0], events[1]]}).length, 0);
  assert.deepEqual(timelineSteps(), []);
  assert.equal(timelineSteps({events: [{kind: 'step_started', payload: {step: 'x'}}]}).length, 0);
});
test('header: Thinking while running, Thought process after, empty without steps', () => {
  assert.equal(timelineHeader({running: true, count: 0}), 'Thinking');
  assert.equal(timelineHeader({running: false, count: 3}), 'Thought process');
  assert.equal(timelineHeader({running: false, count: 0}), '');
});
test('Compact sources: N sources and grouped sources, repeated quote counts once', () => {
  const s = sourceSummary([{resource: {id: 'a'}, kind: 'dataset'}, {resource: {id: 'a'}, kind: 'dataset'}, {resource: {id: 'b'}, kind: 'object'}, {resource: {id: 'c'}, kind: 'dataset'}]);
  assert.equal(s.count, 3); assert.equal(s.label, '3 sources');
  assert.deepEqual(s.origins.map(o => o.text), ['Tables (2)', 'Tess Ontology (1)']);
  assert.equal(sourceSummary([{resource: {id: 'a'}, kind: 'object'}]).label, '1 source');
  assert.deepEqual(sourceSummary(undefined), {count: 0, label: '', origins: []});
});
test('DAT-213: run_sql read failed from server wins the temporary card (case 42ed4c59)', () => {
  const events = [
    {seq: 7, kind: 'step_started', payload: {step: 3, tool: 'run_sql'}},
    {seq: 8, kind: 'step_completed', payload: {step: 4, tool: 'run_sql'}},
    {seq: 9, kind: 'model_completed', payload: {}},
  ];
  const steps = [step('find_tables'), step('run_sql', {state: 'failed'})];
  const out = timelineSteps({steps, events});
  assert.deepEqual(out.map(s => [s.toolName, s.state]), [['find_tables', 'done'], ['run_sql', 'failed']]);
  const card = describeStep(out[1]);
  assert.equal(card.text, 'SQL query failed'); assert.ok(!card.progress && !card.dot);
  // Without step_completed and with repeated started (double event), read failed still wins and repeated sec counts once.
  const dup = [events[0], events[0], {seq: 9, kind: 'model_completed', payload: {}}];
  assert.deepEqual(timelineSteps({steps, events: dup}).map(s => s.state), ['done', 'failed']);
  assert.equal(timelineSteps({steps: [], events: [events[0], events[0]]}).length, 1);
  // Without the failed (late reading), there is still the provisional.
  assert.equal(timelineSteps({steps: [step('find_tables')], events: [events[0]]})[1].state, 'running');
});
test('DAT-213: mergeStepStates makes the failed/final of reading win the running recorded in conversation', () => {
  const stored = [step('find_tables', {id: 'i.0'}), step('run_sql', {id: 'i.1', state: 'running'})];
  const read = [step('find_tables', {id: 'i.0'}), step('run_sql', {id: 'i.1', state: 'failed'})];
  assert.deepEqual(mergeStepStates(stored, read).map(s => s.state), ['done', 'failed']);
  assert.deepEqual(mergeStepStates(read, stored).map(s => s.state), ['done', 'failed']);
  assert.deepEqual(mergeStepStates(stored, []).map(s => s.state), ['done', 'running']);
});
test('status change of the same step (waiting/running) does not create extra provisional card', () => {
  const ev = (seq, kind, payload) => ({seq, kind, payload: {step: 1, tool: 'run_sql', ...payload}});
  const steps = timelineSteps({steps: [], events: [ev(1, 'step_started', {}), ev(2, 'step_started', {status: 'waiting'}), ev(3, 'step_started', {status: 'running'})]});
  assert.equal(steps.filter(s => s.toolName === 'run_sql').length, 1);
});

test('Stop accepted: Every non-terminal card becomes stopped (including "Waiting for compute..." and queue); the finished cards remain', () => {
  const list = [step('run_sql', {id: 'i.0', state: 'done'}), step('run_sql', {id: 'i.1', state: 'running', output: 'Waiting for compute…'}), step('dataset', {id: 'i.2', state: 'awaiting_approval'}), step('run_sql', {id: 'i.3', state: 'failed'}), {id: 'pending.run_sql.4', toolName: 'run_sql'}];
  const stopped = stopSteps(list);
  assert.deepEqual(stopped.map(s => s.state), ['done', 'stopped', 'stopped', 'failed', 'stopped']);
  assert.equal(describeStep(stopped[1]).text, 'Query stopped'); assert.equal(describeStep(stopped[1]).running, false); assert.equal(describeStep(stopped[1]).dot, false);
  assert.equal(list[1].state, 'running', 'does not change the original list');
});

test('Stop: the brand survives the event or reading that arrives later (time line recriada/nula, invocation id-free message, step rising from queued to running)', () => {
  const queued = step('run_sql', {id: 'i.0', state: 'running'}), running = step('run_sql', {id: 'i.0', state: 'running', output: 'Executing'});
  const message = {id: 'm2', role: 'assistant'}; // Still no invocation.id
  // before the Stop: nothing marked.
  assert.equal(wasStopped({timeline: {steps: [queued]}}, message, 'm2'), false);
  // Stop tight during the queue; then comes reading (running) and the end of execution zeros the timeline: it keeps standing.
  const tc = {timeline: {steps: [queued], stopped: true}, stopPending: true, stoppedInvocations: ['inv-1']};
  tc.timeline.steps = [running]; // step reading after the Stop
  assert.equal(wasStopped(tc, message, 'm2'), true);
  assert.equal(describeStep(stopSteps([running])[0]).text, 'Query stopped');
  tc.timeline = null; // execution terminou/abortou
  assert.equal(wasStopped(tc, message, 'm2'), true, 'without invocation id, is worth the pending stop of the last answer');
  assert.equal(wasStopped(tc, {id: 'm1', role: 'assistant'}, 'm2'), false, 'old response is not marked');
  assert.equal(wasStopped(tc, {id: 'm9', invocation: {id: 'inv-1'}}, 'm2'), true, 'by the call id stopped');
  // Next shipment zeros the pending stop.
  assert.equal(wasStopped({...tc, stopPending: false, stoppedInvocations: []}, message, 'm2'), false);
});
