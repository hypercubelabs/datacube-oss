// DAT-203: The Tess (#/one) engine is the real Tess: conversations through the Chat API, asks for POST /v1/agents/{test}/invocations,
// watchInvocation tracking (events + live text) and steps by GET /v1/agent-invocations/{id}/steps. Same path as the panel (#/test).
// Nothing is simulated or saved in the browser. The screen reads by synchronous functions (chats, chat) and asks for redesign by onChange.
import {phrase} from '../core/i18n.js';
import {tessChatApi} from './tess-chat-api.js';
import {sourceChips} from './tess-answer.js';
import {approvalDefault} from './tess-prefs.js';
import {timelineSteps, stopSteps} from './tess-steps.js';
import {isTransportError, replyTo, nextRating} from './tess-chat-model.js';

export const PHRASE_LIMIT = 120;
/** The title is the phrase as the person wrote (standard spaces, cut into PHRASE_LIMIT); the screen cuts with ellipsis. */
export const phraseOf = text => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, PHRASE_LIMIT) || phrase('New chat');

const POLL_MS = 1500;
const state = {list: [], listStatus: 'idle', listError: null, convs: new Map(), runs: new Map(), errors: new Map(), unanswered: new Map(), missing: new Set(), labels: new Map(), agent: null, decide: new Set()};
let notify = () => {};
const changed = () => { try { notify(); } catch { /* the screen decides */ } };
const later = typeof requestAnimationFrame === 'function' ? callback => requestAnimationFrame(callback) : callback => setTimeout(callback, 50);
let frame = false;
const soon = () => { if (frame) return; frame = true; later(() => { frame = false; changed(); }); };

async function agent() {
  if (!state.agent) state.agent = await tessChatApi.agent();
  return state.agent;
}
const summaryOf = item => ({id: item.ref.id, title: item.title || phrase('New chat'), pinned: Boolean(item.pinned), unread: false, status: item.running ? 'thinking' : 'idle', updatedAt: item.updatedAt || item.createdAt || ''});

async function resolveLabels(conversation) {
  const sources = (conversation?.messages || []).flatMap(message => message.sources || []);
  if (!sources.some(source => source?.kind === 'dataset' && !state.labels.has(source.resource?.id))) return;
  try { for (const chip of await sourceChips(sources)) if (!chip.name.startsWith('table ')) state.labels.set(chip.id, chip.name); } catch { /* Stay short names */ }
}
const setConversation = conversation => { state.convs.set(conversation.ref.id, conversation); state.missing.delete(conversation.ref.id); };
const nameOf = source => state.labels.get(source?.resource?.id) || `${source?.kind || phrase('object')} ${String(source?.resource?.id || '').slice(0, 8)}`;
const sourcesOf = sources => { const seen = new Set(); return (Array.isArray(sources) ? sources : []).filter(source => source?.resource?.id && !seen.has(source.resource.id) && seen.add(source.resource.id)).map(source => ({id: source.resource.id, name: nameOf(source), kind: source.kind})); };

async function readSteps(run, id) {
  if (run.reading) { run.dirty = true; return; }
  if (!run.invocationId) { run.dirty = true; return; }
  run.reading = true;
  try {
    do {
      run.dirty = false;
      if (state.runs.get(id) !== run) return;
      const invocation = run.invocationId, result = await tessChatApi.steps(invocation, 0, run.controller.signal);
      if (state.runs.get(id) !== run || run.invocationId !== invocation) return;
      run.timeline.steps = result.items;
      soon();
    } while (run.dirty);
  } catch { /* the timeline also comes from the conversation read in polling */ }
  finally { run.reading = false; }
}

function liveDelta(run, id, delta) {
  if (state.runs.get(id) !== run) return;
  if (delta.reset || !run.live || (delta.attempt !== undefined && run.live.attempt !== delta.attempt && !delta.snapshot)) run.live = {text: '', attempt: delta.attempt};
  if (delta.reset) { soon(); return; }
  run.live = delta.snapshot ? {text: delta.text, attempt: delta.attempt} : {text: run.live.text + delta.text, attempt: delta.attempt};
  soon();
}

/** Question that ended without recorded answer; no longer matters if the conversation read later has new message. */
const unansweredOf = id => { const item = state.unanswered.get(id); return item && (state.convs.get(id)?.messages.length ?? 0) <= item.baseCount ? item : null; };

async function execute(id, prompt) {
  const base = state.convs.get(id);
  const run = {controller: new AbortController(), prompt, baseCount: base.messages.length, startedAt: Date.now(), timeline: {events: [], steps: []}, invocationId: null, live: null, reading: false, dirty: false};
  state.runs.set(id, run); state.errors.delete(id); state.unanswered.delete(id); changed();
  const timer = setInterval(async () => {
    try {
      const fresh = await tessChatApi.getConversation(id);
      if (state.runs.get(id) !== run) return;
      if (JSON.stringify(fresh.messages) !== JSON.stringify(state.convs.get(id)?.messages)) { setConversation({...fresh, etag: state.convs.get(id)?.etag ?? fresh.etag}); soon(); }
    } catch { /* the call of invocation counts the actual errors */ }
  }, POLL_MS);
  try {
    const ready = await agent();
    const conversation = await tessChatApi.getConversation(id);
    setConversation(conversation); run.baseCount = Math.min(run.baseCount, conversation.messages.length);
    await tessChatApi.invoke(ready.agent, conversation, {prompt, mode: 'ask', effort: 'auto', sources: []}, run.controller.signal, {
      onAccepted: receipt => { run.invocationId = receipt.ref.id; if (run.stopped) void tessChatApi.cancelInvocation(run.invocationId).catch(() => {}); if (run.dirty) void readSteps(run, id); },
      onEvent: event => { run.timeline.events.push({seq: event.seq, kind: event.kind, payload: event.payload || {}}); soon(); void readSteps(run, id); },
      onDelta: delta => liveDelta(run, id, delta),
    });
  } catch (error) {
    const stopped = run.controller.signal.aborted || error?.name === 'AbortError';
    if (!stopped) state.errors.set(id, error.message);
    // The connection fell before the answer, but the server follows and saves the answer: wait for it instead of showing error.
    if (!stopped && isTransportError(error)) {
      for (let wait = 0; wait < 20 && !run.controller.signal.aborted; wait++) {
        await new Promise(resolve => setTimeout(resolve, 3000));
        try { const fresh = await tessChatApi.getConversation(id); if (replyTo(fresh, prompt)) { state.errors.delete(id); break; } } catch { /* Try again */ }
      }
    }
  } finally {
    clearInterval(timer);
    try { const fresh = await tessChatApi.getConversation(id); setConversation(fresh); await resolveLabels(fresh); } catch { /* Stay what's on the screen */ }
    // DAT-338: The server only saves the question along with the answer. Without it recorded, the question stays on screen and "Try again" knows what to repeat.
    if (state.runs.get(id) === run && state.convs.has(id) && state.convs.get(id).messages.length <= run.baseCount) state.unanswered.set(id, {prompt, stopped: Boolean(run.stopped), baseCount: run.baseCount});
    if (state.runs.get(id) === run) state.runs.delete(id);
    changed(); void oneEngine.loadList({quiet: true});
  }
}

export const oneEngine = {
  onChange(callback) { notify = callback; },
  /** Person's conversations (GET /v1/conversations), first fixed, then the latest. */
  chats() {
    const rows = state.list.map(item => ({...item, status: state.runs.has(item.id) ? 'thinking' : item.status}));
    for (const [id, conv] of state.convs) if (!rows.some(row => row.id === id) && conv.title !== undefined) rows.push({id, title: conv.title || phrase('New chat'), pinned: Boolean(conv.pinned), unread: false, status: state.runs.has(id) ? 'thinking' : 'idle', updatedAt: conv.updatedAt || new Date().toISOString()});
    return rows.map(row => { const open = state.convs.get(row.id); return open?.title ? {...row, title: open.title, pinned: Boolean(open.pinned)} : row; }).sort((a, b) => Number(b.pinned) - Number(a.pinned) || String(b.updatedAt).localeCompare(String(a.updatedAt)));
  },
  listStatus: () => ({status: state.listStatus, error: state.listError}),
  async loadList({quiet = false} = {}) {
    if (!quiet) { state.listStatus = state.list.length ? state.listStatus : 'loading'; changed(); }
    try { const page = await tessChatApi.listConversations({limit: 50}); state.list = page.items.map(summaryOf); state.listStatus = 'ready'; state.listError = null; }
    catch (error) { state.listStatus = 'error'; state.listError = error.message; }
    changed();
  },
  /** Open conversation as the screen draws it, or null while loading, or {missing: true} if it no longer exists for the person. */
  chat(id) {
    const conv = state.convs.get(id);
    if (!conv) return state.missing.has(id) ? {missing: true} : null;
    const run = state.runs.get(id), messages = [];
    for (const message of conv.messages) {
      if (message.role === 'user') messages.push({id: message.id, role: 'user', text: message.content});
      else if (message.role === 'assistant') {
        if (run?.invocationId && message.invocation?.id === run.invocationId) continue;
        messages.push({id: message.id, role: 'assistant', text: message.content, unavailable: Boolean(message.unavailable), feedback: message.feedback === 'good' ? 'up' : message.feedback === 'bad' ? 'down' : null, sources: sourcesOf(message.sources), steps: Array.isArray(message.steps) ? message.steps : [], followUps: message.followUps || []});
      }
    }
    if (run) {
      if (conv.messages.length <= run.baseCount) messages.push({id: 'pending-user', role: 'user', text: run.prompt});
      const live = timelineSteps({steps: run.timeline.steps, events: run.timeline.events});
      messages.push({id: 'live', role: 'assistant', live: true, stopped: Boolean(run.stopped), text: run.live?.text || '', steps: run.stopped ? stopSteps(live) : live, sources: []});
    }
    const unanswered = run ? null : unansweredOf(id);
    if (unanswered) messages.push({id: 'pending-user', role: 'user', text: unanswered.prompt});
    return {id, stopped: Boolean(unanswered?.stopped), title: conv.title || '', pinned: Boolean(conv.pinned), status: run ? 'thinking' : 'idle', share: 'Only me', messages, deciding: state.decide.has(id), error: state.errors.get(id) || null};
  },
  async open(id) {
    if (state.runs.has(id) && state.convs.has(id)) return;
    try { const conversation = await tessChatApi.getConversation(id); setConversation(conversation); await resolveLabels(conversation); }
    catch (error) { if (error?.status === 404 || error?.kind === 'not_found') state.missing.add(id); else state.errors.set(id, error.message); }
    changed();
  },
  /** Creates the conversation with the phrase as a title and starts responding. Returns the id to the screen to open. */
  async start(prompt) {
    const ready = await agent();
    let created = await tessChatApi.createConversation(ready.agent);
    const mode = approvalDefault();
    created = await tessChatApi.patchConversation(created, {title: phraseOf(prompt), ...(mode !== ready.approvalMode ? {approvalMode: mode} : {})}).catch(() => created);
    setConversation(created);
    void execute(created.ref.id, prompt);
    return created.ref.id;
  },
  send(id, prompt) { if (state.runs.has(id)) throw new Error(phrase('Wait for the current answer or stop it first')); void execute(id, prompt); },
  /** Repeat the last question without an answer. */
  retry(id) {
    if (state.runs.has(id)) return;
    const conv = state.convs.get(id), last = [...(conv?.messages || [])].reverse().find(message => message.role === 'user');
    const prompt = unansweredOf(id)?.prompt ?? last?.content;
    if (prompt) void execute(id, prompt);
  },
  async stop(id) {
    const run = state.runs.get(id);
    if (!run) return;
    const invocation = run.invocationId;
    // The card in progress ("Query queued...", "Waiting for computer...") becomes "Stopped" on time without waiting for the server to confirm the cancellation.
    run.stopped = true; changed();
    run.controller.abort();
    if (invocation) { try { await tessChatApi.cancelInvocation(invocation); } catch { /* It's over. */ } }
  },
  async rename(id, title) { const conv = await this._fresh(id); setConversation(await tessChatApi.patchConversation(conv, {title: phraseOf(title)})); changed(); void this.loadList({quiet: true}); },
  async pin(id, pinned) { const conv = await this._fresh(id); setConversation(await tessChatApi.patchConversation(conv, {pinned: Boolean(pinned)})); changed(); void this.loadList({quiet: true}); },
  async remove(id) {
    const conv = await this._fresh(id);
    await tessChatApi.forgetConversation(conv);
    state.convs.delete(id); state.unanswered.delete(id); state.list = state.list.filter(item => item.id !== id); changed();
  },
  async rate(id, messageId, value) {
    const conv = await this._fresh(id), message = conv.messages.find(item => item.id === messageId);
    const current = message?.feedback ?? null, clicked = value === 'up' ? 'good' : 'bad';
    setConversation(await tessChatApi.feedback(conv, messageId, nextRating(current, clicked))); changed();
  },
  /** Ask first: approves or rejects the step in which Tess stopped. */
  async decide(id, stepId, decision) {
    state.decide.add(id); changed();
    try { const conv = await this._fresh(id); setConversation(await tessChatApi.decideStep(conv, stepId, decision)); await resolveLabels(state.convs.get(id)); state.errors.delete(id); }
    catch (error) { state.errors.set(id, error.message); }
    finally { state.decide.delete(id); changed(); }
  },
  error: id => state.errors.get(id) || null,
  clearError(id) { state.errors.delete(id); },
  async _fresh(id) { const conv = await tessChatApi.getConversation(id); setConversation(conv); return conv; },
  /** Just tests: zeros the state. */
  _reset() { state.list = []; state.listStatus = 'idle'; state.convs.clear(); state.runs.clear(); state.errors.clear(); state.unanswered.clear(); state.missing.clear(); state.labels.clear(); state.agent = null; state.decide.clear(); },
};
