// Catalog items that lead to screens that already exist (DAT-248, CAT front): Visual data prep from the table (Open in and Create),
// Create schema (Table, Function, Model) and Use with BI tools. Each opens the resource's owner screen; nothing is saved here.
import {S} from '../core/store.js';
import {render, renderOverlay} from '../shell/render.js';
import {closeOverlay, openOverlay} from '../overlays/layer.js';
import {BI_SERVICES, biCloudValues} from '../overlays/catalog-bi-dialog.js';
import {settingsHref} from '../core/settings-navigation.js';
import {toast} from '../ui/toast.js';
import {createVisualPrep} from './visual-data-prep.js';
import {sessionCompute} from '../services/session-compute.js';
import {visualPrepFromTable, schemaCreateHref} from '../services/catalog-destinations.js';
import {computeWarehouses} from '../services/compute-warehouses.js';
import {connectionFile, tableOf} from '../services/compute-connect-code.js';
import {phrase, t} from '../core/i18n.js';

const closeMenu = () => { if (S.ui.overlay) { closeOverlay(); renderOverlay(); } };
export const CLA = {
  // Compute of the Catalog (CAT-30): the SQL warehouse chosen for this session, shared with the other screens that run SQL.
  catalogComputePick(el) {
    closeOverlay(); renderOverlay();
    try { sessionCompute.select(el.dataset.value); render(); }
    catch (error) { toast(error.message, true); }
  },
  async catalogVisualPrep() {
    closeMenu();
    try { await createVisualPrep({document: visualPrepFromTable(S.ui.catalog?.table)}); }
    catch (error) { toast(error.message || phrase('The visual data prep was not created.'), true); }
  },
  catalogSchemaNew(el) {
    closeMenu();
    try { location.hash = schemaCreateHref(el.dataset.value, S.ui.catalog?.object); }
    catch (error) { toast(error.message, true); }
  },
  // Use with BI tools: the connection data (hostname, port, HTTP path, JDBC) is in the SQL warehouse that Catalog uses.
  catalogBiTools() {
    const pool = sessionCompute.current();
    if (!pool?.id) { toast(phrase('No SQL warehouse is available to connect BI tools.'), true); return; }
    location.hash = `#/compute?${new URLSearchParams({warehouse: pool.id, section: 'connection-details'})}`;
  },
  // Open in Tableau Desktop / Open in Power BI Desktop (DAT-264): Download the connection file (.tds or .pbids) from the open table,
  // with the actual details of the SQL warehouse of Catalog (GET /v1/compute-pools/{id}/connection), the same file proved in
  // Connect with Tableau / Power BI from the warehouse. Open the file opens the Desktop; it asks the user token and a personal access token.
  async catalogOpenBiTool(el) {
    closeMenu();
    const tool = el.dataset.value === 'Power BI' ? 'Power BI' : 'Tableau', table = tableOf(S.ui.catalog?.table), pool = sessionCompute.current();
    if (!table) { toast(t('catalog.bi.noTable'), true); return; }
    if (!pool?.id) { toast(t('catalog.bi.noWarehouse'), true); return; }
    try {
      const file = connectionFile(tool, await computeWarehouses.connection(pool.id), pool.name, table);
      if (!file) throw new Error(t('catalog.bi.noFile'));
      const url = URL.createObjectURL(new Blob([file.content], {type: file.type})), link = document.createElement('a');
      link.href = url; link.download = file.name; document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast(t(tool === 'Tableau' ? 'catalog.bi.tableauDownloaded' : 'catalog.bi.powerBiDownloaded', {file: file.name}));
    } catch (error) { toast(error.message || t('catalog.bi.noFile'), true); }
  },
  // Open in Tableau Cloud / Open in Power BI workspace (CAT-13): without account of the partner, the flow to his website. The dialog
  // brings the connection values of the warehouse and the table catalog; PAT is created in Developer and the open URL takes no secret.
  async catalogOpenBiCloud(el) {
    closeMenu();
    const tool = el.dataset.value === 'Power BI' ? 'Power BI' : 'Tableau', table = tableOf(S.ui.catalog?.table), pool = sessionCompute.current();
    if (!table) { toast(t('catalog.bi.noTable'), true); return; }
    if (!pool?.id) { toast(t('catalog.bi.noWarehouse'), true); return; }
    try {
      const conn = await computeWarehouses.connection(pool.id);
      if (!conn) throw new Error(t('catalog.bi.cloudNoConn'));
      closeOverlay(); openOverlay('catalogBiCloud', el); Object.assign(S.ui.overlay, {tool, conn, table}); renderOverlay();
    } catch (error) { toast(error.message || t('catalog.bi.cloudNoConn'), true); }
  },
  async catalogBiCloudCopy() {
    const o = S.ui.overlay; if (o?.type !== 'catalogBiCloud') return;
    try { await navigator.clipboard.writeText(biCloudValues(o.tool, o.conn, o.table).map(([k, v]) => k + ': ' + v).join('\n')); toast(t('catalog.bi.cloudCopied')); }
    catch { toast(phrase('Copy is unavailable in this browser'), true); }
  },
  catalogBiCloudOpen() {
    const o = S.ui.overlay; if (o?.type !== 'catalogBiCloud') return;
    window.open(BI_SERVICES[o.tool].url, '_blank', 'noopener,noreferrer');
  },
  catalogBiCloudToken() {
    if (S.ui.overlay?.type !== 'catalogBiCloud') return;
    closeOverlay(); renderOverlay(); location.hash = settingsHref('developer') + '&view=access-tokens';
  },
};
