// Quiver on the real API: analyses over the objects of one type (saved on the server as drafts and published versions) with
// object lists, aggregations, time series and grouped charts. Every card is computed by the server (POST /v1/objects:*).
import {S} from '../core/store.js';
import {activityApi} from '../services/activity-api.js';
import {render} from '../shell/render.js';
import {toast} from '../ui/toast.js';
import {appsApi} from '../services/apps-api.js';
import {analysisBody, aggregateQuery, objectsCardQuery, card as makeCard} from '../services/apps-bodies.js';
import {filterVals, filtersOf, filterFields as cardFilterFields} from '../services/quiver-filters.js';
import {realState} from '../services/dx-real.js';
import {ensureTypes} from './ontology.js';
import {openForm} from './dx-dialog.js';
import {openItemShare} from './permissions.js';
import {describe, isNumeric, isDated, typeOf} from '../pages/live-kit.js';
import {dashboardDoc, dashboardBody} from '../services/analysis-model.js';
import {phrase, t} from '../core/i18n.js';

let controller;
const active = () => S.ui.route === 'quiver';
export const quiverState = () => S.ui.quiverReal ||= {q: '', list: {status: 'idle', items: [], error: ''}, cur: null, menu: false, mode: 'canvas'};
export function cancelQuiver() { controller?.abort(); }
export const cardKind = c => c.kind === 'aggregate' ? (c.query.timeSeries ? 'series' : c.query.groupBy?.length ? 'group' : 'metric') : c.kind;

// Each card is calculated by the routes of ontology (/v1/objects:*), with the identity of those who see: in the editor and panel of Quiver in the Workshop.
export async function computeCard(results, c, signal, done) {
  results[c.id] = {status: 'loading'};
  try {
    const kind = c.kind === 'objects' ? 'query' : c.kind;
    const data = await appsApi.run(kind, c.query, {signal});
    if (signal?.aborted) return;
    results[c.id] = {status: 'ready', data};
  } catch (error) { if (signal?.aborted) return; results[c.id] = {status: 'error', error: describe(error)}; }
  done?.();
}
export const computeCards = (results, cards, signal, done) => Promise.all(cards.map(c => computeCard(results, c, signal, done)));
async function runCard(cur, c, signal) {
  const run = computeCard(cur.results, c, signal, () => { if (active()) render(); }); render(); await run;
}
async function runAll(cur, signal) { await Promise.all(cur.cards.map(c => runCard(cur, c, signal))); }

export async function loadQuiver() {
  controller?.abort(); controller = new AbortController();
  const signal = controller.signal, u = quiverState(), p = S.ui.params || {};
  const ok = await ensureTypes(signal); if (!ok || signal.aborted || !active()) return;
  if (p.open) {
    if (u.cur?.id !== p.open || u.cur.status === 'error') u.cur = {status: 'loading', id: p.open, results: {}, cards: [], dirty: false};
    render();
    try {
      const {doc, etag} = await appsApi.analysis(p.open, {signal}); if (signal.aborted) return;
      void activityApi.record('app', p.open);
      Object.assign(u.cur, {status: 'ready', etag, doc, title: doc.application.title, cards: structuredClone(doc.cards ?? []), results: {}, dirty: false, error: ''});
      render(); await runAll(u.cur, signal);
    } catch (error) { if (signal.aborted) return; Object.assign(u.cur, {status: 'error', error: describe(error)}); render(); }
    return;
  }
  u.cur = null; u.list = {status: 'loading', items: u.list.items, error: ''}; render();
  try { const items = await appsApi.analyses({signal}); if (signal.aborted) return; u.list = {status: 'ready', items, error: ''}; }
  catch (error) { if (signal.aborted) return; u.list = {status: 'error', items: [], error: describe(error)}; }
  render();
}

const types = () => realState.types;
const typeOpts = () => types().map(t => [t.id, t.displayName || t.id]);
const nextId = cards => { for (let n = 1; ; n++) if (!cards.some(c => c.id === 'c' + n)) return 'c' + n; };
const OPS = [['eq', 'is'], ['contains', 'contains'], ['gt', 'greater than'], ['lt', 'less than']];
const MEASURE_OPS = [['count', phrase('Count')], ['sum', phrase('Sum')], ['avg', phrase('Average')], ['min', phrase('Minimum')], ['max', phrase('Maximum')]];
const touch = cur => { cur.dirty = true; render(); };

// The card forms edit every filter of the card; the server takes up to 1000 in a list of objects and 8 in an aggregation.
const FILTER_MAX = {objects: 1000, aggregate: 8};
const filterFields = (v, type, kind) => cardFilterFields(v, type, {operators: OPS, max: FILTER_MAX[kind], text: {on: phrase('Filter on'), and: t('quiver.andFilterOn'), none: phrase('No filter'), operator: phrase('Operator'), value: phrase('Value')}});

function objectsForm(ex) {
  const cur = quiverState().cur;
  openForm({title: ex ? phrase('Edit Objects') : phrase('Add objects'), wide: true, note: phrase('A list of the objects of one type, read from the server.'), vals: {title: ex?.title || '', type: ex?.query.type.id || types()[0]?.id, ...filterVals(ex?.query)},
    fields: v => [{key: 'title', label: phrase('Title')}, {key: 'type', label: phrase('Object type'), type: 'select', options: typeOpts()}, ...filterFields(v, typeOf(types(), v.type), 'objects')],
    label: ex ? phrase('Save') : phrase('Add'), run(v) {
      const type = typeOf(types(), v.type); if (!type) return phrase('Choose an object type.');
      const query = objectsCardQuery(type, {filters: filtersOf(v), limit: 50});
      saveCard(cur, ex, makeCard(ex?.id || nextId(cur.cards), v.title.trim() || type.displayName || type.id, 'objects', query));
    }});
}
function aggregateForm(mode, ex) {
  const cur = quiverState().cur, q = ex?.query;
  const vals = {title: ex?.title || '', type: q?.type.id || cur.cards[0]?.query.type.id || types()[0]?.id, group: q?.groupBy?.[0] || '', op: q?.measures?.[0]?.op || 'count', of: q?.measures?.[0]?.property || '', tsProp: q?.timeSeries?.property || '', interval: q?.timeSeries?.interval || 'day', ...filterVals(q)};
  const names = {group: 'chart', metric: 'metric', series: 'time series'};
  openForm({title: ex ? phrase`Edit ${names[mode]}` : phrase`Add ${names[mode]}`, wide: true, note: phrase('Computed by the server over all the objects of the type, not only the ones on screen.'), vals,
    fields: v => {
      const type = typeOf(types(), v.type), props = type?.properties ?? [], nums = props.filter(isNumeric), dates = props.filter(isDated);
      if (v.group && !props.some(p => p.name === v.group)) v.group = props[0]?.name || '';
      if (!v.group && mode === 'group') v.group = props[0]?.name || '';
      if (v.of && !nums.some(p => p.name === v.of)) v.of = '';
      if (v.op !== 'count' && !v.of) v.of = nums[0]?.name || '';
      if (!dates.some(p => p.name === v.tsProp)) v.tsProp = dates[0]?.name || '';
      return [{key: 'title', label: phrase('Title')}, {key: 'type', label: phrase('Object type'), type: 'select', options: typeOpts()},
        ...(mode === 'group' ? [{key: 'group', label: phrase('Group by'), type: 'select', options: props.map(p => [p.name, p.name])}] : []),
        ...(mode === 'series' ? [{key: 'tsProp', label: phrase('Date property'), type: 'select', options: dates.map(p => [p.name, p.name]), hint: dates.length ? '' : phrase('This type has no date property.')}, {key: 'interval', label: phrase('Interval'), type: 'select', options: [['day', phrase('Day')], ['week', phrase('Week')], ['month', phrase('Month')], ['year', phrase('Year')]]}] : []),
        {key: 'op', label: phrase('Measure'), type: 'select', options: MEASURE_OPS}, ...(v.op !== 'count' ? [{key: 'of', label: phrase('Of'), type: 'select', options: nums.map(p => [p.name, p.name]), hint: nums.length ? '' : phrase('This type has no numeric property.')}] : []),
        ...filterFields(v, type, 'aggregate')];
    },
    label: ex ? phrase('Save') : phrase('Add'), run(v) {
      const type = typeOf(types(), v.type); if (!type) return phrase('Choose an object type.');
      if (mode === 'series' && !v.tsProp) return phrase('This type has no date property.');
      const query = aggregateQuery(type, {filters: filtersOf(v), measures: [v.op === 'count' ? {op: 'count'} : {op: v.op, property: v.of}], groupBy: mode === 'group' ? [v.group] : [], timeSeries: mode === 'series' ? {property: v.tsProp, interval: v.interval} : null, limit: mode === 'group' ? 100 : undefined});
      const label = v.op === 'count' ? phrase('Count') : phrase`${MEASURE_OPS.find(o => o[0] === v.op)[1]} of ${v.of}`;
      saveCard(cur, ex, makeCard(ex?.id || nextId(cur.cards), v.title.trim() || (mode === 'group' ? phrase`${label} by ${v.group}` : mode === 'series' ? phrase`${label} per ${v.interval}` : label), 'aggregate', query));
    }});
}
function saveCard(cur, ex, c) {
  if (ex) cur.cards = cur.cards.map(x => x.id === ex.id ? c : x); else cur.cards.push(c);
  cur.dirty = true; render(); void runCard(cur, c, controller.signal);
}
const guard = () => { const cur = quiverState().cur; return cur?.status === 'ready' ? cur : null; };

export const QRA = {
  rqRetry() { return loadQuiver(); },
  rqNew() {
    openForm({title: phrase('New analysis'), vals: {name: '', type: types()[0]?.id}, fields: [{key: 'name', label: phrase('Name'), req: true, ph: phrase('Late orders')}], label: phrase('Create'), run(v) {
      const name = v.name.trim(); if (!name) return phrase('Enter a name.');
      appsApi.createAnalysis(analysisBody(name, [])).then(({doc}) => { toast(phrase`Analysis "${name}" created`); location.hash = '#/quiver?open=' + encodeURIComponent(doc.application.ref.id); }, error => toast(describe(error), true));
    }});
  },
  rqRename() {
    const cur = guard(); if (!cur) return;
    openForm({title: phrase('Rename analysis'), vals: {name: cur.title}, fields: [{key: 'name', label: phrase('Name'), req: true}], label: phrase('Save'), run(v) { cur.title = v.name.trim().slice(0, 256); touch(cur); }});
  },
  rqAddObjects() { if (guard()) objectsForm(); },
  rqAddAgg(el) { if (guard()) aggregateForm(el.dataset.value || 'group'); },
  rqCardEdit(el) {
    const cur = guard(), c = cur?.cards.find(x => x.id === el.dataset.card); if (!c) return;
    if (c.kind === 'objects') objectsForm(c); else if (c.kind === 'aggregate') aggregateForm(cardKind(c), c);
  },
  rqCardDel(el) { const cur = guard(); if (!cur) return; cur.cards = cur.cards.filter(c => c.id !== el.dataset.card); delete cur.results[el.dataset.card]; touch(cur); },
  rqCardRun(el) { const cur = guard(), c = cur?.cards.find(x => x.id === el.dataset.card); if (c) void runCard(cur, c, controller.signal); },
  async rqSave() {
    const cur = guard(); if (!cur || cur.saving) return;
    cur.saving = true; cur.error = ''; render();
    try { const r = await appsApi.saveAnalysis(cur.id, analysisBody(cur.title, cur.cards), cur.etag); Object.assign(cur, {etag: r.etag, doc: r.doc, dirty: false}); toast(phrase('Analysis saved')); }
    catch (error) { cur.error = describe(error); }
    cur.saving = false; render();
  },
  async rqPublish() {
    const cur = guard(); if (!cur || cur.saving) return;
    cur.saving = true; cur.error = ''; render();
    try {
      if (cur.dirty) { const s = await appsApi.saveAnalysis(cur.id, analysisBody(cur.title, cur.cards), cur.etag); cur.etag = s.etag; cur.dirty = false; }
      const r = await appsApi.publishAnalysis(cur.id, cur.etag); Object.assign(cur, {etag: r.etag, doc: r.doc}); toast(phrase('Analysis published'));
    } catch (error) { cur.error = describe(error); }
    cur.saving = false; render();
  },
  // Canvas or Graph: just the way to see the same cards; nothing changes in the analysis.
  rqMode(el) { quiverState().mode = el.dataset.value === 'graph' ? 'graph' : 'canvas'; render(); },
  // ANL-01: "Create dashboard" creates on the server a Workshop module with the Quiver panel, which shows the cards published in this
  // analysis. Before, saves what is pending and publishes if the draft is not the current publication (the panel shows the publication).
  rqDashboard() {
    const cur = guard(); if (!cur || cur.saving) return;
    if (!cur.cards.length) return toast(t('quiver.dashNoCards'), true);
    openForm({title: t('quiver.dashTitle'), note: t('quiver.dashNote'), vals: {name: t('quiver.dashName', {name: cur.title}).slice(0, 256)}, fields: [{key: 'name', label: t('quiver.dashNameLabel'), req: true}], label: t('quiver.dashCreate'), async run(v) {
      const name = v.name.trim(); if (!name) return t('quiver.dashNameRequired');
      cur.saving = true; cur.error = ''; render();
      try {
        if (cur.dirty) { const s = await appsApi.saveAnalysis(cur.id, analysisBody(cur.title, cur.cards), cur.etag); Object.assign(cur, {etag: s.etag, doc: s.doc, dirty: false}); }
        const app = cur.doc.application, release = app.release ? (await appsApi.analysisVersion(cur.id, app.release.version)).doc.application : null;
        if (app.state !== 'published' && release?.documentDigest !== app.documentDigest) { const p = await appsApi.publishAnalysis(cur.id, cur.etag); Object.assign(cur, {etag: p.etag, doc: p.doc}); }
        const {doc: made} = await appsApi.create(dashboardBody(dashboardDoc(name, cur.doc.application)));
        cur.dashboard = {id: made.application.ref.id, title: made.application.title};
        toast(t('quiver.dashCreated', {name: made.application.title}));
      } catch (error) { return describe(error); }
      finally { cur.saving = false; render(); }
    }});
  },
  rqShare(el) { const cur = guard(); if (cur) openItemShare({kind: 'app', id: cur.id, name: cur.title, link: '#/quiver?open=' + cur.id}, el); },
};
export const QRI = {
  rqQuery(el) { quiverState().q = el.value; render(); },
};
