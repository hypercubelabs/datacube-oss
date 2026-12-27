import {phrase} from '../core/i18n.js';
import {catalogScope} from '../core/catalog-cache.js';
// Actions of the shared tags editor (components/tags-editor.js). Registered with the Catalog actions (actions/catalog.js),
// so any screen that mounts tagsSection({kind, id}) gets them. The dialog is the overlay type "tagsEditor".
import {S} from '../core/store.js';
import {render, renderOverlay} from '../shell/render.js';
import {openOverlay, closeOverlay} from '../overlays/layer.js';
import {focus} from '../core/utils.js';
import {toast} from '../ui/toast.js';
import {tagsApi, validateTags, TAG_LIMITS} from '../services/tags-api.js';
import {governedTags} from '../services/governance-api.js';
import {tagsCache, tagsListeners, loadTags} from '../components/tags-editor.js';

const current = () => S.ui.overlay?.type === 'tagsEditor' ? S.ui.overlay : null;
const describe = error => error.status === 403 ? phrase('You need to own this object or have APPLY TAG on it (and USE on its catalog and schema) to change its tags.') : error.message || phrase('The tags were not saved.');
const conflict = error => error.code === 'revision_conflict' || error.status === 409 || error.status === 412;
// Puts the caret back after the dialog was drawn again (typing in a box that opens a list).
function redrawOverlay(el) {
  const key = el?.dataset?.focus, pos = el?.selectionStart;
  renderOverlay();
  const next = key && document.querySelector(`[data-focus="${CSS.escape(key)}"]`);
  if (!next) return;
  next.focus({preventScroll: true});
  try { if (pos != null) next.setSelectionRange(pos, pos); } catch { /* not a text box */ }
}
const governedOf = (o, key) => (o.governed || []).find(item => item.key === key);
const draftOf = tags => { const rows = (tags || []).filter(tag => !tag.system).map(tag => ({key: tag.key, value: tag.value || ''})); return rows.length ? rows : [{key: '', value: ''}]; };
function close() { const opener = closeOverlay(); renderOverlay(); focus(opener); }

export const TA = {
  async tagsOpen(el) {
    const {kind, id, name} = el.dataset;
    openOverlay('tagsEditor', el);
    const o = Object.assign(S.ui.overlay, {scope:catalogScope(),kind, id, name: name || id, status: 'loading', draft: [{key: '', value: ''}], keys: [], governed: [], includeSystem: false, combo: null, etag: null, saving: false, error: null});
    renderOverlay();
    try {
      const [fresh, keys, governed] = await Promise.all([tagsApi.get(kind, id), tagsApi.keys('').catch(() => []), governedTags.list().catch(() => [])]);
      if(current()!==o||o.scope!==catalogScope())return;
      tagsCache.set(kind, id, {...fresh, status: 'ready', error: null});
      Object.assign(o, {status: 'ready', draft: draftOf(fresh.tags), keys, governed: governed.map(item => ({key: item.key, values: item.values, system: item.system})), etag: fresh.etag});
      renderOverlay(); focus('[data-focus="tags-key-0"]');
    } catch (error) { if(current()!==o||o.scope!==catalogScope())return; Object.assign(o, {status: 'ready', error: describe(error)}); renderOverlay(); }
  },
  tagsRetry(el) { return loadTags(el.dataset.kind, el.dataset.id); },
  tagsClose() { const o = current(); if (o?.saving) return; close(); },
  tagsComboOpen(el) { const o = current(); if (!o || o.saving) return; const index = Number(el.dataset.index); if (o.combo?.index === index && o.combo.field === el.dataset.field) return; o.combo = {index, field: el.dataset.field}; redrawOverlay(el); },
  tagsPick(el) {
    const o = current(); if (!o || o.saving) return;
    const row = o.draft[Number(el.dataset.index)]; if (!row) return;
    if (el.dataset.field === 'key') { if (row.key !== el.dataset.value) { row.key = el.dataset.value; row.value = ''; delete row.valueText; } }
    else { row.value = el.dataset.value; delete row.valueText; }
    o.combo = null; renderOverlay(); focus(`[data-focus="tags-${el.dataset.field}-${el.dataset.index}"]`);
  },
  tagsAddRow() {
    const o = current(); if (!o || o.saving || o.draft.length >= TAG_LIMITS.perObject) return;
    o.draft.push({key: '', value: ''}); renderOverlay(); focus(`[data-focus="tags-key-${o.draft.length - 1}"]`);
  },
  tagsRemoveRow(el) {
    const o = current(); if (!o || o.saving) return;
    o.draft.splice(Number(el.dataset.index), 1); if (!o.draft.length) o.draft.push({key: '', value: ''}); renderOverlay();
  },
};
export const TI = {
  tagsSystemToggle(el) { const o = current(); if (!o) return; o.includeSystem = el.checked; renderOverlay(); },
  // The text was already taken on every keystroke ('input'); the 'change' fired when the box is removed by the redraw must not redraw again.
  tagsDraft(el, event) {
    if (event?.type === 'change') return;
    const o = current(); if (!o || o.saving) return;
    const row = o.draft[Number(el.dataset.index)]; if (!row || !['key', 'value'].includes(el.name)) return;
    if (el.name === 'value' && governedOf(o, row.key)?.values?.length) { row.valueText = el.value; o.combo = {index: Number(el.dataset.index), field: 'value'}; redrawOverlay(el); return; }
    row[el.name] = el.value;
    if (el.name === 'key') { o.combo = {index: Number(el.dataset.index), field: 'key'}; redrawOverlay(el); return; }
  },
};
export const TS = {
  async tagsSave() {
    const o = current(); if(!o||o.saving||o.status!=='ready'||o.scope!==catalogScope())return;
    for (const row of o.draft) { const g = governedOf(o, row.key); if (g?.values?.length && row.value && !g.values.includes(row.value)) { o.error = phrase`"${row.value}" is not an allowed value of the governed tag ${row.key}.`; renderOverlay(); return; } }
    const {tags, error} = validateTags(o.draft);
    if (error) { o.error = error; renderOverlay(); return; }
    o.saving = true; o.error = null; renderOverlay();
    try {
      const saved = await tagsApi.put(o.kind, o.id, tags, o.etag);
      if(current()!==o||o.scope!==catalogScope())return;
      tagsCache.set(o.kind, o.id, {...saved, status: 'ready', error: null});
      close(); toast(phrase('Saved'), false, {placement: 'side', title: phrase('Tags saved')}); render();
      for (const listener of tagsListeners) listener(o.kind, o.id);
    } catch (failure) {
      if(current()!==o||o.scope!==catalogScope())return;
      o.saving = false;
      if (conflict(failure)) { try { const fresh = await tagsApi.get(o.kind, o.id); if(current()!==o||o.scope!==catalogScope())return;Object.assign(o,{etag:fresh.etag,draft:draftOf(fresh.tags)}); } catch { /* keep the draft */ } o.error = phrase('These tags changed elsewhere. The latest tags were loaded; review and save again.'); }
      else o.error = describe(failure);
      renderOverlay();
    }
  },
};
