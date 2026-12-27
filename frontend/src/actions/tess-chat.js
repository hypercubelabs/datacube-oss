// Tess chat: the panel opened by the top button on every screen, the full page (#/tess), the history, Tess settings and Customizations.
// State in S.ui.tessChat (src/core/tess-chat-state.js); renderers in src/components/tess-chat.js; calls in src/services/tess-chat-api.js.
import {phrase} from '../core/i18n.js';
import {S} from '../core/store.js';
import {tcState} from '../core/tess-chat-state.js';
import {render} from '../shell/render.js';
import {toast} from '../ui/toast.js';
import {focus} from '../core/utils.js';
import {tessChatApi} from '../services/tess-chat-api.js';
import {tessStatus} from '../services/tess-status.js';
import {approvalDefault, saveTessPreference} from '../services/tess-prefs.js';
import {sourceChips} from '../services/tess-answer.js';
import {recents} from '../services/recents.js';
import {workspaceApi} from '../services/workspace-api.js';
import {filesApi, fileResourceId} from '../services/files-api.js';
import {sessionInfo} from '../core/session-info.js';
import {tessRoutingApi} from '../services/tess-routing.js';
import {parseCommand, memoryEditBody} from '../services/tess-chat-bodies.js';
import {toggledOpen, stepCsv, titleOf, menuTrigger, insertMention, insertCommand, routeLabel, nextRating, debugInfo, pendingStep, isTransportError, replyTo} from '../services/tess-chat-model.js';
import {commandRows, atRows} from '../components/tess-chat.js';
import {panelShown} from '../shell/tess-chat-mount.js';

const INSTRUCTIONS_FILE = '.assistant_instructions.md';
// The browser can fire a late `change` on the textarea that is being replaced and bring the sent text back: the field is emptied first.
const clearComposer = () => { const field = document.querySelector('textarea[data-tc-input]'); if (field) field.value = ''; };
// How often the panel rereads the conversation while Tess runs, to draw the step cards live ("Running" until the step ends).
export const POLL_MS = 1500;
let runController = null, pollTimer = null, searchTimer = null, listToken = 0;

// ---------- loading ----------
async function loadAgent() {
  const tc = tcState();
  if (tc.agent) return tc.agent;
  try { tc.agent = await tessChatApi.agent(); tc.agentError = null; } catch (error) { tc.agentError = error.message; throw error; }
  return tc.agent;
}
async function refreshList({append = false} = {}) {
  const tc = tcState(), token = ++listToken, list = tc.list;
  if (!append) list.status = list.items.length ? list.status : 'loading';
  if (!append) render();
  try {
    const page = await tessChatApi.listConversations({q: list.q, cursor: append ? list.nextCursor : undefined});
    if (token !== listToken) return;
    list.items = append ? [...list.items, ...page.items] : page.items;
    list.nextCursor = page.nextCursor; list.status = 'ready'; list.error = null;
    for (const item of page.items) if (tc.tabs.includes(item.ref.id)) tc.tabTitles[item.ref.id] = titleOf(item);
  } catch (error) {
    if (token !== listToken) return;
    list.status = 'error'; list.error = error.message;
  }
  render();
}
function loadRecentObjects() {
  try {
    tcState().recentObjects = recents.list({}).map(row => ({id: row.resource.id, name: row.resource.name, type: row.resource.type, href: row.destination})).filter(row => row.name);
  } catch { tcState().recentObjects = []; }
}
// Names for the objects an answer used (tables the person can list); the others keep a short honest name.
async function resolveLabels(conversation) {
  const tc = tcState(), sources = (conversation?.messages || []).flatMap(message => message.sources || []);
  if (!sources.some(source => source?.kind === 'dataset' && !tc.labels.has(source.resource?.id))) return;
  try {
    for (const chip of await sourceChips(sources)) if (!chip.name.startsWith('table ')) tc.labels.set(chip.id, {name: chip.name, href: '#/catalog?table=' + encodeURIComponent(chip.name)});
    render();
  } catch { /* keeps the short names */ }
}
// Tabs: every conversation shown in the panel is an open tab; closing a tab never deletes the chat.
function trackTab(conversation) {
  const tc = tcState(), id = conversation?.ref?.id;
  if (!id) return;
  if (!tc.tabs.includes(id)) tc.tabs.push(id);
  tc.tabTitles[id] = titleOf(conversation);
}
function dropTab(id) {
  const tc = tcState(), at = tc.tabs.indexOf(id);
  if (at < 0) return -1;
  tc.tabs.splice(at, 1); delete tc.tabTitles[id];
  return at;
}
function setConversation(conversation) {
  const tc = tcState();
  if (tc.conv?.ref.id !== conversation.ref.id) tc.older = {id: conversation.ref.id, items: [], nextBefore: null, status: 'idle'};
  tc.conv = conversation; tc.convError = null;
  trackTab(conversation);
  void resolveLabels(conversation);
  void loadRoutings(conversation);
}
// ADR-27: the "Answered by" line of the last answers. A conversation read later does not carry the routing, so it is read once from the receipt.
async function loadRoutings(conversation) {
  const tc = tcState();
  const ids = conversation.messages.filter(m => m.role === 'assistant' && m.invocation?.id).slice(-3).map(m => m.invocation.id).filter(id => !(id in tc.routing));
  let changed = false;
  for (const id of ids) {
    tc.routing[id] = null;
    try { tc.routing[id] = await tessChatApi.invocationRouting(id); changed ||= tc.routing[id] !== null; } catch { /* the line is optional */ }
  }
  if (changed && tc.conv?.ref.id === conversation.ref.id) render();
}
// What this person may choose: the model, when the workspace lets people choose.
async function loadChoice() {
  const tc = tcState();
  if (tc.choice !== null) return;
  tc.choice = false;
  tc.choice = (await tessRoutingApi.personChoice()) ?? false;
  if (!tc.choice?.allow) tc.model = '';
  render();
}
// Earlier messages than the recent window: read page by page when the person scrolls to the top. What is on screen stays; the scroll position is kept.
export function hasOlder(tc) {
  const total = tc.conv?.messageCount ?? 0, loaded = (tc.conv?.messages?.length ?? 0) + (tc.older.id === tc.conv?.ref.id ? tc.older.items.length : 0);
  return Boolean(tc.conv) && total > loaded;
}
// After the Stop the server still closes the answer (text "Stopped before the step ran" and closed steps); the reading at the time of the Stop
// brought the temporary text ("Waiting for computer..."), which was on the screen until it reloaded. Reread the conversation until the last answer is not open.
async function rereadAfterStop(conversationId) {
  const open = conv => ([...(conv?.messages || [])].reverse().find(m => m.role === 'assistant')?.steps || []).some(step => !['done', 'failed', 'stopped'].includes(step?.state || 'running'));
  for (let attempt = 0; attempt < 12; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 600));
    const tc = tcState();
    // A new submission (stopPending goes back to false) or other open conversation closes the rereading; the still stopped sending only postpones.
    if (!conversationId || tc.conv?.ref.id !== conversationId || !tc.stopPending) return;
    if (tc.busy) continue;
    let fresh;
    try { fresh = await tessChatApi.getConversation(conversationId); } catch { return; }
    if (tc.conv?.ref.id !== conversationId || tc.busy || !tc.stopPending) return;
    if (!open(fresh) || attempt === 11) { setConversation(fresh); render(); return; }
  }
}
async function loadOlder() {
  const tc = tcState(), id = tc.conv?.ref.id, older = tc.older;
  if (!id || older.id !== id || older.status === 'loading' || !hasOlder(tc)) return;
  const before = older.items.length ? older.nextBefore : Math.max(1, tc.conv.messageCount - tc.conv.messages.length + 1);
  if (!before || before <= 1 && older.items.length) return;
  older.status = 'loading'; render();
  try {
    const page = await tessChatApi.listMessages(id, {before});
    if (tc.conv?.ref.id !== id) return;
    const seen = new Set([...older.items, ...tc.conv.messages].map(m => m.id));
    older.items = [...page.items.filter(m => !seen.has(m.id)), ...older.items]; older.nextBefore = page.nextBefore; older.status = 'idle';
    const box = document.querySelector('.tc-body');
    tc.anchor = box ? {top: box.scrollTop, height: box.scrollHeight} : null;
  } catch (error) { older.status = 'error'; toast(error.message, true); }
  render();
}
async function initialize() {
  const tc = tcState();
  loadRecentObjects();
  void refreshList();
  try { await loadAgent(); } catch { /* shown in the panel */ }
  render();
  void loadChoice();
}
async function openConversation(id) {
  const tc = tcState();
  if (tc.busy) { toast(phrase('Stop the current answer first.'), true); return; }
  try { setConversation(await tessChatApi.getConversation(id)); tc.runError = null; tc.pending = ''; tc.menu = null; tc.draft = ''; }
  catch (error) { tc.convError = error.message; dropTab(id); }
  clearComposer();
  render(); focus('[data-focus="tc-prompt"]');
}
function newConversation() {
  const tc = tcState();
  if (tc.busy) { toast(phrase('Stop the current answer first.'), true); return; }
  Object.assign(tc, {conv: null, convError: null, draft: '', mentions: [], pending: '', runError: null, menu: null, queue: []});
  clearComposer();
  render(); focus('[data-focus="tc-prompt"]');
}

// ---------- sending ----------
function stopTimers() { clearInterval(pollTimer); pollTimer = null; }
function startTimers() {
  stopTimers();
  pollTimer = setInterval(async () => {
    const tc = tcState();
    if (!tc.busy || !tc.conv) return;
    try {
      const fresh = await tessChatApi.getConversation(tc.conv.ref.id);
      if (!tc.busy) return;
      const changed = JSON.stringify(fresh.messages) !== JSON.stringify(tc.conv.messages);
      if (changed) { setConversation({...fresh, etag: tc.conv.etag}); if (fresh.messages.some(m => m.role === 'user' && m.content === tc.pending)) tc.pending = ''; render(); }
    } catch { /* the invocation call reports real failures */ }
  }, POLL_MS);
}
const mentionRefs = text => tcState().mentions.filter(item => text.includes('@' + item.name)).map(item => { try { return recents.resolve(item.id)?.datasetRef; } catch { return null; } }).filter(Boolean);

// DAT-174: the text of the answer enters as the model writes (ephemeral sheet; the final text comes from the receipt). Redesigns at most once per frame.
let liveFrame = 0;
function liveDelta(mine, delta) {
  const tc = tcState();
  if (runController !== mine || !tc.busy) return;
  if (delta.reset || !tc.live || (delta.attempt !== undefined && tc.live.attempt !== delta.attempt && !delta.snapshot)) tc.live = {text: '', attempt: delta.attempt};
  if (delta.reset) { scheduleLiveRender(); return; }
  tc.live = delta.snapshot ? {text: delta.text, attempt: delta.attempt} : {text: tc.live.text + delta.text, attempt: delta.attempt};
  scheduleLiveRender();
}
function scheduleLiveRender() {
  if (liveFrame) return;
  const later = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : callback => setTimeout(callback, 50);
  liveFrame = later(() => { liveFrame = 0; render(); });
}

// DAT-203: Each durable event of the invocation (only references) redesigns the temporary card of the step and asks the server for details of the steps
// (label, query, tables). One reading at a time; if you arrive event while reading, read again when you finish.
let stepsReading = false, stepsDirty = false;
function timelineEvent(mine, event) {
  const tc = tcState();
  if (runController !== mine || !tc.busy || !tc.timeline || !event || typeof event !== 'object') return;
  tc.timeline.events.push({seq: event.seq, kind: event.kind, payload: event.payload || {}});
  scheduleLiveRender();
  void readSteps(mine);
}
async function readSteps(mine) {
  const tc = tcState();
  if (stepsReading) { stepsDirty = true; return; }
  if (!tc.invocationId) { stepsDirty = true; return; }
  stepsReading = true;
  try {
    do {
      stepsDirty = false;
      if (runController !== mine || !tc.busy || !tc.timeline) return;
      const id = tc.invocationId, result = await tessChatApi.steps(id, 0, mine.signal);
      if (runController !== mine || !tc.busy || !tc.timeline || tc.invocationId !== id) return;
      tc.timeline.steps = result.items;
      scheduleLiveRender();
    } while (stepsDirty);
  } catch { /* the timeline also comes from the conversation read in polling */ }
  finally { stepsReading = false; }
}

async function send(raw) {
  const tc = tcState(), text = String(raw ?? '').trim();
  if (!text) return;
  if (tc.busy) { tc.queue.push({text, sources: mentionRefs(text)}); tc.draft = ''; tc.mentions = []; clearComposer(); render(); focus('[data-focus="tc-prompt"]'); return; }
  if (pendingStep(tc.conv)) { toast(phrase('Approve or reject the pending step first.'), true); return; }
  let command;
  try { command = parseCommand(text); } catch (error) { toast(error.message, true); return; }
  if (tessStatus.isOff() && await tessStatus.refresh({force: true}) === 'off') { toast(phrase('Tess is turned off'), true); render(); return; }
  tc.history.push(text); tc.historyIndex = -1;
  const sources = mentionRefs(text);
  Object.assign(tc, {runError: null, pending: text, draft: '', mentions: [], busy: true, startedAt: Date.now(), menu: null});
  runController = new AbortController();
  const mine = runController;
  clearComposer(); render(); startTimers();
  try {
    const agent = await loadAgent();
    if (!tc.conv) {
      const created = await tessChatApi.createConversation(agent.agent, mine.signal);
      const mode = approvalDefault();
      setConversation(mode && mode !== agent.approvalMode ? await tessChatApi.patchConversation(created, {approvalMode: mode}).catch(() => created) : created);
      const label = routeLabel(S.ui.route);
      if (label) tc.origins[created.ref.id] = label;
    }
    tc.live = null; tc.invocationId = null; tc.stopPending = false; tc.timeline = {events: [], steps: []};
    const answer = await tessChatApi.invoke(agent.agent, tc.conv, {prompt: command.prompt, mode: command.mode, effort: tc.effort, sources, model: tc.choice?.allow ? tc.model : ''}, mine.signal, {
      onAccepted: receipt => { if (runController === mine) { tc.invocationId = receipt.ref.id; if (tc.stopPending) tc.stoppedInvocations = [...(tc.stoppedInvocations || []), receipt.ref.id].slice(-20); if (stepsDirty) void readSteps(mine); } },
      onDelta: delta => liveDelta(mine, delta),
      onEvent: event => timelineEvent(mine, event),
    });
    if (answer?.ref?.id && answer.routing) tc.routing[answer.ref.id] = answer.routing;
    setConversation(await tessChatApi.getConversation(tc.conv.ref.id));
    tc.pending = '';
  } catch (error) {
    const stopped = mine.signal.aborted || error?.name === 'AbortError';
    if (!stopped) tc.runError = error.message;
    if (tc.conv) {
      try {
        let fresh = await tessChatApi.getConversation(tc.conv.ref.id);
        // The connection (or a proxy) gave up before the server's reply, but the server keeps working and records its answer: wait for it
        // instead of showing an error for a question that is being answered.
        for (let wait = 0; !stopped && isTransportError(error) && !replyTo(fresh, command.prompt) && wait < 20 && !mine.signal.aborted; wait++) {
          await new Promise(resolve => setTimeout(resolve, 3000));
          fresh = await tessChatApi.getConversation(tc.conv.ref.id);
        }
        setConversation(fresh);
        if (fresh.messages.some(m => m.role === 'user' && m.content === command.prompt)) tc.pending = '';
        if (!stopped && isTransportError(error) && replyTo(fresh, command.prompt)) tc.runError = null;
      } catch { /* keeps what is on screen */ }
    }
  } finally {
    stopTimers(); tc.busy = false; tc.live = null; tc.invocationId = null; tc.timeline = null; if (runController === mine) runController = null;
  }
  render(); void refreshList();
  const next = tc.queue.shift();
  if (next) { tc.mentions = []; void send(next.text); }
  else focus('[data-focus="tc-prompt"]');
}

// Ask first: the person decides on the step Tess stopped at. The server continues (or ends) the turn and answers with the conversation.
async function decideStep(stepId, decision) {
  const tc = tcState();
  if (tc.busy || !tc.conv) return;
  Object.assign(tc, {runError: null, busy: true, startedAt: Date.now(), menu: null});
  runController = new AbortController();
  const mine = runController;
  render(); startTimers();
  try {
    const fresh = await tessChatApi.getConversation(tc.conv.ref.id);
    setConversation(await tessChatApi.decideStep(fresh, stepId, decision));
  } catch (error) {
    tc.runError = error.message;
    try { setConversation(await tessChatApi.getConversation(tc.conv.ref.id)); } catch { /* keeps what is on screen */ }
  } finally {
    stopTimers(); tc.busy = false; if (runController === mine) runController = null;
  }
  render(); void refreshList();
}

// ---------- instructions and memories ----------
async function findInstructions(folderOf) {
  try {
    const roots = await workspaceApi.roots();
    const folder = folderOf(roots);
    if (!folder) return {status: 'ready', file: null};
    const rows = await workspaceApi.list(folder.id);
    const file = rows.find(row => row.name === INSTRUCTIONS_FILE && row.kind === 'file');
    return {status: 'ready', file: file ? {name: file.name, path: file.path || `${folder.path || ''}/${file.name}`, href: '#/editor?id=' + encodeURIComponent(fileResourceId(file.id))} : null};
  } catch (error) { return {status: 'error', error: error.message}; }
}
export async function loadInstructions() {
  const tc = tcState();
  tc.instructions = {user: {status: 'loading'}, workspace: {status: 'loading'}};
  render();
  const [user, workspace] = await Promise.all([findInstructions(r => r.home), findInstructions(r => r.root)]);
  tc.instructions = {user, workspace};
  render();
}
export async function loadMemories() {
  const tc = tcState(), filter = tc.memFilter;
  tc.mem = {items: tc.mem.items, status: 'loading', error: null}; tc.memEdit = tc.memConfirm = tc.memHistory = null;
  render();
  try { const page = await tessChatApi.listMemories(filter); if (tc.memFilter === filter) tc.mem = {items: page.items, status: 'ready', error: null}; }
  catch (error) { if (tc.memFilter === filter) tc.mem = {items: [], status: 'error', error: error.message}; }
  render();
}
const memoryById = id => tcState().mem.items.find(item => item.ref.id === id);
async function memoryCall(work) {
  const tc = tcState();
  try { await work(); tc.mem.error = null; } catch (error) { tc.mem.error = error.message; }
  await loadMemories();
}

// ---------- conversation helpers ----------
async function withEtag(id) { const tc = tcState(); return tc.conv?.ref.id === id && tc.conv.etag ? tc.conv : tessChatApi.getConversation(id); }
async function changeConversation(id, changes) {
  const tc = tcState();
  try {
    const updated = await tessChatApi.patchConversation(await withEtag(id), changes);
    if (tc.conv?.ref.id === id) tc.conv = {...tc.conv, ...updated};
  } catch (error) { toast(error.message, true); }
  await refreshList();
}
const lastAssistant = () => [...(tcState().conv?.messages || [])].reverse().find(m => m.role === 'assistant');
async function copy(text, done = phrase('Copied')) { try { await navigator.clipboard.writeText(text); toast(done); } catch { toast(phrase('Select the text and copy it'), true); } }
const closeMenu = () => { const tc = tcState(); if (tc.menu || tc.confirmDelete || tc.renaming) { tc.menu = null; tc.confirmDelete = null; tc.renaming = null; return true; } return false; };
const toggleMenu = (type, extra = {}) => { const tc = tcState(); tc.menu = tc.menu?.type === type && (extra.id ?? null) === (tc.menu.id ?? null) ? null : {type, ...extra}; tc.menuIndex = 0; render(); };

async function savePreference(patch) {
  render();
  try { await saveTessPreference(patch); } catch (error) { toast(error.message, true); }
  render();
}
// The top button can be pressed while the app is still starting (the first screen is drawn, the router has not finished). Such a press is
// remembered and the panel opens the moment the app is ready; it is never lost and never toggles twice.
// A page that re-draws while it loads can leave the panel out of the DOM although it is open: one more draw on the next frame puts it there.
function settleOpen() {
  const check = () => { if (tcState().open && panelShown() && !document.querySelector('[data-tess-panel]')) render(); };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(check); else setTimeout(check, 0);
}
export const tessBoot = {ready: false, wanted: null};
export function tessChatReady() {
  tessBoot.ready = true;
  const wanted = tessBoot.wanted; tessBoot.wanted = null;
  if (wanted === null || S.ui.route === 'tess') return;
  const tc = tcState();
  tc.open = wanted; tc.menu = null;
  if (tc.open) void initialize();
  render();
  if (tc.open) { focus('[data-focus="tc-prompt"]'); settleOpen(); }
}
export const TCHA = {
  tcToggle() {
    const tc = tcState();
    if (S.ui.route === 'tess') return;
    if (!tessBoot.ready) { tessBoot.wanted = !(tessBoot.wanted ?? panelShown()); return; }
    // What the press does follows what is on screen, never a stale flag: a panel nobody sees is opened, not "closed".
    tc.open = toggledOpen(panelShown()); tc.menu = null;
    if (tc.open) void initialize();
    render();
    if (tc.open) { focus('[data-focus="tc-prompt"]'); settleOpen(); }
  },
  tcClose() { const tc = tcState(); tc.open = false; tc.menu = null; render(); },
  tcExpand() { const tc = tcState(); tc.returnHash = location.hash || '#/home'; location.hash = '#/tess' + (tc.conv ? '?conversation=' + encodeURIComponent(tc.conv.ref.id) : ''); },
  tcExit() { const tc = tcState(), back = tc.returnHash, id = S.ui.one?.sub === 'chat' ? S.ui.one.chatId : null; tc.open = !/^#\/editor/.test(back || ''); tc.returnHash = ''; location.hash = back && !back.startsWith('#/tess') ? back : '#/home'; if (id && tc.conv?.ref.id !== id) void openConversation(id); },
  tcNew: newConversation,
  tcHistory() { const tc = tcState(); const opening = tc.menu?.type !== 'history'; toggleMenu('history'); if (opening) { void refreshList(); setTimeout(() => focus('[data-focus="tc-search"]')); } },
  tcMore() { toggleMenu('more'); },
  tcReloadList() { void refreshList(); },
  tcMoreList() { void refreshList({append: true}); },
  tcLoadOlder() { void loadOlder(); },
  tcOpenChat(el) { void openConversation(el.dataset.id); },
  tcTabOpen(el) { if (tcState().conv?.ref.id !== el.dataset.id) void openConversation(el.dataset.id); },
  // × closes the tab only. The active one hands over to its neighbor; with no tab left the panel shows a new chat.
  tcTabClose(el) {
    const tc = tcState(), id = el.dataset.id;
    if (tc.busy && (!id || tc.conv?.ref.id === id)) { toast(phrase('Stop the current answer first.'), true); return; }
    if (!id) { const last = tc.tabs.at(-1); if (last) void openConversation(last); else render(); return; }
    const at = dropTab(id), active = tc.conv?.ref.id === id;
    if (tc.menu?.id === id) tc.menu = null;
    if (!active) { render(); return; }
    const next = tc.tabs[Math.min(at, tc.tabs.length - 1)];
    if (next) void openConversation(next); else newConversation();
  },
  tcItemMenu(el) { toggleMenu('item', {id: el.dataset.id}); },
  tcPin(el) { const item = tcState().list.items.find(row => row.ref.id === el.dataset.id); tcState().menu = null; return changeConversation(el.dataset.id, {pinned: !item?.pinned}); },
  tcRename(el) { const tc = tcState(); tc.renaming = el.dataset.id; tc.menu = null; render(); focus('[data-focus="tc-rename"]'); },
  tcRenameCancel() { tcState().renaming = null; render(); },
  async tcCopyChat(el) {
    const tc = tcState(); tc.menu = null; render();
    try {
      const source = await tessChatApi.getConversation(el.dataset.id), last = source.messages.at(-1);
      if (!last) { toast(phrase('This chat is empty: nothing to copy.'), true); return; }
      const copy = await tessChatApi.forkConversation(source, last.id);
      await refreshList(); await openConversation(copy.ref.id);
    } catch (error) { toast(error.message, true); }
  },
  tcDelete(el) { const tc = tcState(); tc.menu = null; tc.confirmDelete = el.dataset.id; render(); },
  tcDeleteCancel() { tcState().confirmDelete = null; render(); },
  async tcDeleteConfirm(el) {
    const tc = tcState(), id = el.dataset.id;
    tc.confirmDelete = null;
    try {
      await tessChatApi.forgetConversation(await withEtag(id));
      if (tc.conv?.ref.id === id) { tc.busy = false; Object.assign(tc, {conv: null, pending: '', runError: null}); }
      dropTab(id);
      toast(phrase('Chat deleted'));
    } catch (error) { toast(error.message, true); }
    await refreshList();
  },
  tcSteps(el) { const set = tcState().openSteps; set.has(el.dataset.id) ? set.delete(el.dataset.id) : set.add(el.dataset.id); render(); },
  tcTool(el) { const set = tcState().openTools; set.has(el.dataset.id) ? set.delete(el.dataset.id) : set.add(el.dataset.id); render(); },
  tcStepApprove(el) { return decideStep(el.dataset.id, 'approve'); },
  tcStepReject(el) { return decideStep(el.dataset.id, 'reject'); },
  // "Add instructions file": creates the empty Markdown file through the Workspace API (User: your Home; Workspace: the root, admins only) and
  // opens it in the file editor, as the reference product does. Tess reads the file from its fixed path at the start of every conversation.
  async tcAddInstructions(el) {
    const tc = tcState(), scope = el.dataset.value;
    if (!['user', 'workspace'].includes(scope) || (scope === 'workspace' && !sessionInfo.isAdmin()) || tc.instructions[scope]?.creating) return;
    tc.instructions[scope] = {...tc.instructions[scope], creating: true};
    try {
      const roots = await workspaceApi.roots(), folder = scope === 'user' ? roots.home : roots.root;
      if (!folder) throw new Error(scope === 'user' ? phrase('Your Home folder is unavailable.') : phrase('The workspace folder is unavailable.'));
      const {doc} = await filesApi.create({name: INSTRUCTIONS_FILE, parentId: folder.id});
      tc.dialog = null; render();
      location.hash = '#/editor?id=' + encodeURIComponent(fileResourceId(doc.ref.id));
    } catch (error) {
      toast(error.message, true);
      void loadInstructions();
    }
  },
  // Download CSV of a run_sql step: only the rows the step carries (the first 100), built in the browser.
  tcCsv(el) {
    const step = tcState().conv?.messages.flatMap(m => m.steps || []).find(item => item.id === el.dataset.id);
    tcState().menu = null; render();
    if (!step?.table) return;
    const url = URL.createObjectURL(new Blob([stepCsv(step.table)], {type: 'text/csv'})), link = document.createElement('a');
    link.href = url; link.download = 'tess-result.csv'; document.body.appendChild(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  },
  tcCopyText(el) { return copy(el.dataset.value); },
  tcCopyAnswer(el) { const m = tcState().conv?.messages.find(item => item.id === el.dataset.id); return m && copy(m.content); },
  tcMsgMenu(el) { toggleMenu('msg', {id: el.dataset.id}); },
  tcDebug(el) { const tc = tcState(); tc.menu = null; render(); return copy(debugInfo(tc.conv, tc.conv?.messages.find(m => m.id === el.dataset.id)), phrase('Debug info copied')); },
  async tcFork(el) {
    const tc = tcState(); tc.menu = null;
    try { const copy = await tessChatApi.forkConversation(tc.conv, el.dataset.id); await refreshList(); await openConversation(copy.ref.id); } catch (error) { toast(error.message, true); render(); }
  },
  async tcRate(el) {
    const tc = tcState(), message = tc.conv?.messages.find(item => item.id === el.dataset.id);
    if (!message) return;
    try { const updated = await tessChatApi.feedback(tc.conv, message.id, nextRating(message.feedback || null, el.dataset.value)); tc.conv = {...updated}; } catch (error) { toast(error.message, true); }
    render();
  },
  tcRegenerate() { const last = [...(tcState().conv?.messages || [])].reverse().find(m => m.role === 'user'); if (last) return send(last.content); },
  tcFollow(el) { const text = lastAssistant()?.followUps?.[Number(el.dataset.index)]; if (text) return send(text); },
  tcSuggest(el) { return send(el.dataset.value); },
  tcStop() {
    const tc = tcState();
    const invocationId = tc.invocationId;
    if (invocationId) tc.stoppedInvocations = [...(tc.stoppedInvocations || []), invocationId].slice(-20);
    tc.stopPending = true; // until next shipment: events and readings that arrive after do not undo the Stop
    if (tc.timeline) tc.timeline.stopped = true; // every non-terminal card becomes "stopped" on time (Query stopped), without expecting event
    runController?.abort();
    render();
    // DAT-174: with the invocation id, for the proper route (If-Match of the receipt version). Without id yet, the way before, through the conversation.
    const conversationId = tc.conv?.ref.id;
    if (invocationId) tessChatApi.cancelInvocation(invocationId).then(() => rereadAfterStop(conversationId)).catch(error => toast(error.message, true));
    // The server wants the ETag of the conversation as it is now, so it is read again before stopping.
    else if (tc.conv) tessChatApi.getConversation(tc.conv.ref.id).then(fresh => tessChatApi.cancel(fresh)).then(() => rereadAfterStop(conversationId)).catch(error => toast(error.message, true));
    tc.queue = [];
  },
  tcRetryAgent() { tcState().agent = null; void initialize(); },
  tcApprovalMenu(el) { toggleMenu('approval', {id: el.dataset.id || 'run'}); },
  tcCsvMenu(el) { toggleMenu('csv', {id: el.dataset.id}); },
  tcPlusMenu() { toggleMenu('plus'); },
  tcEffortMenu() { toggleMenu('effort'); },
  tcEffort(el) { const tc = tcState(); tc.effort = el.dataset.value; tc.menu = null; render(); focus('[data-focus="tc-prompt"]'); },
  tcAddContext() {
    const tc = tcState(); tc.menu = {type: 'at', category: undefined}; tc.menuQuery = ''; tc.menuIndex = 0; loadRecentObjects();
    if (!/(^|\s)@$/.test(tc.draft)) tc.draft += (tc.draft && !/\s$/.test(tc.draft) ? ' ' : '') + '@';
    render(); focus('[data-focus="tc-prompt"]');
  },
  tcAtCategory(el) { const tc = tcState(); tc.menu = {type: 'at', category: el.dataset.value || undefined}; tc.menuIndex = 0; render(); focus('[data-focus="tc-prompt"]'); },
  tcPickObject(el) { pickObject(Number(el.dataset.index)); },
  tcPickCommand(el) { pickCommand(el.dataset.value); },
  tcOpenSettings() { const tc = tcState(); tc.menu = null; tc.dialog = 'settings'; render(); focus('.tc-dialog [data-a="tcCloseDialog"]'); },
  tcOpenHelp() { const tc = tcState(); tc.menu = null; tc.dialog = 'help'; render(); focus('.tc-dialog [data-a="tcCloseDialog"]'); },
  tcOpenCustomizations() { const tc = tcState(); tc.menu = null; tc.returnHash = tc.returnHash || location.hash || '#/home'; location.hash = '#/tess/customizations?tab=instructions'; },
  tcCloseDialog() { tcState().dialog = null; render(); },
  tcMemoryFilter(el) { tcState().memFilter = el.dataset.value; void loadMemories(); },
  tcMemoryEdit(el) { const tc = tcState(); tc.memEdit = el.dataset.id; render(); focus('[data-focus="tc-memory-text"]'); },
  tcMemoryEditCancel() { tcState().memEdit = null; render(); },
  tcMemoryForget(el) { const tc = tcState(); tc.memConfirm = el.dataset.id; render(); },
  tcMemoryForgetCancel() { tcState().memConfirm = null; render(); },
  tcMemoryForgetConfirm(el) { const memory = memoryById(el.dataset.id); if (memory) return memoryCall(() => tessChatApi.forgetMemory(memory)); },
  tcMemoryDecide(el) { const memory = memoryById(el.dataset.id); if (memory) return memoryCall(() => tessChatApi.decide(memory, el.dataset.value)); },
  async tcMemoryHistory(el) {
    const tc = tcState(), memory = memoryById(el.dataset.id);
    if (!memory) return;
    if (tc.memHistory?.id === memory.ref.id) { tc.memHistory = null; render(); return; }
    tc.memHistory = {id: memory.ref.id, status: 'loading', items: [], decisions: []}; render();
    try { const value = await tessChatApi.memoryHistory(memory); tc.memHistory = {id: memory.ref.id, status: 'ready', items: value.items, decisions: value.decisions || []}; }
    catch (error) { tc.memHistory = {id: memory.ref.id, status: 'error', error: error.message, items: [], decisions: []}; }
    render();
  },
};
function pickObject(index) {
  const tc = tcState(), row = atRows(tc)[index];
  if (!row) return;
  tc.draft = insertMention(tc.draft, row.name); tc.mentions.push(row); tc.menu = null; tc.menuQuery = '';
  render(); focus('[data-focus="tc-prompt"]');
}
function pickCommand(name) {
  const tc = tcState();
  tc.draft = insertCommand(tc.draft, name); tc.menu = null;
  render(); focus('[data-focus="tc-prompt"]');
}

export const TCHI = {
  tcModel(el) { const tc = tcState(); tc.model = el.value; render(); focus('[data-focus="tc-prompt"]'); },
  tcDraft(el) {
    if (!el.isConnected) return;
    const tc = tcState();
    tc.draft = el.value;
    const trigger = menuTrigger(el.value, el.selectionStart ?? el.value.length);
    const same = (!trigger && !['slash', 'at'].includes(tc.menu?.type)) || (trigger && tc.menu?.type === trigger.type && tc.menuQuery === trigger.query);
    if (same) return;
    if (trigger) { if (trigger.type === 'at') loadRecentObjects(); tc.menu = {type: trigger.type, category: trigger.type === 'at' && tc.menu?.type === 'at' ? tc.menu.category : undefined}; tc.menuQuery = trigger.query; tc.menuIndex = 0; }
    else { tc.menu = null; tc.menuQuery = ''; }
    render();
  },
  tcSearch(el) {
    const tc = tcState();
    tc.list.q = el.value;
    clearTimeout(searchTimer); searchTimer = setTimeout(() => refreshList(), 250);
  },
  tcApprovalToggle(el) { const tc = tcState(); if (tc.conv) return changeConversation(tc.conv.ref.id, {approvalMode: el.checked ? 'auto' : 'ask'}); },
  // Saved on the server (/v1/preferences): the choice follows the person to any browser.
  async tcViewSet(el) { await savePreference({tessPanelView: el.value}); },
  async tcApprovalDefault(el) { await savePreference({tessApprovalMode: el.value}); },
};
export const TCHS = {
  tcSend(form) { return send(new FormData(form).get('prompt')); },
  async tcRenameSubmit(form) {
    const tc = tcState(), id = form.dataset.id;
    tc.renaming = null;
    await changeConversation(id, {title: new FormData(form).get('title')});
  },
  async tcMemorySave(form) {
    const tc = tcState(), memory = memoryById(form.dataset.id), text = new FormData(form).get('text');
    if (!memory) return;
    try { memoryEditBody(memory, text); } catch (error) { toast(error.message, true); return; }
    return memoryCall(() => tessChatApi.editMemory(memory, text));
  },
};

// ---------- keyboard and outside clicks ----------
document.addEventListener('keydown', event => {
  const tc = S.ui.tessChat;
  if (!tc) return;
  const input = event.target instanceof Element && event.target.matches('textarea[data-tc-input]') ? event.target : null;
  if (event.key === 'Escape') {
    if (tc.dialog) { event.preventDefault(); tc.dialog = null; render(); return; }
    if (closeMenu()) { event.preventDefault(); render(); if (input) focus('[data-focus="tc-prompt"]'); }
    return;
  }
  if (!input || event.isComposing) return;
  const menuType = tc.menu?.type, rows = menuType === 'slash' ? commandRows(tc) : menuType === 'at' ? atRows(tc) : null;
  if (rows && ['ArrowDown', 'ArrowUp', 'Enter', 'Tab'].includes(event.key) && rows.length) {
    event.preventDefault();
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { tc.menuIndex = (tc.menuIndex + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length; render(); return; }
    if (menuType === 'slash') pickCommand(rows[tc.menuIndex].name); else pickObject(tc.menuIndex);
    return;
  }
  if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void send(input.value); return; }
  if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && !event.shiftKey && !event.altKey && tc.history.length && (!input.value || (tc.historyIndex >= 0 && input.value === tc.history[tc.historyIndex]))) {
    event.preventDefault();
    const step = event.key === 'ArrowUp' ? -1 : 1;
    let index = tc.historyIndex < 0 ? tc.history.length : tc.historyIndex;
    index = Math.min(tc.history.length, Math.max(0, index + step));
    tc.historyIndex = index >= tc.history.length ? -1 : index;
    input.value = tc.historyIndex < 0 ? '' : tc.history[tc.historyIndex];
    tc.draft = input.value;
  }
});
document.addEventListener('click', event => {
  const tc = S.ui.tessChat;
  if (!tc || !(tc.menu || tc.confirmDelete) || !(event.target instanceof Element)) return;
  if (event.target.closest('[data-tc-pop],[data-tc-trigger],.tc-composer textarea')) return;
  closeMenu(); render();
});
// The top button opens on the press itself: the page re-draws while it loads and used to swallow the click that follows a press on the
// button it replaced (first click did nothing). The click that follows is ignored so the panel never toggles twice.
let pressedAt = 0;
document.addEventListener('pointerdown', event => {
  const button = event.target instanceof Element ? event.target.closest('[data-a="tcToggle"]') : null;
  if (!button || button.disabled || (event.button ?? 0) !== 0) return;
  pressedAt = Date.now();
  TCHA.tcToggle();
}, true);
document.addEventListener('click', event => {
  if (!pressedAt || !(event.target instanceof Element) || !event.target.closest('[data-a="tcToggle"]')) return;
  const recent = Date.now() - pressedAt < 1500; pressedAt = 0;
  if (recent) { event.stopImmediatePropagation(); event.preventDefault(); }
}, true);

document.addEventListener('scroll', event => {
  const box = event.target;
  if (box?.classList?.contains('tc-body') && box.scrollTop < 60 && box.scrollHeight > box.clientHeight) void loadOlder();
}, {capture: true, passive: true});
