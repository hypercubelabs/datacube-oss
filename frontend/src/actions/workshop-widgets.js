// Workshop widgets added in DAT-128: settings dialogs, links between widgets (selections), Form submit (proposal only), Agent chat and the map.
// DAT-266 (ONT-18): Function widget (settings dialog, run as the viewer and wait for the result).
// widgetActions() receives what the Workshop screen already has (guard, change, readAll) so there is no import cycle.
import {phrase} from '../core/i18n.js';
import {S} from '../core/store.js';
import {render} from '../shell/render.js';
import {toast} from '../ui/toast.js';
import {WW} from '../core/workshop-strings.js';
import * as W from '../services/workshop-widgets.js';
import {realState} from '../services/dx-real.js';
import {openForm} from './dx-dialog.js';
import {openRulesAction} from './action-rules-propose.js';
import {actionsApi} from '../services/actions-api.js';
import {ontologyApi} from '../services/ontology-api.js';
import {rulesProposalBody, proposalError, optionValue, parameterTypes} from '../services/action-rules.js';
import {tessAgentsApi, unavailable} from '../services/tess-agents-api.js';
import {studioApi, idsOf} from '../services/studio-api.js';
import {tessError} from '../services/tess-api.js';
import {setupMap, destroyMap, mountMap, fitMap} from '../services/map-renderer.js';
import {typeOf, describe} from '../pages/live-kit.js';
import {simpleParameter} from '../pages/workshop-widgets.js';
import {functionApi} from '../services/ontology-functions.js';
import {appsApi} from '../services/apps-api.js';
import {functionRunBody} from '../services/apps-bodies.js';
import {stateOf} from '../services/workshop-model.js';

const types = () => realState.types;
const typeOpts = list => list.map(t => [t.id, t.displayName || t.id]);
const propOpts = (t, ok = () => true) => (t?.properties ?? []).filter(ok).map(p => [p.name, p.name]);
const yesNo = [['yes', phrase('Yes')], ['no', phrase('No')]];
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
let controller, mapReady = false, fitted = '';
export function cancelWidgets() { controller?.abort(); controller = null; if (mapReady) destroyMap(); mapReady = false; fitted = ''; }

// Functions with a published version the person can use in a widget: active, newest version first, without the versions that return ontology edits.
export async function loadFunctionCatalog(u, signal) {
  if (u.fns?.status === 'ready') return u.fns.items;
  const all = (await functionApi.list(signal)).items.filter(f => f.status !== 'deleted' && f.status !== 'deprecated' && f.latestVersion).slice(0, 30);
  const items = [];
  for (const fn of all) {
    const versions = (await functionApi.versions(fn.id, signal)).filter(v => v.output?.type !== 'ontologyEdits').sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
    if (versions.length) items.push({fn, versions});
  }
  u.fns = {status: 'ready', items};
  return items;
}
const textOf = value => value?.type === 'boolean' ? String(value.value) : value?.value ?? '';
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

export function widgetActions({guard, change, readAll, readOne, versionOf, workshopState}) {
  const signal = () => (controller ||= new AbortController()).signal;
  const pick = (cur, w, id) => {
    if (!w?.selectionVariable) return;
    (cur.selections ||= {})[w.selectionVariable] = [id]; cur.values[w.selectionVariable] = id; cur.proposal = null; render(); void readAll(cur);
  };
  const widgetOf = (cur, el) => cur.doc.widgets.find(x => x.id === el.dataset.widget);

  function configure(kind, w, preset) {
    const cur = guard('edit'); if (!cur) return;
    const first = types()[0]?.id, id = w?.id, title = {key: 'title', label: WW.fields.title};
    const typeField = list => ({key: 'type', label: WW.fields.type, type: 'select', options: typeOpts(list)});
    const pubField = {key: 'publish', label: WW.fields.publish, type: 'select', options: yesNo};
    const label = w ? WW.panel.edit : phrase('Add');
    const go = make => v => { try { change(cur, make(v)); if (!id) cur.selW = cur.doc.widgets.at(-1)?.id ?? cur.selW; } catch (e) { return e.message; } };
    if (kind === 'metric') {
      return openForm({title: `${w ? phrase('Edit') : phrase('Add')} ${WW.kinds.metric}`, note: WW.picker.metric, vals: {title: w?.title ?? '', type: w?.query.type.id ?? first, op: w?.op ?? 'count', property: w?.property ?? ''},
        fields: v => { const t = typeOf(types(), v.type), num = ['sum', 'avg'].includes(v.op), ok = p => !num || W.NUMERIC.includes(p.type); if (v.property && !propOpts(t, ok).some(o => o[0] === v.property)) v.property = ''; if (num && !v.property) v.property = propOpts(t, ok)[0]?.[0] ?? '';
          return [title, typeField(types()), {key: 'op', label: WW.fields.op, type: 'select', options: WW.ops}, {key: 'property', label: WW.fields.property, type: 'select', options: [...(v.op === 'count' ? [['', WW.fields.none]] : []), ...propOpts(t, ok)]}]; },
        label, run: go(v => W.addMetric(cur.doc, typeOf(types(), v.type), {id, title: v.title.trim(), op: v.op, property: v.property || undefined}))});
    }
    if (kind === 'timeline') {
      const dated = types().filter(t => W.datedOf(t).length);
      if (!dated.length) return toast(WW.errors.needDate, true);
      return openForm({title: `${w ? phrase('Edit') : phrase('Add')} ${WW.kinds.timeline}`, note: WW.picker.timeline, vals: {title: w?.title ?? '', type: w?.query.type.id ?? dated[0].id, property: w?.property ?? '', label: w?.labelProperty ?? '', direction: w?.direction ?? 'asc', publish: w ? (w.selectionVariable ? 'yes' : 'no') : 'yes'},
        fields: v => { const t = typeOf(types(), v.type), ds = W.datedOf(t); if (!ds.some(p => p.name === v.property)) v.property = ds[0]?.name ?? ''; if (!(t?.properties ?? []).some(p => p.name === v.label)) v.label = t?.identifier ?? '';
          return [title, typeField(dated), {key: 'property', label: WW.fields.dateProperty, type: 'select', options: ds.map(p => [p.name, p.name])}, {key: 'label', label: WW.fields.label, type: 'select', options: propOpts(t)}, {key: 'direction', label: WW.fields.direction, type: 'select', options: WW.directions}, pubField]; },
        label, run: go(v => W.addTimeline(cur.doc, typeOf(types(), v.type), {id, title: v.title.trim(), property: v.property, labelProperty: v.label, direction: v.direction, publish: v.publish === 'yes'}))});
    }
    if (kind === 'map') {
      const geo = types().filter(W.geoOf);
      if (!geo.length) return toast(WW.errors.needGeo, true);
      return openForm({title: `${w ? phrase('Edit') : phrase('Add')} ${WW.kinds.map}`, note: WW.picker.map, vals: {title: w?.title ?? '', type: w?.query.type.id ?? geo[0].id, label: w?.labelProperty ?? '', publish: w ? (w.selectionVariable ? 'yes' : 'no') : 'yes'},
        fields: v => { const t = typeOf(types(), v.type); if (v.label && !(t?.properties ?? []).some(p => p.name === v.label)) v.label = ''; return [title, typeField(geo), {key: 'label', label: WW.fields.label, type: 'select', options: [['', WW.fields.none], ...propOpts(t)]}, pubField]; },
        label, run: go(v => W.addMap(cur.doc, typeOf(types(), v.type), {id, title: v.title.trim(), labelProperty: v.label || undefined, publish: v.publish === 'yes'}))});
    }
    if (kind === 'form') {
      const defs = workshopState().defs.filter(d => d.parameters);
      if (!defs.length) return toast(WW.form.noAction, true);
      const typeOfDef = d => d?.parameters.find(p => p.kind !== 'value')?.typeId ?? first;
      return openForm({title: `${w ? phrase('Edit') : phrase('Add')} ${WW.kinds.form}`, wide: true, note: WW.picker.form, vals: {title: w?.title ?? '', def: w?.definition.id ?? defs[0].id, sel: w?.selectionVariable ?? ''},
        fields: v => { const d = defs.find(x => x.id === v.def), tid = typeOfDef(d), sels = W.selectionsOf(cur.doc).filter(s => s.objectType.id === tid); if (!sels.some(s => s.name === v.sel)) v.sel = sels[0]?.name ?? '';
          return [title, {key: 'def', label: WW.fields.action, type: 'select', options: defs.map(x => [x.id, x.id])}, {key: 'sel', label: WW.fields.selection, type: 'select', options: [['', WW.fields.none], ...sels.map(s => [s.name, s.name])]}]; },
        label, run: go(v => { const d = defs.find(x => x.id === v.def), tid = typeOfDef(d), needs = d.parameters.some(p => p.kind !== 'value'); if (needs && !v.sel) throw new Error(WW.form.needSelection);
          return W.addForm(cur.doc, typeOf(types(), tid), {id, title: v.title.trim(), definition: d.ref, selectionVariable: v.sel}); })});
    }
    if (kind === 'function') {
      return loadFunctionCatalog(workshopState(), signal()).then(list => {
        // A widget whose Function is no longer listed (deprecated, or no longer runnable by this person) keeps its settings; the dialog does not swap it.
        if (w && !list.some(x => x.fn.id === w.functionId && x.versions.some(v => v.version === w.version))) return toast(WW.fn.deprecated, true);
        if (preset?.fn && !list.some(x => x.fn.id === preset.fn)) return toast(WW.fn.unavailable, true);
        if (!list.length) return toast(WW.fn.none, true);
        const sels = W.selectionsOf(cur.doc), filters = cur.doc.variables.filter(v => v.kind === 'filter');
        const vals = {title: w?.title ?? '', fn: w?.functionId ?? preset?.fn ?? list[0].fn.id, version: w?.version ?? preset?.version ?? ''};
        for (const [k, value] of Object.entries(w?.input ?? {})) { vals['src_' + k] = 'fixed'; vals['val_' + k] = String(textOf(value)); }
        for (const b of w?.inputBindings ?? []) vals['src_' + b.parameter] = (sels.some(s => s.name === b.variable) ? 'sel:' : 'var:') + b.variable;
        const entryOf = v => list.find(x => x.fn.id === v.fn) ?? list[0];
        openForm({title: `${w ? phrase('Edit') : phrase('Add')} ${WW.kinds.function}`, wide: true, note: WW.fn.note, vals,
          fields: v => {
            const entry = entryOf(v); v.fn = entry.fn.id;
            if (!entry.versions.some(x => x.version === v.version)) v.version = entry.versions[0].version;
            const version = entry.versions.find(x => x.version === v.version);
            const inputs = version.parameters.flatMap(p => {
              const key = 'src_' + p.name;
              if (W.isObjectInput(p)) {
                const opts = sels.filter(s => s.objectType.id === p.objectType).map(s => ['sel:' + s.name, WW.fn.selection(s.name)]);
                if (!opts.some(o => o[0] === v[key])) v[key] = opts[0]?.[0] ?? '';
                return [{key, label: WW.fn.input(p.name, p.type === 'objectList' ? `${p.objectType}[]` : p.objectType), type: 'select', options: opts.length ? opts : [['', WW.fn.needSelection(p.objectType)]]}];
              }
              const opts = [['ask', WW.fn.ask], ...filters.filter(f => f.valueType === p.type).map(f => ['var:' + f.name, WW.fn.filter(f.name)]), ['fixed', WW.fn.fixed]];
              if (!opts.some(o => o[0] === v[key])) v[key] = 'ask';
              return [{key, label: WW.fn.input(p.name, p.type), type: 'select', options: opts}, ...(v[key] === 'fixed' ? [{key: 'val_' + p.name, label: WW.fn.value(p.name), ph: p.type}] : [])];
            });
            return [title, {key: 'fn', label: WW.fn.function, type: 'select', options: list.map(x => [x.fn.id, x.fn.displayName || x.fn.apiName])}, {key: 'version', label: WW.fn.version, type: 'select', options: entry.versions.map(x => [x.version, 'v' + x.version])}, ...inputs];
          },
          label, run: go(v => {
            const entry = entryOf(v), version = entry.versions.find(x => x.version === v.version) ?? entry.versions[0], sources = {};
            for (const p of version.parameters) {
              const s = String(v['src_' + p.name] ?? '');
              sources[p.name] = s.startsWith('sel:') ? {kind: 'selection', variable: s.slice(4)} : s.startsWith('var:') ? {kind: 'variable', variable: s.slice(4)} : s === 'fixed' ? {kind: 'fixed', text: v['val_' + p.name]} : {kind: W.isObjectInput(p) ? 'selection' : 'ask'};
            }
            return W.addFunction(cur.doc, {id, title: v.title.trim(), fn: entry.fn, version, sources});
          })});
      }, e => toast(describe(e), true));
    }
    if (kind === 'agent_chat') {
      // DAT-133: published Agent Studio agents come first; Tess Agents stay available.
      return Promise.all([studioApi.list({published: true}).catch(() => []), tessAgentsApi.list().catch(() => [])]).then(([studio, tess]) => {
        const agents = [...studio.map(a => ({id: a.id, name: phrase`${a.definition.name} (Agent Studio)`})), ...tess.map(a => ({id: a.id, name: a.name}))];
        if (!agents.length) return toast(WW.chat.noAgent, true);
        openForm({title: `${w ? phrase('Edit') : phrase('Add')} ${WW.kinds.agent_chat}`, note: WW.picker.agent_chat, vals: {title: w?.title ?? '', agent: w?.agentId ?? agents[0].id},
          fields: [title, {key: 'agent', label: WW.fields.agent, type: 'select', options: agents.map(a => [a.id, a.name])}],
          label, run: go(v => W.addAgentChat(cur.doc, {id, title: v.title.trim(), agentId: v.agent}))});
      }, e => toast(tessError(e).message, true));
    }
  }

  async function sendForm(cur, w) {
    const d = workshopState().defs.find(x => x.id === w.definition.id);
    if (!d?.parameters) return;
    if (cur.dirty) return toast(WW.form.saveFirst, true);
    if (d.version !== w.definition.version) return toast(WW.form.changed, true);
    const f = (cur.forms ||= {})[w.id] ||= {values: {}};
    f.status = 'loading'; f.error = ''; render();
    try {
      const values = {};
      for (const p of d.parameters) {
        if (p.kind === 'value') values[p.name] = p.allowedValues?.length ? optionValue(p, f.values[p.name] ?? '') : f.values[p.name] ?? '';
        else if (w.selectionVariable && parameterTypes(p, d, realState.types).includes(w.query.type.id) && cur.values[w.selectionVariable]) values[p.name] = p.kind === 'objectList' ? [await ontologyApi.object(cur.values[w.selectionVariable])] : await ontologyApi.object(cur.values[w.selectionVariable]);
      }
      const made = rulesProposalBody(d, [values], zone());
      if (made.error) { f.status = 'error'; f.error = made.error; return render(); }
      const p = await actionsApi.propose(made.body);
      f.status = 'ready'; f.value = p;
    } catch (e) { f.status = 'error'; f.error = proposalError(e); }
    render();
  }

  // Function widget: run as the viewer (202), then read the widget with the execution until it finishes (about one minute at most).
  async function runFunction(cur, w) {
    if (cur.dirty) return toast(WW.fn.saveFirst, true);
    const run = (cur.fnRuns ||= {})[w.id] = {status: 'loading', key: W.functionInputsKey(w, cur.values)};
    const sig = signal();
    render();
    try {
      const execution = await appsApi.runFunction(cur.id, w.id, functionRunBody(versionOf(cur), stateOf(cur.doc.variables, cur.values)), cur.etag, {signal: sig});
      Object.assign(run, {status: 'ready', executionId: execution.id});
      cur.data[w.id] = {status: 'ready', page: {...(cur.data[w.id]?.page ?? {}), execution}};
      render();
      for (let n = 0; n < 60; n++) {
        if (cur.data[w.id]?.page?.execution?.state !== 'running') return;
        await wait(1000);
        if (sig.aborted || cur.fnRuns?.[w.id] !== run) return;
        await readOne(cur, w);
      }
      if (cur.data[w.id]?.page?.execution?.state === 'running') { run.slow = true; render(); }
    } catch (e) { if (sig.aborted) return; Object.assign(run, {status: 'error', error: describe(e)}); render(); }
  }

  const CHAT_DEADLINE_MS = 60000;
  async function sendChat(cur, w) {
    const c = (cur.chats ||= {})[w.id] ||= {messages: [], draft: '', status: 'idle'}, text = c.draft.trim();
    if (!text || c.status === 'busy') return;
    c.status = 'busy'; c.error = ''; c.draft = ''; c.messages = [...c.messages, {id: 'pending:q', role: 'user', text}]; render();
    // DAT-150: the agent has a deadline (60 s). After the deadline, the question returns to the box with a sentence and the person tries again.
    let timer, expired = false;
    const late = new Promise((_, reject) => { timer = setTimeout(() => { expired = true; reject(Object.assign(new Error(WW.chat.slow), {late: true})); }, CHAT_DEADLINE_MS); });
    try {
      await Promise.race([late, (async () => {
        if (w.agentId.startsWith('sa-')) { await sendStudioChat(cur, w, c, text); return; }
        c.agent ||= await tessAgentsApi.get(w.agentId, signal());
        c.conversation ||= await tessAgentsApi.createConversation(c.agent, text);
        const message = await tessAgentsApi.send(w.agentId, c.conversation, text);
        c.conversation.revision = message.conversationRevision; c.conversation.etag = `"${message.conversationRevision}"`;
        const keep = c.messages.filter(m => !m.id.startsWith('pending'));
        const rows = await tessAgentsApi.settle(w.agentId, c.conversation.id, message, {signal: signal()});
        if (rows.some(m => m.role === 'assistant' && m.status === 'pending')) throw Object.assign(new Error(WW.chat.slow), {late: true});
        if (!expired) c.messages = [...keep, ...rows];
      })()]);
    } catch (e) {
      c.messages = c.messages.filter(m => !m.id.startsWith('pending'));
      if (e?.late) { c.draft = text; c.error = WW.chat.slow; }
      else if (e?.name !== 'AbortError') { c.draft = text; c.error = unavailable(e) && e.status !== 422 ? WW.chat.unavailable : (tessError(e).message || describe(e)); }
    } finally { clearTimeout(timer); }
    c.status = 'idle'; render();
  }

  // Agent Studio agent: the app's selection goes in as the agent's application variable; a new selection starts a new conversation.
  async function sendStudioChat(cur, w, c, text) {
    c.agent ||= await studioApi.get(w.agentId, signal());
    const declared = c.agent.definition.variables[0];
    const ids = idsOf(W.selectionsOf(cur.doc).map(s => cur.values[s.name]).filter(Boolean).join(','));
    if (!c.session || c.selection !== ids.join(',')) {
      c.session = await studioApi.createSession(c.agent, {title: phrase('Workshop conversation'), variables: declared && ids.length ? [{name: declared.name, values: ids}] : []});
      c.selection = ids.join(',');
    }
    const {turn, etag} = await studioApi.send(w.agentId, c.session, text, 'ask');
    c.session = {...c.session, etag, revision: c.session.revision + 1};
    const cited = turn.citations.length ? phrase` Sources: ${turn.citations.map(x => x.title).join('; ')}.` : '';
    const proposal = turn.proposal ? phrase(' A proposal is waiting in Approvals.') : '';
    c.messages = [...c.messages.filter(m => !m.id.startsWith('pending')), {id: turn.id + ':q', role: 'user', text}, {id: turn.id, role: 'assistant', text: (turn.state === 'failed' ? turn.error : turn.answer) + cited + proposal}];
  }

  function followDialog(cur, w) {
    const sels = W.selectionsOf(cur.doc);
    if (!sels.length) return toast(WW.follow.missing, true);
    const own = typeOf(types(), w.query.type.id);
    openForm({title: WW.follow.title, note: WW.follow.note, vals: {variable: sels[0].name, property: '', source: ''},
      fields: v => { const src = typeOf(types(), sels.find(s => s.name === v.variable)?.objectType.id); if (!propOpts(own).some(o => o[0] === v.property)) v.property = propOpts(own)[0]?.[0] ?? ''; if (!propOpts(src).some(o => o[0] === v.source)) v.source = propOpts(src)[0]?.[0] ?? '';
        return [{key: 'variable', label: WW.follow.selection, type: 'select', options: sels.map(s => [s.name, s.name])}, {key: 'property', label: WW.follow.property, type: 'select', options: propOpts(own)}, {key: 'source', label: WW.follow.source, type: 'select', options: propOpts(src)}]; },
      label: WW.follow.button, run(v) { try { change(cur, W.followSelection(cur.doc, w.id, {variable: v.variable, property: v.property, sourceProperty: v.source})); } catch (e) { return e.message; } }});
  }

  return {
    A: {
      wwAdd(el) { configure(el.dataset.value, undefined, el.dataset.fn ? {fn: el.dataset.fn, version: el.dataset.fv} : undefined); },
      wwFnRun(el) { const cur = guard(), w = cur && widgetOf(cur, el); if (w) return runFunction(cur, w); },
      wwEdit() { const cur = guard('edit'), w = cur?.doc.widgets.find(x => x.id === cur.selW); if (w) configure(w.kind, w); },
      wwFollow() { const cur = guard('edit'), w = cur?.doc.widgets.find(x => x.id === cur.selW); if (w) followDialog(cur, w); },
      wwUnfollow(el) { const cur = guard('edit'); if (cur?.selW) change(cur, W.unfollow(cur.doc, cur.selW, el.dataset.value)); },
      wwPick(el) { const cur = guard(); if (cur) pick(cur, widgetOf(cur, el), el.dataset.id); },
      wwFormSend(el) { const cur = guard(), w = cur && widgetOf(cur, el); if (w) return sendForm(cur, w); },
      wwFormFull(el) {
        const cur = guard(), w = cur && widgetOf(cur, el), d = w && workshopState().defs.find(x => x.id === w.definition.id); if (!d) return;
        if (cur.dirty) return toast(WW.form.saveFirst, true);
        const ids = w.selectionVariable && cur.values[w.selectionVariable] ? [cur.values[w.selectionVariable]] : [];
        return openRulesAction(d, ids, {typeId: w.query.type.id});
      },
      wwChatSend(el) { const cur = guard(), w = cur && widgetOf(cur, el); if (w) return sendChat(cur, w); },
      wwChatReset(el) { const cur = guard(); if (!cur?.chats) return; delete cur.chats[el.dataset.widget]; render(); },
    },
    I: {
      wwFormField(el) {
        const cur = guard(); if (!cur) return; const f = (cur.forms ||= {})[el.dataset.widget] ||= {values: {}}; f.values[el.dataset.name] = el.value; if (f.status !== 'loading') f.status = 'idle';
        // "Show when": change the parameter that controls a field redesigns the form (the focus returns to the same field).
        const d = workshopState().defs.find(x => x.id === widgetOf(cur, el)?.definition?.id);
        if (d?.parameters?.some(p => p.visibleWhen?.parameter === el.dataset.name)) render();
      },
      // An input asked in the Function widget sets its variable (the other widgets that use the variable follow it on the next read).
      wwFnInput(el) {
        const cur = guard(), w = cur && widgetOf(cur, el); if (!w) return;
        cur.values[el.dataset.var] = el.value;
        const run = document.querySelector(`[data-a="wwFnRun"][data-widget="${el.dataset.widget}"]`);
        if (run) run.disabled = cur.dirty || cur.fnRuns?.[w.id]?.status === 'loading' || W.functionMissing(cur.doc, w, cur.values).length > 0;
      },
      wwChatDraft(el) { const cur = guard(); if (!cur) return; const c = (cur.chats ||= {})[el.dataset.widget] ||= {messages: [], draft: '', status: 'idle'}; c.draft = el.value; const send = document.querySelector(`[data-a="wwChatSend"][data-widget="${el.dataset.widget}"]`); if (send) send.disabled = !c.draft.trim(); },
    },
    // Keeps the single map of the page in step with the data the server returned. Called after every read.
    syncMap(cur) {
      const w = cur.doc.widgets.find(x => x.kind === 'map'); if (!w) return;
      const features = cur.data[w.id]?.page?.features ?? [];
      if (!mapReady) {
        mapReady = true;
        setupMap({
          state: () => ({selected: cur.selections?.[w.selectionVariable] ?? [], routes: [], drawings: {items: []}, tool: 'select', kind: 'line', draft: [], closed: false}),
          pins: () => (cur.data[w.id]?.page?.features ?? []).map(f => ({...f, ci: 0})),
          viewport() {}, point() {}, finish() {}, drawing() {}, regions() {}, error() {},
          select: id => pick(cur, w, id),
        });
      } else mountMap();
      const key = `${cur.id}:${w.id}:${features.length}`;
      if (features.length && fitted !== key) { fitted = key; setTimeout(() => fitMap(features.map(f => [f.longitude, f.latitude])), 150); }
    },
  };
}
void S;
