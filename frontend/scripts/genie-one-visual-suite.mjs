// Suite round with the front loader by genie-one-visual.test.mjs.
// DAT-203 (continuation): Datacube hexagon as spinner, real status of cards, SQL card closed by default and scroll in the main area.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {installDom} from './loader/dom-stub.mjs';
installDom({hash: '#/tess'});
const base = new URL('../src/', import.meta.url).href;
const {timelineHtml} = await import(base + 'components/tess-timeline.js');
const {oneTimelineHelpers, needsDecision} = await import(base + 'components/genie-one-timeline.js');
const {timelineSteps, describeStep} = await import(base + 'services/tess-steps.js');
const css = name => readFileSync(new URL('../src/styles/pages/' + name, import.meta.url), 'utf8');

const sql = (extra = {}) => ({id: 'i1.1', kind: 'tool', title: 'Run SQL', state: 'done', toolName: 'run_sql', input: 'SELECT 1', output: '1 row', sources: [], table: {columns: ['n'], rows: [[1]], total: 1}, ...extra});
const view = (steps, over = {}) => ({id: 'm1', steps, running: true, open: true, header: 'Thinking', openTools: new Set(), expandAll: false, toggleAction: 'oneSteps', toolAction: 'oneTool', tc: null, decide: needsDecision, ...over});
// The server event indexes: step_started takes the index before step, step_completed the index after.
const ev = (kind, step, tool) => ({seq: step, kind, payload: {step, tool}});

test('card spinner in progress is the Tess cube (MARCA.md §7), not hexagon, square or ring itself', () => {
  const html = timelineHtml(view([{id: 'i1.0', kind: 'search', title: '', state: 'running', toolName: 'find_tables', input: '{"query":"a"}', sources: []}]), oneTimelineHelpers);
  assert.match(html, /<span class="tc-tl-spin">/); assert.ok(!/loading-spinner|loading-hex/.test(html));
  assert.ok(!/\.tc-tl-spin\{[^}]*border/.test(css('tess-chat.css')));
});

test('card queued → executed: the second run_sql does not get stuck when the completion event brings another index', () => {
  const started = [ev('step_started', 1, 'run_sql'), ev('step_started', 3, 'run_sql')];
  // First SQL completed (index after step = 2), according to only announced: a provisional card "Query Queued...".
  let steps = timelineSteps({steps: [sql()], events: [...started, ev('step_completed', 2, 'run_sql')]});
  assert.equal(steps.length, 2); assert.equal(describeStep(steps[1]).text, 'Query queued…');
  // Reading brings the second step still running: it does not duplicate.
  steps = timelineSteps({steps: [sql(), sql({id: 'i1.3', state: 'running'})], events: [...started, ev('step_completed', 2, 'run_sql')]});
  assert.equal(steps.length, 2); assert.equal(describeStep(steps[1]).text, 'Query queued…');
  // The step_completed of the second arrived, but the reading was delayed (still running): the card shows the real state.
  steps = timelineSteps({steps: [sql(), sql({id: 'i1.3', state: 'running'})], events: [...started, ev('step_completed', 2, 'run_sql'), ev('step_completed', 4, 'run_sql')]});
  assert.equal(steps.length, 2); assert.equal(describeStep(steps[1]).text, 'Executed SQL query');
  // Finished without reading having brought the step: no provisional left.
  assert.equal(timelineSteps({steps: [sql()], events: [...started, ev('step_completed', 2, 'run_sql'), ev('step_completed', 4, 'run_sql')]}).length, 1);
  // Reading failure continues to fail.
  steps = timelineSteps({steps: [sql({state: 'failed'})], events: [ev('step_started', 1, 'run_sql'), ev('step_completed', 2, 'run_sql')]});
  assert.equal(describeStep(steps[0]).text, 'SQL query failed');
});

test('"Executed SQL query" card is closed by default and opens when clicking', () => {
  const steps = [sql()];
  const closed = timelineHtml(view(steps, {running: false}), oneTimelineHelpers);
  assert.match(closed, /Executed SQL query/); assert.match(closed, /data-a="oneTool"/); assert.match(closed, /aria-expanded="false"/);
  assert.ok(!/one-result|<table/.test(closed), 'table does not appear with closed card');
  const open = timelineHtml(view(steps, {running: false, openTools: new Set(['m1:0'])}), oneTimelineHelpers);
  assert.match(open, /<table/); assert.match(open, /one-sql/); assert.match(open, /data-a="oneTool"[^>]*aria-expanded="true"/);
});

test('scrolling: the main area is the container; the column is centralized and the composer is fixed below', () => {
  const one = css('genie-one.css');
  assert.match(one, /\.one-main\{[^}]*overflow:auto/);
  assert.match(one, /\.one-thread\{flex:1 0 auto;overflow:visible/);
  assert.match(one, /\.one-chat-foot\{position:sticky;bottom:0/);
  assert.match(one, /\.one-chat\{min-height:100%/);
  assert.match(readFileSync(new URL('../src/shell/render.js', import.meta.url), 'utf8'), /export function scrollChatToEnd/);
  assert.match(readFileSync(new URL('../src/actions/genie-one.js', import.meta.url), 'utf8'), /scrollChatToEnd\(\);focus\('\[data-one-composer\]'\)/);
});
