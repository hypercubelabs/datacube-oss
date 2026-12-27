// Actions of the shared lineage list (components/lineage-section.js); registered with the Catalog actions.
import {render} from '../shell/render.js';
import {lineageCache, loadLineage} from '../components/lineage-section.js';

export const LA = {
  lineageRefresh(el) { return loadLineage(el.dataset.kind, el.dataset.id,el.dataset.catalog); },
};
export const LI = {
  // Type, direction and period filter the graph already loaded (Refresh lineage data reads again from server).
  lineageFilter(el) {
    const entry = lineageCache.get(el.dataset.kind, el.dataset.id,el.dataset.catalog); if (!entry || !['type', 'direction', 'period'].includes(el.dataset.field)) return;
    entry[el.dataset.field] = el.value; if (entry.status === 'ready') render(); else return loadLineage(el.dataset.kind, el.dataset.id,el.dataset.catalog);
  },
  // The text only narrows what is already loaded.
  lineageQuery(el) {
    const entry = lineageCache.get(el.dataset.kind, el.dataset.id,el.dataset.catalog); if (!entry) return;
    entry.q = el.value; const pos = el.selectionStart; render();
    const input = document.querySelector('.lineage-filter'); input?.focus(); try { input?.setSelectionRange(pos, pos); } catch { /* no career */ }
  },
};
