// DAT-133: Agent Studio on the real API. List, editor (instructions, tools, application variables), versions, a test chat against the
// published version and the run log of every conversation. Nothing here is demonstration data.
import {S} from '../core/store.js';
import {STUDIO} from '../core/studio-strings.js';
import {studioApi, toolBody, draftError, idsOf} from '../services/studio-api.js';
import {ontologyApi} from '../services/ontology-api.js';
import {actionsApi, allActionPages} from '../services/actions-api.js';
import {functionApi} from '../services/ontology-functions.js';
import {semanticApi} from '../services/semantic-search.js';
import {loadPeople} from '../services/people.js';
import {render} from '../shell/render.js';
import {toast} from '../ui/toast.js';
import {sessionInfo} from '../core/session-info.js';
import {friendlyError} from '../real/friendly.js';
import {focus} from '../core/utils.js';
import {phrase, t as tr} from '../core/i18n.js';

let controller;
const route = () => S.ui.route === 'agent-studio';
export const studioState = () => (S.ui.studio ||= {list: {status: 'idle', items: []}, q: '', detail: {status: 'idle', agent: null, draft: null}, refs: {status: 'idle', objects: [], semantic: [], function: [], action: []}, kind: 'objects', target: '', tab: 'log', logs: {status: 'idle', items: [], versions: []}, test: {session: null, messages: [], draft: '', mode: 'ask', selection: '', status: 'idle', error: ''}, note: null, deleting: null});
export function cancelStudio() { controller?.abort(); if (S.ui.studio) S.ui.studio.deleting = null; }
export const friendlyStudio = (error, fallback) => (error?.status === 409 ? STUDIO.conflict : error?.serverMessage || (error?.status && error.message) || fallback);
const draftOf = agent => ({name: agent.definition.name, description: agent.definition.description || '', instructions: agent.definition.instructions, modelPolicy: agent.definition.modelPolicy, tools: agent.definition.tools.map(t => ({...t})), variables: agent.definition.variables.map(v => ({...v}))});

async function loadRefs(signal) {
  const u = studioState(), r = u.refs;
  if (r.status === 'ready') return;
  r.status = 'loading';
  const take = async (read, fallback) => { try { return await read(); } catch { return fallback; } };
  const [types, indexes, functions, actions] = await Promise.all([
    take(() => allActionPages(args => ontologyApi.types({...args, limit: 100, signal}), signal), []),
    take(async () => (await semanticApi.indexes(signal)).items, []),
    take(async () => (await functionApi.list(signal)).items.filter(f => f.status !== 'deleted' && f.status !== 'deprecated' && f.latestVersion), []),
    take(() => allActionPages(args => actionsApi.definitions({...args, signal}), signal), []),
  ]);
  if (signal?.aborted) return;
  Object.assign(r, {
    objects: types.map(t => ({id: t.id, label: t.displayName || t.id})), semantic: indexes.map(i => ({id: i.ref.id, label: i.name})),
    function: functions.map(f => ({id: f.id, label: f.displayName || f.apiName, version: f.latestVersion})), action: actions.map(a => ({id: a.id, label: a.id})), status: 'ready',
  });
}
async function loadList(signal) {
  const l = studioState().list; l.status = 'loading'; render();
  try { await loadPeople(signal); l.items = await studioApi.list({signal}); l.status = 'ready'; } catch (error) { if (signal.aborted) return; l.status = 'error'; l.error = friendlyStudio(error, STUDIO.loadFail); }
  if (route()) render();
}
async function loadLogs(id, signal) {
  const g = studioState().logs; g.status = 'loading';
  try { [g.items, g.versions] = await Promise.all([studioApi.sessions(id, signal), studioApi.versions(id, signal)]); g.status = 'ready'; } catch { if (signal?.aborted) return; g.status = 'error'; }
  if (route() && !signal?.aborted) render();
}
async function loadDetail(id, signal) {
  const u = studioState(), d = u.detail; Object.assign(d, {status: 'loading', agent: null, draft: null}); u.test = emptyTest(); u.logOpen = null; u.deleting = null; render();
  try { d.agent = await studioApi.get(id, signal); d.draft = draftOf(d.agent); d.status = 'ready'; } catch (error) { if (signal.aborted) return; d.status = error?.status === 404 ? 'missing' : 'error'; d.error = friendlyStudio(error, STUDIO.loadFail); }
  if (route()) render();
  if (d.status === 'ready') { loadRefs(signal).then(() => !signal.aborted && route() && render()); loadLogs(id, signal); }
}
export async function loadStudioPage() {
  controller?.abort(); controller = new AbortController();
  const signal = controller.signal, p = S.ui.params || {}, u = studioState(); u.note = null;
  if (p.id) return loadDetail(p.id, signal);
  return loadList(signal);
}
const readDraft = () => studioState().detail.draft;
const refresh = async () => { const id = studioState().detail.agent?.id; if (id && controller) await loadLogs(id, controller.signal); };

async function save() {
  const u = studioState(), d = u.detail, bad = draftError(d.draft);
  if (bad) { u.note = {ok: false, text: bad}; render(); return false; }
  try { d.agent = await studioApi.update(d.agent, d.draft); d.draft = draftOf(d.agent); u.note = {ok: true, text: STUDIO.savedToast}; render(); return true; }
  catch (error) { u.note = {ok: false, text: friendlyStudio(error, STUDIO.saveFail)}; render(); return false; }
}

const emptyTest = () => ({session: null, messages: [], draft: '', mode: 'ask', selection: '', status: 'idle', error: ''});
/** Only the person who had the conversation can delete it; the owner of the agent sees the run log of the others, without this button. */
export const ownSession = session => !!session.subjectId && session.subjectId === sessionInfo.get().subjectId;
/** The owner of the agent deletes it, for everyone in the workspace. */
export const ownAgent = agent => !!agent?.ownerSubjectId && agent.ownerSubjectId === sessionInfo.get().subjectId;
const deleteTrigger = id => `[data-focus="st-del-${CSS.escape(id)}"]`;
function closeDelete() {
  const u = studioState(), d = u.deleting;
  if (!d || d.busy) return;
  u.deleting = null; render(); focus(deleteTrigger((d.agent || d.session).id));
}
const agentRefusal = error => error?.status === 404 || error?.status === 403 ? tr('studio.agentDelete.missing') : error?.status === 409 ? tr('studio.agentDelete.changed') : friendlyError(error);
async function deleteAgent(u, d) {
  d.busy = true; d.error = ''; render();
  try {
    await studioApi.deleteAgent(d.agent, d.key);
    u.list.items = u.list.items.filter(a => a.id !== d.agent.id);
    toast(tr('studio.agentDelete.done', {name: d.agent.definition.name}));
    if (u.deleting !== d) return;
    u.deleting = null;
    if (S.ui.params?.id === d.agent.id) location.hash = '#/agent-studio'; else render();
  } catch (error) {
    if (u.deleting !== d) return;
    d.busy = false; d.error = agentRefusal(error);
    if (error?.status && error.status < 500) d.key = crypto.randomUUID();
    // Someone saved the agent in the meantime: read it again, so the next attempt carries the current version.
    if (error?.status === 409) { try { d.agent = await studioApi.get(d.agent.id); } catch { /* the next attempt says what happened */ } }
    if (u.deleting !== d) return;
    render(); focus('[data-focus="st-del-cancel"]');
  }
}
const deleteRefusal = error => error?.status === 404 || error?.status === 403 ? tr('studio.delete.missing') : error?.status === 409 ? tr('studio.delete.changed') : friendlyError(error);
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || !route() || S.ui.overlay || !S.ui.studio?.deleting) return;
  event.preventDefault(); event.stopImmediatePropagation(); closeDelete();
}, true);

export const AGSA = {
  stDelAsk(el) {
    const u = studioState(), id = el.dataset.id, session = u.logOpen?.id === id ? u.logOpen : u.logs.items.find(s => s.id === id);
    if (!session || !ownSession(session)) return;
    u.deleting = {session, key: crypto.randomUUID(), busy: false, error: ''}; render(); focus('[data-focus="st-del-cancel"]');
  },
  stAgentDelAsk(el) {
    const u = studioState(), id = el.dataset.id, agent = u.detail.agent?.id === id ? u.detail.agent : u.list.items.find(a => a.id === id);
    if (!ownAgent(agent)) return;
    u.deleting = {agent, key: crypto.randomUUID(), busy: false, error: ''}; render(); focus('[data-focus="st-del-cancel"]');
  },
  stDelCancel() { closeDelete(); },
  async stDelConfirm() {
    const u = studioState(), d = u.deleting, agentId = u.detail.agent?.id;
    if (d?.agent && !d.busy) return deleteAgent(u, d);
    if (!d || d.busy || !agentId) return;
    d.busy = true; d.error = ''; render();
    try {
      await studioApi.deleteSession(agentId, d.session, d.key);
      if (u.deleting !== d) return;
      u.deleting = null; u.logs.items = u.logs.items.filter(s => s.id !== d.session.id);
      if (u.logOpen?.id === d.session.id) u.logOpen = null;
      if (u.test.session?.id === d.session.id) u.test = emptyTest();
      render(); toast(tr('studio.delete.done')); await refresh();
    } catch (error) {
      if (u.deleting !== d) return;
      d.busy = false; d.error = deleteRefusal(error);
      if (error?.status && error.status < 500) d.key = crypto.randomUUID();
      // The conversation moved on in another tab: read it again, so the next attempt carries the current version.
      if (error?.status === 409) { await refresh(); d.session = u.logs.items.find(s => s.id === d.session.id) || d.session; }
      render(); focus('[data-focus="st-del-cancel"]');
    }
  },
  async stNew() {
    try { const agent = await studioApi.create({name: phrase('Untitled agent'), description: '', instructions: phrase('Describe what this agent is for and how it should answer.'), modelPolicy: 'default', tools: [], variables: []}); location.hash = `#/agent-studio?id=${encodeURIComponent(agent.id)}`; }
    catch (error) { toast(friendlyStudio(error, STUDIO.saveFail), true); }
  },
  stRetry() { return loadStudioPage(); },
  stSave() { return save(); },
  async stPublish() {
    const u = studioState(), d = u.detail;
    if (!(await save())) return;
    u.busy = true; render();
    try { const v = await studioApi.publish(d.agent); d.agent = await studioApi.get(d.agent.id); toast(STUDIO.publishedToast(v.version)); await refresh(); }
    catch (error) { u.note = {ok: false, text: friendlyStudio(error, STUDIO.publishFail)}; }
    u.busy = false; render();
  },
  stToolAdd() {
    const u = studioState(), draft = readDraft(), target = u.refs[u.kind].find(x => x.id === u.target);
    if (!target) return;
    if (draft.tools.length >= 12) { u.note = {ok: false, text: phrase('An agent can have up to 12 tools.')}; return render(); }
    const tool = toolBody(u.kind, target);
    if (draft.tools.some(t => t.name === tool.name)) tool.name = `${tool.name} (${draft.tools.length + 1})`.slice(0, 80);
    draft.tools.push(tool); u.target = ''; render();
  },
  stToolDel(el) { readDraft().tools.splice(Number(el.dataset.value), 1); render(); },
  stVarAdd() { const draft = readDraft(); if (draft.variables.length < 8) draft.variables.push({name: draft.variables.length ? '' : 'selection', description: draft.variables.length ? '' : phrase('Objects selected in the app')}); render(); },
  stVarDel(el) { readDraft().variables.splice(Number(el.dataset.value), 1); render(); },
  stTab(el) { studioState().tab = el.dataset.value; render(); },
  async stStart() {
    const u = studioState(), t = u.test, agent = u.detail.agent;
    t.status = 'starting'; t.error = ''; render();
    try {
      const variable = agent.definition.variables[0];
      const session = await studioApi.createSession(agent, {title: phrase('Test conversation'), variables: variable && idsOf(t.selection).length ? [{name: variable.name, values: idsOf(t.selection)}] : []});
      Object.assign(t, {session, messages: [], status: 'idle'});
    } catch (error) { t.status = 'idle'; t.error = friendlyStudio(error, STUDIO.startFail); }
    render();
  },
  async stSend() {
    const u = studioState(), t = u.test, agent = u.detail.agent, text = t.draft.trim();
    if (!text || t.status !== 'idle' || !t.session) return;
    t.status = 'busy'; t.error = ''; t.messages = [...t.messages, {id: 'pending:q', role: 'user', text}]; t.draft = ''; render();
    try {
      const {turn, etag} = await studioApi.send(agent.id, t.session, text, t.mode);
      t.session = {...t.session, etag: etag || t.session.etag, revision: t.session.revision + 1};
      t.messages = [...t.messages.filter(m => m.id !== 'pending:q'), {id: turn.id + ':q', role: 'user', text}, {id: turn.id, role: 'agent', turn}];
      if (turn.state === 'failed') t.error = turn.error || STUDIO.sendFail;
      await refresh();
    } catch (error) { t.messages = t.messages.filter(m => m.id !== 'pending:q'); t.draft = text; t.error = friendlyStudio(error, STUDIO.sendFail); }
    t.status = 'idle'; render();
  },
  async stOpenLog(el) {
    const u = studioState(), id = u.detail.agent.id;
    try { const s = await studioApi.session(id, el.dataset.id); u.logOpen = s; } catch { toast(STUDIO.loadFail, true); }
    render();
  },
  stCloseLog() { studioState().logOpen = null; render(); },
};
export const AGSI = {
  stQuery(el) { studioState().q = el.value; render(); },
  stField(el) { readDraft()[el.dataset.path] = el.value; },
  stVar(el) { readDraft().variables[Number(el.dataset.index)][el.dataset.path] = el.value; },
  stKind(el) { const u = studioState(); u.kind = el.value; u.target = ''; render(); },
  stTarget(el) { studioState().target = el.value; render(); },
  stDraft(el) { studioState().test.draft = el.value; },
  stMode(el) { studioState().test.mode = el.value; },
  stSelection(el) { studioState().test.selection = el.value; },
};
