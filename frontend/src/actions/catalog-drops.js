// Catalog: delete a table (DROP TABLE) on /v1/tables. the reference product has no dropped-tables screen: UNDROP is a SQL command.
import {phrase} from '../core/i18n.js';
import {S} from '../core/store.js';
import {render, renderOverlay} from '../shell/render.js';
import {openOverlay, closeOverlay} from '../overlays/layer.js';
import {toast} from '../ui/toast.js';
import {catalogApi} from '../services/catalog-api.js';

const state = () => S.ui.catalog;
const dialog = () => S.ui.overlay?.type === 'catalogDeleteTable' ? S.ui.overlay : null;
// The schema page and the tree list their tables from a cache: forget the schema so the next visit reads it again.
function forget(schemaId) { const c = state(); if (!c) return; delete c.children?.[schemaId]; if (c.treeLoads) delete c.treeLoads[schemaId]; }
export const CDA = {
  catalogTableDeleteAsk(el) {
    const table = state()?.table; if (!table?.etag) throw Error(phrase('Open an authorized table first.'));
    closeOverlay(); openOverlay('catalogDeleteTable', el);
    Object.assign(S.ui.overlay, {id: table.id, name: table.name, error: null, saving: false}); renderOverlay();
  },
  async catalogTableDelete() {
    const o = dialog(), table = state()?.table; if (!o || o.saving || !table) return;
    o.saving = true; o.error = null; renderOverlay();
    try {
      await catalogApi.deleteTable(table);
      const schemaId = `${table.catalog}.${table.schema}`;
      closeOverlay(); renderOverlay(); forget(schemaId); state().table = null;
      toast(phrase`Table ${table.name} deleted`);
      location.hash = '#/catalog?schema=' + encodeURIComponent(schemaId);
    } catch (error) {
      if (dialog() !== o) return;
      o.saving = false;
      o.error = error?.status === 409 || error?.status === 412 ? phrase('This table changed in the meantime. Reload it and try again.') : error?.status === 403 || error?.status === 404 ? phrase('You can delete only tables you can modify.') : error.message;
      renderOverlay();
    }
  },
};
export const CDS = {catalogTableDeleteForm: () => CDA.catalogTableDelete()};
