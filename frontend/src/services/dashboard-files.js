// Export and Import from the dashboard (DAT-276, DSH-06 and DSH-15). The file takes the draft as the server returns it (title, pages,
// filters and datasets), in the Datacube's own format; Import sends this document to POST /v1/dashboards, which validates everything.
// Saved queries are pointed out by id and version: in the target workspace they become those of this workspace and if they
// do not exist or the person cannot read them, the widget shows the server refusal (nothing is copied or invented).
import {phrase} from '../core/i18n.js';
import {draftBody} from './dashboard-bodies.js';

export const DASHBOARD_FILE_FORMAT = 'datacube-dashboard';
export const DASHBOARD_FILE_MAX = 2_000_000;
const fileName = title => String(title || 'dashboard').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 120) + '.dashboard.json';
// Open document (u.selected.doc) → file to download.
export function exportDashboard(doc) {
  const body = draftBody(doc);
  return {filename: fileName(body.title), text: JSON.stringify({format: DASHBOARD_FILE_FORMAT, version: 1, name: body.title, document: {pages: body.pages, filters: body.filters, ...(body.datasets?.length ? {datasets: body.datasets} : {})}}, null, 2)};
}
const rebind = (ref, scope) => ref && typeof ref === 'object' ? {...ref, tenantId: scope.tenantId, workspaceId: scope.workspaceId} : ref;
// File text → {title, pages, filters, datasets} ready for POST, with queries in the session workspace.
export function parseDashboardFile(text, scope) {
  let value;
  try { value = JSON.parse(text); } catch { throw new Error(phrase('Choose a valid dashboard JSON file.')); }
  if (!value || value.format !== DASHBOARD_FILE_FORMAT || value.version !== 1 || typeof value.name !== 'string' || !value.name.trim() || !Array.isArray(value.document?.pages)) throw new Error(phrase('Choose a dashboard exported from Datacube (.dashboard.json). Native .lvdash.json files are not supported yet.'));
  const pages = value.document.pages.map(page => ({...page, widgets: (Array.isArray(page?.widgets) ? page.widgets : []).map(w => w?.query ? {...w, query: rebind(w.query, scope)} : w)}));
  const body = draftBody({title: value.name.trim().slice(0, 120), pages, filters: Array.isArray(value.document.filters) ? value.document.filters : [], datasets: Array.isArray(value.document.datasets) ? value.document.datasets.map(ref => rebind(ref, scope)) : []});
  return {title: body.title, pages: body.pages, filters: body.filters, ...(body.datasets?.length ? {datasets: body.datasets} : {})};
}
