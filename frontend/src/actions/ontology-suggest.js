// Suggest ontology with Tess: the window (catalogue, schema, tables and options), the order follow-up and the revision of the branch he recorded.
// Edit, remove and undo change the branch itself by the branch API (one owner only): the screen does not keep copy of ontology.
import {S} from '../core/store.js';
import {t} from '../core/i18n.js';
import {render} from '../shell/render.js';
import {toast} from '../ui/toast.js';
import {catalogApi} from '../services/catalog-api.js';
import {branchApi} from '../services/ontology-branches-api.js';
import {sessionInfo} from '../core/session-info.js';
import {suggestApi, startBody, defaultBranchName} from '../services/ontology-suggest-api.js';

const goto = hash => { location.hash = hash.replace(/^#/, ''); };
const friendly = (error, key) => error?.serverMessage || error?.message || t(key);
export const sgState = () => (S.ui.sg ||= {modal: null, view: null});
const modalState = () => sgState().modal;
const viewState = () => sgState().view;
let timer = null, controller = null;

async function loadTables(m) {
  m.tables = {status: 'loading', items: []}; render();
  try {
    const items = await catalogApi.listTables(m.form.catalog, m.form.schema);
    if (modalState() !== m) return;
    m.tables = {status: 'ready', items: items.map(x => x.name).sort()};
    // Nothing is marked: the person chooses the tables (table with personal data does not enter by carelessness).
    m.form.selected = new Set();
  } catch (error) { m.tables = {status: 'error', items: [], error: friendly(error, 'ontology.suggest.loadFail')}; }
  render();
}
async function loadSchemas(m) {
  m.schemas = []; m.tables = {status: 'loading', items: []}; render();
  try {
    m.schemas = (await catalogApi.listSchemas(m.form.catalog)).map(x => x.name).filter(n => n !== 'information_schema').sort();
    m.form.schema = m.schemas[0] || '';
    m.form.branchName = defaultBranchName(m.form.schema);
    if (m.form.schema) await loadTables(m); else { m.tables = {status: 'ready', items: []}; render(); }
  } catch (error) { m.tables = {status: 'error', items: [], error: friendly(error, 'ontology.suggest.loadFail')}; render(); }
}

/** Keep track of the order while its screen is open: GET advances the work on the server. */
export async function loadSuggestion(id) {
  clearTimeout(timer); controller?.abort(); controller = new AbortController();
  const signal = controller.signal;
  const prior = viewState();
  const v = prior?.id === id ? prior : (sgState().view = {id, status: 'loading', data: null, error: '', open: {}, drafts: {}, editing: null, removedTypes: {}, removedLinks: {}, targets: {}, busy: false});
  if (v !== prior) render();
  // Reading equal to the previous one does not redesign the screen: the animation of Tess goes on without blinking.
  const before = JSON.stringify([v.status, v.error, v.data]);
  try {
    v.data = await suggestApi.get(id, signal);
    if (signal.aborted) return;
    v.status = 'ready'; v.error = '';
  } catch (error) { if (signal.aborted) return; v.status = 'error'; v.error = [403, 404].includes(error?.status) ? t('ontology.suggest.loadFail') : friendly(error, 'ontology.suggest.loadFail'); }
  if (JSON.stringify([v.status, v.error, v.data]) !== before) render();
  if (v.data?.state === 'ready' && v.data.branchId && !v.prefetched) void prefetchDrafts(v);
  if (v.data?.state === 'running') timer = setTimeout(() => { const p = S.ui.params || {}; if (S.ui.route === 'ontology' && p.view === 'suggestion' && p.id === id) loadSuggestion(id); }, 1500);
}
export function leaveSuggestion() { clearTimeout(timer); controller?.abort(); }

async function draftOf(typeId) {
  const v = viewState();
  if (!v.drafts[typeId]) v.drafts[typeId] = (await branchApi.resource(v.data.branchId, 'object-type', typeId)).draft;
  return v.drafts[typeId];
}
/** With the revision ready, read the draft of each branch type at once. Branch is the truth: Tess's description, the target that the person chose,
 * the connection and the type that she removed (including before reloading the page) come out of it, not from the screen memory. */
async function prefetchDrafts(v) {
  v.prefetched = true;
  const types = v.data.result?.types || [];
  await Promise.all(types.map(async x => {
    if (v.drafts[x.typeId]) return;
    try { v.drafts[x.typeId] = (await branchApi.resource(v.data.branchId, 'object-type', x.typeId)).draft; }
    catch (error) { if (error?.status === 404 && !v.removedTypes[x.typeId]) v.removedTypes[x.typeId] = {draft: null, affected: []}; }
  }));
  for (const link of v.data.result?.links || []) {
    const draft = v.drafts[link.from.typeId];
    if (!draft || link.excluded || v.removedTypes[link.from.typeId] || v.removedTypes[link.to.typeId]) continue;
    const relation = draft.relations.find(r => r.name === link.relationName);
    if (!relation) {
      // Undo restores only the original many-to-one relationship. Junction tables require a separate step.
      if (!v.removedLinks[link.id]) v.removedLinks[link.id] = link.via ? {} : {before: {...draft, relations: [...draft.relations, {name: link.relationName, targetType: typeRef(link.to.typeId), cardinality: 'one', onDelete: 'unlink', sourceProperty: link.from.column}]}};
      continue;
    }
    const alt = relation.targetType.id !== link.to.typeId && link.alternatives.find(a => a.typeId === relation.targetType.id);
    if (alt) v.targets[link.id] = {typeId: alt.typeId, table: alt.table, column: alt.column, matchedPct: alt.matchedPct};
    else delete v.targets[link.id];
  }
  if (viewState() === v) render();
}
/** Reference to a type of workspace of who is on the screen (the branch and the types are his). */
const typeRef = id => { const s = sessionInfo.get(); return {tenantId: s.tenantId, workspaceId: s.workspaceId, kind: 'object-type', id, version: '1'}; };
async function putDraft(typeId, draft) {
  const v = viewState();
  await branchApi.put(v.data.branchId, 'object-type', typeId, draft);
  v.drafts[typeId] = draft;
}
async function guarded(work, ok = 'ontology.suggest.saved') {
  const v = viewState();
  if (!v || v.busy) return;
  v.busy = true; render();
  try { await work(); toast(t(ok)); }
  catch (error) { toast(friendly(error, 'ontology.suggest.saveFail')); }
  finally { v.busy = false; render(); }
}
const liveLinksTo = typeId => (viewState().data?.result?.links || []).filter(l => l.to.typeId === typeId && !l.excluded && !viewState().removedLinks[l.id] && l.from.typeId !== typeId);

export const SGA = {
  async sgOpen() {
    const m = sgState().modal = {status: 'loading', catalogs: [], schemas: [], tables: {status: 'idle', items: []}, error: '', busy: false,
      form: {catalog: '', schema: '', selected: new Set(), sendSamples: true, useSavedQueries: true, branchName: ''}};
    render();
    try {
      m.catalogs = (await catalogApi.listCatalogs()).map(c => c.name).sort();
      m.form.catalog = m.catalogs.includes('main') ? 'main' : m.catalogs[0] || '';
      m.status = 'ready';
      if (m.form.catalog) await loadSchemas(m);
    } catch (error) { m.status = 'error'; m.error = friendly(error, 'ontology.suggest.loadFail'); render(); }
  },
  sgClose() { sgState().modal = null; render(); },
  sgTable(el) { const m = modalState(); if (!m) return; const name = el.dataset.value; m.error = ''; if (el.checked && m.form.selected.size >= 30) { el.checked = false; m.error = t('ontology.suggest.tooMany'); } else if (el.checked) m.form.selected.add(name); else m.form.selected.delete(name); render(); },
  sgSamples(el) { const m = modalState(); if (m) m.form.sendSamples = !!el.checked; },
  sgQueries(el) { const m = modalState(); if (m) m.form.useSavedQueries = !!el.checked; },
  async sgStart() {
    const m = modalState();
    if (!m || m.busy) return;
    if (!m.form.selected.size) { m.error = t('ontology.suggest.pickOne'); render(); return; }
    m.busy = true; m.error = ''; render();
    try {
      const created = await suggestApi.start(startBody(m.form));
      sgState().modal = null;
      sgState().view = null;
      goto(`#/ontology?view=suggestion&id=${encodeURIComponent(created.id)}`);
    } catch (error) { m.busy = false; m.error = friendly(error, 'ontology.suggest.startFail'); render(); }
  },
  async sgCancelRun() {
    const v = viewState();
    if (!v?.data || v.busy) return;
    v.busy = true; render();
    try { v.data = await suggestApi.cancel(v.id); } catch (error) { toast(friendly(error, 'ontology.suggest.saveFail')); }
    v.busy = false; render();
  },
  async sgProps(el) {
    const v = viewState(), id = el.dataset.id;
    if (!v) return;
    v.open[id] = !v.open[id]; render();
    if (v.open[id] && !v.drafts[id]) { try { await draftOf(id); } catch (error) { toast(friendly(error, 'ontology.suggest.loadFail')); } render(); }
  },
  async sgEdit(el) {
    const v = viewState(), id = el.dataset.id;
    try { await draftOf(id); v.editing = id; } catch (error) { toast(friendly(error, 'ontology.suggest.loadFail')); }
    render();
  },
  sgSave(el) {
    const v = viewState(), id = el.dataset.id;
    const name = document.getElementById(`sg-name-${id}`)?.value.trim(), desc = document.getElementById(`sg-desc-${id}`)?.value.trim() ?? '';
    return guarded(async () => {
      const draft = structuredClone(await draftOf(id));
      if (name) draft.displayName = name.slice(0, 256);
      draft.description = desc.slice(0, 2000);
      await putDraft(id, draft);
      v.editing = null;
    });
  },
  sgRemoveType(el) {
    const v = viewState(), id = el.dataset.id;
    return guarded(async () => {
      // Other types' links to this one come out first: the merge would refuse a relationship to a guy who won't be created.
      const affected = [];
      for (const link of liveLinksTo(id)) {
        const before = structuredClone(await draftOf(link.from.typeId));
        const after = {...before, relations: before.relations.filter(r => r.targetType.id !== id)};
        await putDraft(link.from.typeId, after);
        affected.push({typeId: link.from.typeId, before, linkId: link.id});
        v.removedLinks[link.id] = {withType: id};
      }
      const draft = structuredClone(await draftOf(id));
      await branchApi.revert(v.data.branchId, 'object-type', id);
      v.removedTypes[id] = {draft, affected};
    });
  },
  sgUndoType(el) {
    const v = viewState(), id = el.dataset.id, removed = v.removedTypes[id];
    if (!removed) return;
    return guarded(async () => {
      await putDraft(id, removed.draft);
      for (const a of removed.affected) { await putDraft(a.typeId, a.before); delete v.removedLinks[a.linkId]; }
      delete v.removedTypes[id];
    });
  },
  sgRemoveLink(el) {
    const v = viewState(), link = v.data.result.links.find(l => l.id === el.dataset.id);
    if (!link) return;
    return guarded(async () => {
      const before = structuredClone(await draftOf(link.from.typeId));
      await putDraft(link.from.typeId, {...before, relations: before.relations.filter(r => r.name !== link.relationName)});
      v.removedLinks[link.id] = {before};
    });
  },
  sgUndoLink(el) {
    const v = viewState(), removed = v.removedLinks[el.dataset.id], link = v.data.result.links.find(l => l.id === el.dataset.id);
    if (!removed?.before || !link) return;
    return guarded(async () => { await putDraft(link.from.typeId, removed.before); delete v.removedLinks[link.id]; });
  },
};
export const SGI = {
  /** Switches the tip of a connection to another that also passed in the test: changes the target of the relationship in the draft of the source type. */
  sgTarget(el) {
    const v = viewState(), link = v?.data?.result?.links.find(l => l.id === el.dataset.id);
    if (!link) return;
    const current = v.targets[link.id];
    const options = current ? [current, {...link.to, matchedPct: link.evidence.matchedPct}, ...link.alternatives.filter(a => a.table !== current.table || a.column !== current.column)] : [{...link.to, matchedPct: link.evidence.matchedPct}, ...link.alternatives];
    const pick = options[Number(el.value)];
    if (!pick || pick === options[0]) return;
    return guarded(async () => {
      const before = structuredClone(await draftOf(link.from.typeId));
      const relations = before.relations.map(r => r.name === link.relationName ? {...r, targetType: {...r.targetType, id: pick.typeId}} : r);
      await putDraft(link.from.typeId, {...before, relations});
      if (pick.typeId === link.to.typeId && pick.table === link.to.table) delete v.targets[link.id];
      else v.targets[link.id] = {typeId: pick.typeId, table: pick.table, column: pick.column, matchedPct: pick.matchedPct};
    });
  },
  sgCatalog(el) { const m = modalState(); if (!m) return; m.form.catalog = el.value; void loadSchemas(m); },
  sgSchema(el) { const m = modalState(); if (!m) return; m.form.schema = el.value; m.form.branchName = defaultBranchName(el.value); void loadTables(m); },
  sgBranch(el) { const m = modalState(); if (m) m.form.branchName = el.value.slice(0, 80); },
};
