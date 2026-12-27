// DAT-203: Tess step time line as the reference shows (Thinking, cards per step, Thought process) and compact fonts.
// Pure functions: receive the steps that the server read (GET /v1/agent-invocations/{id}/steps or those of the saved message) and the invocation events
// (only references: step and tool) and return what to draw. Nothing here interprets content like HTML; The renderer escapes everything.
import {phrase} from '../core/i18n.js';
import {shortName} from './tess-chat-model.js';

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const text = value => (typeof value === 'string' ? value : '');

/** Tool arguments, read from the recorded input (JSON); run_sql guard the pure SQL. */
export function stepArgs(step) {
  const input = text(step?.input).trim();
  if (!input.startsWith('{')) return {};
  try { const value = JSON.parse(input); return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; } catch { return {}; }
}
const quoted = value => { const q = text(value).replace(/\s+/g, ' ').trim(); return q.length > 120 ? q.slice(0, 117) + '…' : q; };
const countOf = step => (Array.isArray(step.found) ? step.found.length : Array.isArray(step.sources) ? step.sources.length : 0);
const NOUN = {semantic_search: 'sources', policy_search: 'policy documents', memory_recall: 'memories', find_tables: 'tables'};

/**
 * * The one-step card: {icon, text, quote, chips, state, running, progress, dot, expandable,
 * tool}. Labels in English, as in the reference; unequivalent tool uses the engraved title or a generic label.
 */
export function describeStep(step) {
  const tool = step?.toolName || '', state = step?.state || 'running', running = state === 'running';
  const args = stepArgs(step), out = {icon: 'tool', text: '', quote: '', chips: [], state, running, progress: false, dot: false, expandable: false, tool};
  const res = args.resource && typeof args.resource === 'object' ? args.resource : null;
  // Stopped by the person: the card that was in progress does not rotate or show the bar.
  if (state === 'stopped') { out.icon = tool === 'run_sql' ? 'sql' : out.icon; out.text = tool === 'run_sql' ? phrase('Query stopped') : phrase('Stopped'); return out; }
  switch (tool) {
    case 'find_tables': case 'semantic_search': case 'policy_search': case 'memory_recall': {
      const n = countOf(step), q = quoted(args.query);
      out.icon = 'search'; out.quote = q;
      out.text = running ? phrase`Searching ${NOUN[tool]} for` : state === 'failed' ? phrase('Search failed for') : n > 0 ? phrase`Found ${plural(n, phrase('result'), phrase('results'))} for` : phrase('No results found for');
      if (!q) out.text = out.text.replace(/ for$/, '');
      if (tool === 'find_tables' && Array.isArray(step.found) && step.found.length && !running) out.chips = step.found.slice(0, 5).map(name => ({name, short: shortName(name), kind: 'table'}));
      break;
    }
    case 'query_objects': {
      const n = Array.isArray(step.sources) ? step.sources.length : 0, type = quoted(args.typeId);
      out.icon = 'ontology';
      out.text = running ? phrase('Searching ontology for') : state === 'failed' ? phrase('Ontology search failed for') : n > 0 ? phrase`Found ${plural(n, phrase('ontology result'), phrase('ontology results'))} for` : phrase('No ontology results found for');
      out.quote = quoted(args.query) || '';
      if (type) out.chips = [{name: type, short: type, kind: 'object-type', count: running || state === 'failed' ? null : n}];
      break;
    }
    case 'object': case 'relation': case 'dataset': case 'saved_query': {
      out.icon = 'table'; out.text = running ? phrase('Reading info for:') : state === 'failed' ? phrase('Could not read info for:') : phrase('Read info for:');
      const name = text(res?.id || res?.name);
      if (name) out.chips = [{name, short: shortName(name), kind: tool === 'dataset' ? 'table' : tool}];
      break;
    }
    case 'run_sql':
      out.icon = 'sql'; out.expandable = true;
      // DAT-176 T4 Part 2: Compute connecting (cold break). The server saves the output of the step as "Waiting for computer..."; the card shows the Tess cube spinning without the query bar.
      if (running && step?.output === 'Waiting for compute…') { out.text = 'Waiting for compute…'; out.dot = true; }
      else if (running) { out.text = phrase('Query queued…'); out.progress = true; out.dot = true; }
      else out.text = state === 'failed' ? phrase('SQL query failed') : state === 'awaiting_approval' ? phrase('SQL query waiting for approval') : phrase('Executed SQL query');
      break;
    case 'propose_action':
      out.icon = 'tool'; out.text = running ? phrase('Preparing an action proposal') : phrase('Proposed an action'); break;
    case 'call_function': {
      out.icon = 'tool'; out.text = running ? phrase('Running function') : state === 'failed' ? phrase('Function failed') : phrase('Ran function');
      const id = text(args.functionId); if (id) out.chips = [{name: id, short: id, kind: 'function'}];
      break;
    }
    default:
      out.text = text(step?.title) || (running ? phrase('Working…') : phrase('Step'));
  }
  return out;
}

/**
 * * The steps to be drawn during execution: those the server has already returned and, for what events have already announced (step_started) and
 * reading has not yet brought, a temporary card with only the tool (the event does not
 * take content). The number of the step in events is not a key: the server also counts internal steps (of the model) and step_started takes the
 * index before the step enters, step_completed the index later. Therefore the pairing is by tool and by count: started, completed and
 * already listed. - provisional = started − max(listados, concluídos) of that tool (never a second card for the step already
 * listed); - the step listed still running that events have already completed (late reading) appears as complete.
 */
export function timelineSteps({steps = [], events = []} = {}) {
  const list = steps.filter(step => step && typeof step === 'object').map(step => ({...step}));
  const started = new Map(), completed = new Map(), order = [], seen = new Set();
  for (const event of events) {
    // The same event can arrive twice (flow reconnection); each sec counts once.
    if (Number.isInteger(event?.seq)) { if (seen.has(event.seq)) continue; seen.add(event.seq); }
    if (!Number.isInteger(Number(event?.payload?.step)) || Number(event.payload.step) < 0) continue;
    const tool = typeof event?.payload?.tool === 'string' ? event.payload.tool : '';
    // The status change of the same step ("Waiting for Compute...", "Running") uses the same event with `status`: it is not a new step (before generating 3 cards "Query Queued...").
    if (event?.kind === 'step_started' && event.payload?.status) continue;
    if (event?.kind === 'step_started') { if (!started.has(tool)) order.push(tool); started.set(tool, (started.get(tool) || 0) + 1); }
    else if (event?.kind === 'step_completed') completed.set(tool, (completed.get(tool) || 0) + 1);
  }
  for (const tool of started.keys()) {
    const mine = list.filter(step => (step.toolName || '') === tool);
    const finished = mine.filter(step => (step.state || 'running') !== 'running').length;
    let stale = Math.max(0, (completed.get(tool) || 0) - finished);
    for (const step of mine) { if (stale > 0 && (step.state || 'running') === 'running') { step.state = 'done'; stale--; } }
  }
  for (const tool of order) {
    const mine = list.filter(step => (step.toolName || '') === tool), listed = mine.length;
    // Read failed server always wins: the tool that already has a failed listed step does not win temporary card ("Query Queued...").
    if (mine.some(step => step.state === 'failed')) continue;
    const missing = started.get(tool) - Math.max(listed, completed.get(tool) || 0);
    for (let n = 0; n < missing; n++) list.push({id: `pending.${tool}.${listed + n}`, kind: 'tool', title: '', state: 'running', toolName: tool, input: '', output: '', sources: []});
  }
  return list;
}

/**
 * * Add two readings of the same steps (the invocation and recorded in conversation) by id: the final state wins running and failed wins everything.
 * It is the order and content of `base`; steps that only exist in `other` do not enter.
 */
export function mergeStepStates(base = [], other = []) {
  const byId = new Map((other || []).filter(step => step && step.id).map(step => [step.id, step]));
  return (base || []).map(step => {
    const twin = step && byId.get(step.id);
    if (!twin || twin.state === step.state) return step;
    if (twin.state === 'failed' || ((step.state || 'running') === 'running' && twin.state)) return {...step, state: twin.state};
    return step;
  });
}

/** "Thinking" while running; then "Thought process" (collected). No steps and no execution, nothing. */
export function timelineHeader({running, count}) {
  if (running) return phrase('Thinking');
  return count > 0 ? phrase('Thought process') : '';
}

const KIND_LABEL = {dataset: phrase('Tables'), object: 'Tess Ontology', document: phrase('Documents'), memory: phrase('Memories')};
/** Compact fonts: "N sources" and source chips grouped by type ("Tess Ontology (1)"). Each quote counts once. */
export function sourceSummary(sources) {
  const seen = new Set(), groups = new Map();
  for (const source of Array.isArray(sources) ? sources : []) {
    const id = source?.resource?.id;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const label = KIND_LABEL[source.kind] || phrase('Other');
    groups.set(label, (groups.get(label) || 0) + 1);
  }
  return {count: seen.size, label: seen.size ? plural(seen.size, phrase('source'), phrase('sources')) : '', origins: [...groups].map(([name, n]) => ({name, count: n, text: `${name} (${n})`}))};
}

/**
 * * The "stop" mark of a message. It is valid for three ways, because the card changes font during and after the Stop (live time line, recorded message,
 * reread conversation): the timeline marked, the call id stopped, or the pending stop of the last reply (when the message does not yet bring the invocation id).
 * No event or reading arrives after the Stop undoes it; only the next send (stopPending returns to false).
 */
export function wasStopped(tc, message, lastAssistantId) {
  if (!tc || !message) return false;
  return Boolean(tc.timeline?.stopped || (message.invocation?.id && tc.stoppedInvocations?.includes(message.invocation.id)) || (tc.stopPending && message.id === lastAssistantId));
}

/** Stop accepted: Every card that has not finished (in progress, waiting for approval, in line or waiting for compute) becomes "stopped" on time without expecting event. */
export function stopSteps(steps = []) {
  return (steps || []).map(step => step && typeof step === 'object' && !['done', 'failed', 'stopped'].includes(step.state || 'running') ? {...step, state: 'stopped'} : step);
}
