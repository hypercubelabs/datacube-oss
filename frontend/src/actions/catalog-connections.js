// Catalog › Connect / Settings › External Data (External Data in the reference product): External Locations, Credentials and Connections.
// Connections: the database connections of the installation and the edit dialog; the server keeps host, port, database and user as
// created and only the password can be replaced (PUT .../password). External Locations and Credentials (DAT-248, CAT-01/03/09) are
// catalog objects kept on the server with permission; the secret access key of a credential goes to the vault and never comes back.
import {S} from '../core/store.js';
import {render} from '../shell/render.js';
import {focus,esc} from '../core/utils.js';
import {toast} from '../ui/toast.js';
import {databaseConnections as api, DRIVERS, FEDERATION_DRIVERS, connectorError} from '../services/database-connections.js';
import {foreignCatalogsApi, foreignCatalogError} from '../services/foreign-catalogs.js';
import {credentialsApi, locationsApi, metadataApi, lineageApi, credentialBody, locationBody, metadataBody, lineageBody, externalDataError, lineageError, CREDENTIAL_TYPES, SYSTEM_TYPES} from '../services/external-data-api.js';
import {phrase, intlLocale, t} from '../core/i18n.js';
import {closeOverlay} from '../overlays/layer.js';
import {ic} from '../core/icons.js';

let epoch = 0;
const TABS = ['locations', 'credentials', 'connections', 'metadata'];
const DETAIL_PARAMS = {locations: 'externalLocation', credentials: 'storageCredential', metadata: 'externalMetadata'};
export function externalDataHref(kind, name, tab = 'overview') {
  if (!TABS.includes(kind)) return '#/catalog';
  const params = name && DETAIL_PARAMS[kind] ? {[DETAIL_PARAMS[kind]]: name} : {externalData: kind};
  if (kind === 'metadata' && name && tab === 'lineage') params.tab = 'Lineage';
  return '#/catalog?' + new URLSearchParams(params);
}
export function externalDataRoute(params = {}) {
  if (['table', 'catalog', 'schema', 'volume', 'function', 'metric', 'govern', 'sharing'].some(key => params[key])) return null;
  for (const [kind, key] of Object.entries(DETAIL_PARAMS)) if (params[key]) return {kind, name: params[key], tab: params.tab === 'Lineage' ? 'lineage' : 'overview'};
  return TABS.includes(params.externalData) ? {kind: params.externalData} : null;
}
export function navigateExternalData(kind, name, tab) {
  const href = externalDataHref(kind, name, tab);
  if (location.hash === href) return loadExternalDataRoute({kind, name, tab});
  location.hash = href;
}
export const connectionsState = () => S.ui.catalogConnections ||= {status: 'idle', items: [], query: '', dialog: null, error: null, tab: 'connections', locations: {status: 'idle', items: [], error: null}, credentials: {status: 'idle', items: [], error: null}, metadata: {status: 'idle', items: [], error: null}, create: null};
export async function loadConnections() {
  const u = connectionsState(), mine = ++epoch;
  Object.assign(u, {status: 'loading', error: null, dialog: null, tab: 'connections'}); render();
  try { const items = await api.list(); if (mine !== epoch) return; Object.assign(u, {status: 'ready', items}); }
  catch (error) { if (mine !== epoch) return; Object.assign(u, {status: 'error', error: connectorError(error)}); }
  render();
}
const when = value => Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString(intlLocale(), {dateStyle: 'medium', timeStyle: 'short'}) : '—';
const external = {locations: locationsApi, credentials: credentialsApi, metadata: metadataApi};
const epochs = {locations: 0, credentials: 0, metadata: 0};
export function cancelExternalData() {
  epoch++;
  for (const kind of Object.keys(epochs)) epochs[kind]++;
  const u = connectionsState();
  u.detail = null; u.dialog = null; u.create = null; u.remove = null; u.lineageCreate = null; u.lineageRemove = null;
}
/** Loads the External Locations or Credentials list of the server (only what the person can read). */
export async function loadExternal(kind) {
  const u = connectionsState(), list = u[kind], mine = ++epochs[kind];
  Object.assign(list, {status: 'loading', error: null}); render();
  try { const items = await external[kind].list(); if (mine !== epochs[kind]) return; Object.assign(list, {status: 'ready', items}); }
  catch (error) { if (mine !== epochs[kind]) return; Object.assign(list, {status: 'error', error: externalDataError(error)}); }
  render();
}
/** Opens Catalog › External Data on a tab (Connect and Settings menus). */
export function openExternalData(tab) {
  if (!TABS.includes(tab)) return;
  const u = connectionsState();
  S.ui.catalog.destination = 'Connections';
  u.query = ''; u.dialog = null; u.detail = null; u.remove = null; u.create = null; u.lineageCreate = null; u.lineageRemove = null;
  if (tab === 'connections') return loadConnections();
  u.tab = tab;
  return loadExternal(tab);
}
export function loadExternalDataRoute(route) {
  if (!route.name) return openExternalData(route.kind);
  const u = connectionsState();
  S.ui.catalog.destination = 'Connections';
  u.tab = route.kind; u.query = ''; u.dialog = null; u.create = null;
  return CCA.xdDetail({dataset: {kind: route.kind, name: route.name, tab: route.tab}}, {navigate: false});
}
export function connectionsPage() {
  const u = connectionsState();
  if (u.detail) return detailPage(u);
  if (u.tab !== 'connections') return externalDataPage(u);
  if (u.status === 'idle') queueMicrotask(loadConnections);
  const q = u.query.trim().toLowerCase(), rows = u.items.filter(c => !q || [c.name, c.host, c.driver].join(' ').toLowerCase().includes(q));

  const body = u.status === 'loading' || u.status === 'idle' ? `<p class="cc-empty" role="status">${phrase`Loading connections…`}</p>`
    : u.status === 'error' ? `<div class="cc-empty" role="alert"><p>${esc(u.error)}</p><button type="button" class="btn" data-a="ccReload">${phrase`Try again`}</button></div>`
    : rows.length ? `<table class="catalog-landing-table cc-table"><thead><tr><th scope="col">${phrase`Type`}</th><th scope="col">${phrase`Name`}</th><th scope="col">URL</th><th scope="col">${phrase`Created at`}</th><th scope="col">${phrase`Owner`}</th><th scope="col">${phrase`Comment`}</th></tr></thead><tbody>${rows.map(c => `<tr><td>${esc(DRIVERS[c.driver]?.label || c.driver)}</td><td><button type="button" class="text-link" data-a="ccEdit" data-id="${esc(c.id)}">${esc(c.name)}</button></td><td>${esc(c.host)}:${esc(c.port)}</td><td>${when(c.createdAt)}</td><td>—</td><td>—</td></tr>`).join('')}</tbody></table>`
    : `<p class="cc-empty">${phrase`You either don't have access to any connections or there are no connections`}</p>`;
  return `${frame(u)}<div class="cc-bar"><label class="cc-filter"><input type="search" aria-label="${phrase`Filter connections`}" placeholder="${phrase`Filter connections`}" value="${esc(u.query)}" data-in="ccFilter" data-focus="cc-filter"></label><span class="cc-count">${phrase`${u.items.length} connections`}</span><span class="cc-spacer"></span><a class="btn primary" href="#/data-ingestion">${phrase`Create connection`}</a></div>${body}${dialog(u)}</section>`;
}
// Breadcrumb, title and the four tabs of External Data.
function frame(u) {
  const tab = (key, label) => `<button type="button" role="tab" aria-selected="${u.tab === key}" class="cc-tab" data-a="xdTab" data-value="${key}">${esc(label)}</button>`;
  return `<section class="cc"><nav class="cc-crumb" aria-label="${phrase`Breadcrumb`}"><button type="button" class="text-link" data-a="ccBack">${phrase`Catalog Explorer`}</button> ›</nav><h1>${esc(t('externalData.title'))}</h1><div class="cc-tabs" role="tablist">${tab('locations', t('externalData.externalLocations'))}${tab('credentials', t('externalData.credentials'))}${tab('connections', t('externalData.connections'))}${tab('metadata', t('externalData.externalMetadata'))}</div>`;
}
const owner = id => esc(id || '—');
const nameLink = (kind, name) => `<button type="button" class="text-link" data-a="xdDetail" data-kind="${kind}" data-name="${esc(name)}">${esc(name)}</button>`;
// Page of one external location or credential (name in the list): Overview and the ⋮ menu with Delete, as in the reference product.
function detailPage(u) {
  const d = u.detail, location = d.kind === 'locations', metadata = d.kind === 'metadata', item = d.item, yes = value => esc(t(value ? 'externalData.yes' : 'externalData.no'));
  const crumbs = `<nav class="cc-crumb" aria-label="${phrase`Breadcrumb`}"><button type="button" class="text-link" data-a="ccBack">${phrase`Catalog Explorer`}</button> › <button type="button" class="text-link" data-a="xdDetailClose">${esc(t('externalData.title'))}</button> ›</nav>`;
  const createLineage = metadata ? `<button type="button" class="btn" data-a="xdLineageOpen" ${item ? '' : 'disabled'}>${esc(t('externalLineage.create'))}</button>` : '';
  const header = `<div class="catalog-page-header"><h1>${esc(d.name)}</h1><div class="catalog-object-actions">${createLineage}<button class="icon-btn" data-a="catalogMenu" data-menu="catalogExternalActions" aria-haspopup="menu" aria-label="${esc(t('externalData.actions'))}" ${item?.etag ? '' : 'disabled'}>${ic('more')}</button></div></div>`;
  const row = (key, value) => `<dt>${esc(t('externalData.' + key))}</dt><dd>${value}</dd>`;
  const fields = !item ? '' : metadata
    ? [row('systemType', `<span data-brand-skip>${esc(SYSTEM_TYPES[item.systemType] || item.systemType)}</span>`), row('entityType', esc(item.entityType)), row('url', item.url ? `<a href="${esc(item.url)}" target="_blank" rel="noopener noreferrer">${esc(item.url)}</a>` : '—'), row('columns', esc(item.columns.join(', ') || '—')), row('owner', owner(item.ownerSubjectId)), row('createdAt', when(item.createdAt)), row('createdBy', owner(item.createdBy)), row('updatedAt', when(item.updatedAt)), row('description', esc(item.description || '—'))].join('')
    : location
    ? [row('url', esc(item.url)), row('credential', esc(item.credential)), row('readOnly', yes(item.readOnly)), row('owner', owner(item.ownerSubjectId)), row('createdAt', when(item.createdAt)), row('createdBy', owner(item.createdBy)), row('updatedAt', when(item.updatedAt)), row('comment', esc(item.comment || '—'))].join('')
    : [row('type', esc(CREDENTIAL_TYPES[item.type] || item.type)), row('purpose', esc(t('externalData.' + item.purpose))), item.type === 'aws_iam_role' ? row('roleArn', esc(item.roleArn || '—')) : [row('accessKeyId', esc(item.accessKeyId || '—')), row('endpoint', esc(item.endpoint || '—')), row('region', esc(item.region || '—')), row('pathStyle', yes(item.pathStyle))].join(''), row('readOnly', yes(item.readOnly)), row('usedBy', esc(String(item.usedBy ?? 0))), row('owner', owner(item.ownerSubjectId)), row('createdAt', when(item.createdAt)), row('createdBy', owner(item.createdBy)), row('updatedAt', when(item.updatedAt)), row('comment', esc(item.comment || '—'))].join('');
  const body = d.status === 'error' ? `<div class="cc-empty" role="alert"><p>${esc(d.error)}</p><button type="button" class="btn" data-a="xdDetailClose">${esc(t('externalData.title'))}</button></div>`
    : !item ? `<p class="cc-empty" role="status">${esc(t('externalData.loading'))}</p>`
    : metadata
    ? `<div class="cc-tabs" role="tablist"><button type="button" role="tab" aria-selected="${d.tab !== 'lineage'}" class="cc-tab" data-a="xdDetailTab" data-value="overview">${esc(t('externalData.overview'))}</button><button type="button" role="tab" aria-selected="${d.tab === 'lineage'}" class="cc-tab" data-a="xdDetailTab" data-value="lineage">${esc(t('externalLineage.tab'))}</button></div>${d.tab === 'lineage' ? lineageTab(d) : `<section class="catalog-object-about cc-detail"><dl>${fields}</dl></section>`}`
    : `<div class="cc-tabs" role="tablist"><button type="button" role="tab" aria-selected="true" class="cc-tab">${esc(t('externalData.overview'))}</button></div><section class="catalog-object-about cc-detail"><dl>${fields}</dl></section>`;
  return `<section class="cc">${crumbs}${header}${body}${removeDialog(u)}${lineageDialog(u)}${lineageRemoveDialog(u)}</section>`;
}
// Lineage tab of an external metadata object: the relationships the server returned (only those whose other side the person can read).
const targetLink = target => target.kind === 'table' ? `<a class="text-link" href="#/catalog?table=${encodeURIComponent(target.name)}">${esc(target.name)}</a>` : `<a class="text-link" href="#/catalog?externalMetadata=${encodeURIComponent(target.name)}">${esc(target.name)}</a>`;
function lineageTab(d) {
  const l = d.lineage || {status: 'idle', items: []};
  if (l.status === 'idle') queueMicrotask(() => CCA.xdLineageReload());
  if (l.status === 'loading' || l.status === 'idle') return `<p class="cc-empty" role="status">${esc(t('externalLineage.loading'))}</p>`;
  if (l.status === 'error') return `<div class="cc-empty" role="alert"><p>${esc(l.error)}</p><button type="button" class="btn" data-a="xdLineageReload">${esc(t('externalLineage.tryAgain'))}</button></div>`;
  if (!l.items.length) return `<p class="cc-empty">${esc(t('externalLineage.empty'))}</p>`;
  const head = ['name', 'type', 'direction', 'columns', 'createdBy', 'createdAt'].map(key => `<th scope="col">${esc(t(key === 'direction' ? 'externalLineage.direction' : 'externalLineage.' + key))}</th>`).join('') + '<th scope="col"></th>';
  const rows = l.items.map(x => `<tr><td>${targetLink(x.target)}</td><td>${esc(t('externalLineage.kind.' + x.target.kind))}</td><td>${esc(t('externalLineage.' + x.direction))}</td><td>${esc(x.columnMappings.map(m => `${m.source} → ${m.target}`).join(', ') || '—')}</td><td>${owner(x.createdBy)}</td><td>${when(x.createdAt)}</td><td><button type="button" class="icon-btn" data-a="xdLineageDeleteOpen" data-id="${esc(x.id)}" aria-label="${esc(t('externalLineage.deleteLabel', {name: x.target.name}))}">${ic('Delete')}</button></td></tr>`).join('');
  return `<table class="catalog-landing-table cc-table"><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table>`;
}
// Create lineage relationship: direction, object type (Table or External metadata), the object and, under Advanced, column mappings and properties.
function lineageDialog(u) {
  const c = u.lineageCreate, d = u.detail; if (!c || !d) return '';
  const off = c.busy ? 'disabled' : '', v = c.draft, label = key => esc(t('externalLineage.' + key));
  const radio = value => `<label class="catalog-choice"><input type="radio" name="direction" value="${value}" data-in="xdLineageField" data-name="direction" ${v.direction === value ? 'checked' : ''} ${off}> ${label(value)}</label><p class="catalog-form-help">${esc(t(`externalLineage.${value}Help`, {name: d.name}))}</p>`;
  const kinds = ['table', 'external_metadata'].map(key => `<option value="${key}" ${v.kind === key ? 'selected' : ''}>${label('kind.' + key)}</option>`).join('');
  const others = u.metadata.items.filter(m => m.name !== d.name);
  const target = v.kind === 'table'
    ? `<label class="form-field">${label('table')}<input name="table" value="${esc(v.table ?? '')}" data-in="xdLineageField" data-name="table" data-focus="xl-table" placeholder="${label('tablePlaceholder')}" maxlength="191" autocomplete="off" spellcheck="false" required ${off}></label>`
    : `<label class="form-field">${label('metadata')}<select name="metadata" data-in="xdLineageField" data-name="metadata" required ${off}><option value="">${label('chooseMetadata')}</option>${others.map(m => `<option value="${esc(m.name)}" ${v.metadata === m.name ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}</select></label>${u.metadata.status === 'ready' && !others.length ? `<p class="catalog-form-help">${label('noOtherMetadata')}</p>` : ''}`;
  const advanced = `<details class="cc-advanced" ${v.columnMappings || v.properties ? 'open' : ''}><summary>${label('advanced')}</summary><label class="form-field">${label('columnMappings')}<textarea name="columnMappings" rows="3" data-in="xdLineageField" data-name="columnMappings" spellcheck="false" ${off}>${esc(v.columnMappings ?? '')}</textarea></label><p class="catalog-form-help">${label('columnMappingsHelp')}</p><label class="form-field">${label('properties')}<textarea name="properties" rows="3" data-in="xdLineageField" data-name="properties" spellcheck="false" ${off}>${esc(v.properties ?? '')}</textarea></label><p class="catalog-form-help">${label('propertiesHelp')}</p></details>`;
  return `<div class="modal-wrap" data-modal-root><section class="modal catalog-create-dialog" role="dialog" aria-modal="true" aria-labelledby="xl-title"><header><h2 id="xl-title">${label('title')}</h2><button type="button" class="icon-btn" data-a="xdLineageClose" aria-label="${label('close')}" ${off}>×</button></header><form data-submit="xdLineageCreate"><fieldset class="form-field"><legend>${label('direction')}</legend>${radio('upstream')}${radio('downstream')}</fieldset><label class="form-field">${label('objectType')}<select name="kind" data-in="xdLineageField" data-name="kind" ${off}>${kinds}</select></label>${target}${advanced}${c.error ? `<div class="form-error" role="alert">${esc(c.error)}</div>` : ''}<footer><button class="btn" type="button" data-a="xdLineageClose" ${off}>${label('cancel')}</button><button class="btn primary" type="submit" ${off}>${label('submit')}</button></footer></form></section></div>`;
}
function lineageRemoveDialog(u) {
  const r = u.lineageRemove; if (!r || !u.detail) return '';
  const off = r.busy ? 'disabled' : '';
  return `<div class="modal-wrap" data-modal-root><section class="modal catalog-create-dialog" role="dialog" aria-modal="true" aria-labelledby="xl-remove-title"><header><h2 id="xl-remove-title">${esc(t('externalLineage.deleteTitle'))}</h2><button type="button" class="icon-btn" data-a="xdLineageDeleteClose" aria-label="${esc(t('externalLineage.close'))}" ${off}>×</button></header><form data-submit="xdLineageDelete"><p>${esc(t('externalLineage.deleteConfirm', {name: r.name}))}</p>${r.error ? `<div class="form-error" role="alert">${esc(r.error)}</div>` : ''}<footer><button class="btn" type="button" data-a="xdLineageDeleteClose" ${off}>${esc(t('externalLineage.cancel'))}</button><button class="btn primary" type="submit" data-focus="xl-remove" ${off}>${esc(t('externalLineage.delete'))}</button></footer></form></section></div>`;
}
/** Opens the page of one external metadata object (link from the lineage graph: #/catalog?externalMetadata=name&tab=Lineage). */
export function openExternalMetadata(name, tab = 'overview') {
  return loadExternalDataRoute({kind: 'metadata', name, tab});
}
// Delete from the ⋮ menu: same confirmation as the other Catalog objects; deletes with If-Match of the revision shown.
function removeDialog(u) {
  const r = u.remove, d = u.detail; if (!r || !d) return '';
  const off = r.busy ? 'disabled' : '', title = t(d.kind === 'locations' ? 'externalData.deleteLocationTitle' : d.kind === 'metadata' ? 'externalData.deleteMetadataTitle' : 'externalData.deleteCredentialTitle');
  return `<div class="modal-wrap" data-modal-root><section class="modal catalog-create-dialog" role="dialog" aria-modal="true" aria-labelledby="xd-remove-title"><header><h2 id="xd-remove-title">${esc(title)}</h2><button type="button" class="icon-btn" data-a="xdDeleteClose" aria-label="${esc(t('externalData.close'))}" ${off}>×</button></header><form data-submit="xdDelete"><p>${esc(t('externalData.deleteConfirm', {name: d.name}))}</p>${r.error ? `<div class="form-error" role="alert">${esc(r.error)}</div>` : ''}<footer><button class="btn" type="button" data-a="xdDeleteClose" ${off}>${esc(t('externalData.cancel'))}</button><button class="btn primary" type="submit" data-focus="xd-remove" ${off}>${esc(t('externalData.delete'))}</button></footer></form></section></div>`;
}
// External Locations and Credentials tabs: filter, count, Create button and the list the server returned.
function externalDataPage(u) {
  const kind = u.tab, list = u[kind], locations = kind === 'locations', metadata = kind === 'metadata', q = u.query.trim().toLowerCase();
  if (list.status === 'idle') queueMicrotask(() => loadExternal(kind));
  const rows = list.items.filter(item => !q || [item.name, item.url, item.credential, item.comment, item.entityType, item.description, SYSTEM_TYPES[item.systemType]].filter(Boolean).join(' ').toLowerCase().includes(q));
  const which = (l, c, m) => metadata ? m : locations ? l : c;
  const head = cells => `<thead><tr>${cells.map(key => `<th scope="col">${esc(t('externalData.' + key))}</th>`).join('')}</tr></thead>`;
  const table = metadata
    ? `<table class="catalog-landing-table cc-table">${head(['name', 'systemType', 'entityType', 'createdAt', 'owner', 'description'])}<tbody>${rows.map(m => `<tr><td>${nameLink('metadata', m.name)}</td><td data-brand-skip>${esc(SYSTEM_TYPES[m.systemType] || m.systemType)}</td><td>${esc(m.entityType)}</td><td>${when(m.createdAt)}</td><td>${owner(m.ownerSubjectId)}</td><td>${esc(m.description || '—')}</td></tr>`).join('')}</tbody></table>`
    : locations
    ? `<table class="catalog-landing-table cc-table">${head(['name', 'url', 'credential', 'createdAt', 'owner', 'comment'])}<tbody>${rows.map(l => `<tr><td>${nameLink('locations', l.name)}</td><td>${esc(l.url)}</td><td>${esc(l.credential)}</td><td>${when(l.createdAt)}</td><td>${owner(l.ownerSubjectId)}</td><td>${esc(l.comment || '—')}</td></tr>`).join('')}</tbody></table>`
    : `<table class="catalog-landing-table cc-table">${head(['name', 'type', 'purpose', 'createdAt', 'owner', 'usedBy', 'comment'])}<tbody>${rows.map(c => `<tr><td>${nameLink('credentials', c.name)}</td><td>${esc(CREDENTIAL_TYPES[c.type] || c.type)}</td><td>${esc(t('externalData.' + c.purpose))}</td><td>${when(c.createdAt)}</td><td>${owner(c.ownerSubjectId)}</td><td>${esc(String(c.usedBy ?? 0))}</td><td>${esc(c.comment || '—')}</td></tr>`).join('')}</tbody></table>`;
  const body = list.status === 'loading' || list.status === 'idle' ? `<p class="cc-empty" role="status">${esc(t(which('externalData.loadingLocations', 'externalData.loadingCredentials', 'externalData.loadingMetadata')))}</p>`
    : list.status === 'error' ? `<div class="cc-empty" role="alert"><p>${esc(list.error)}</p><button type="button" class="btn" data-a="xdReload">${esc(t('externalData.tryAgain'))}</button></div>`
    : rows.length ? table : `<p class="cc-empty">${esc(t(which('externalData.noLocations', 'externalData.noCredentials', 'externalData.noMetadata')))}</p>`;
  const filter = t(which('externalData.filterLocations', 'externalData.filterCredentials', 'externalData.filterMetadata'));
  return `${frame(u)}<div class="cc-bar"><label class="cc-filter"><input type="search" aria-label="${esc(filter)}" placeholder="${esc(filter)}" value="${esc(u.query)}" data-in="ccFilter" data-focus="cc-filter"></label><span class="cc-count">${esc(t(which('externalData.locationCount', 'externalData.credentialCount', 'externalData.metadataCount'), {count: list.items.length}))}</span><span class="cc-spacer"></span><button type="button" class="btn primary" data-a="xdCreateOpen" data-value="${which('location', 'credential', 'metadata')}">${esc(t(which('externalData.createLocation', 'externalData.createCredential', 'externalData.createMetadata')))}</button></div>${body}${createDialog(u)}</section>`;
}
// Create a new external location / credential. The secret access key stays only in this dialog until it is sent.
function createDialog(u) {
  const d = u.create; if (!d) return '';
  const off = d.busy ? 'disabled' : '', v = d.draft, label = key => esc(t('externalData.' + key));
  const input = (name, key, extra = '') => `<label class="form-field">${label(key)}<input name="${name}" value="${esc(v[name] ?? '')}" data-in="xdField" data-name="${name}" data-focus="xd-${name}" spellcheck="false" ${extra} ${off}></label>`;
  const comment = `<label class="form-field">${label('comment')}<textarea name="comment" data-in="xdField" data-name="comment" maxlength="1024" ${off}>${esc(v.comment ?? '')}</textarea></label>`;
  const readOnly = `<label class="catalog-choice"><input type="checkbox" data-in="xdField" data-name="readOnly" ${v.readOnly ? 'checked' : ''} ${off}> ${label('limitReadOnly')}</label>`;
  let fields;
  if (d.kind === 'metadata') {
    const systems = Object.entries(SYSTEM_TYPES).map(([key, name]) => `<option value="${key}" ${v.systemType === key ? 'selected' : ''}>${esc(name)}</option>`).join('');
    fields = `${input('name', 'metadataName', 'required maxlength="63" autocomplete="off"')}<label class="form-field">${label('systemType')}<select name="systemType" data-in="xdField" data-name="systemType" data-brand-skip required ${off}><option value="">${label('chooseSystemType')}</option>${systems}</select></label>${input('entityType', 'entityType', 'required maxlength="255" autocomplete="off"')}${input('url', 'metadataUrl', 'maxlength="2048" autocomplete="off" placeholder="https://"')}<label class="form-field">${label('description')}<textarea name="description" data-in="xdField" data-name="description" maxlength="1024" ${off}>${esc(v.description ?? '')}</textarea></label><label class="form-field">${label('columns')}<textarea name="columns" data-in="xdField" data-name="columns" rows="3" ${off}>${esc(v.columns ?? '')}</textarea></label><p class="catalog-form-help">${label('columnsHelp')}</p>`;
  } else if (d.kind === 'location') {
    const usable = u.credentials.items.filter(c => c.purpose === 'storage');
    const select = `<label class="form-field">${label('storageCredential')}<select name="credential" data-in="xdField" data-name="credential" required ${off}><option value="">${label('chooseCredential')}</option>${usable.map(c => `<option value="${esc(c.name)}" ${v.credential === c.name ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>${u.credentials.status === 'ready' && !usable.length ? `<p class="catalog-form-help">${label('noStorageCredential')}</p>` : ''}`;
    fields = `${input('name', 'locationName', 'required maxlength="63" autocomplete="off"')}${input('url', 'url', 'required maxlength="1072" autocomplete="off" placeholder="s3://bucket/path"')}${select}${comment}${readOnly}`;
  } else {
    const types = Object.entries(CREDENTIAL_TYPES).map(([key, name]) => `<option value="${key}" ${v.type === key ? 'selected' : ''}>${esc(name)}</option>`).join('');
    const purposes = ['storage', 'service'].map(key => `<option value="${key}" ${v.purpose === key ? 'selected' : ''}>${label(key)}</option>`).join('');
    const secretFields = v.type === 'aws_iam_role' ? input('roleArn', 'roleArn', 'required maxlength="600" autocomplete="off"')
      : `${input('accessKeyId', 'accessKeyId', 'required maxlength="128" autocomplete="off"')}<label class="form-field">${label('secretAccessKey')}<input name="secretAccessKey" type="password" value="${esc(v.secretAccessKey ?? '')}" data-in="xdField" data-name="secretAccessKey" data-focus="xd-secretAccessKey" autocomplete="new-password" spellcheck="false" maxlength="4096" required ${off}></label><p class="catalog-form-help">${label('secretHelp')}</p>${input('endpoint', 'endpoint', 'maxlength="300" autocomplete="off" inputmode="url" placeholder="https://s3.us-east-1.amazonaws.com"')}${input('region', 'region', 'maxlength="32" autocomplete="off" placeholder="us-east-1"')}<label class="catalog-choice"><input type="checkbox" data-in="xdField" data-name="pathStyle" ${v.pathStyle ? 'checked' : ''} ${off}> ${label('pathStyle')}</label><p class="catalog-form-help">${label('endpointHelp')}</p>`;
    fields = `<label class="form-field">${label('credentialType')}<select name="type" data-in="xdField" data-name="type" ${off}>${types}</select></label><label class="form-field">${label('purpose')}<select name="purpose" data-in="xdField" data-name="purpose" ${off}>${purposes}</select></label>${input('name', 'credentialName', 'required maxlength="63" autocomplete="off"')}${secretFields}${comment}${readOnly}`;
  }
  const title = d.kind === 'location' ? 'newLocationTitle' : d.kind === 'metadata' ? 'newMetadataTitle' : 'newCredentialTitle';
  return `<div class="modal-wrap" data-modal-root><section class="modal catalog-create-dialog" role="dialog" aria-modal="true" aria-labelledby="xd-title"><header><h2 id="xd-title">${label(title)}</h2><button type="button" class="icon-btn" data-a="xdCreateClose" aria-label="${label('close')}" ${off}>×</button></header><form data-submit="xdCreate">${fields}${d.error ? `<div class="form-error" role="alert">${esc(d.error)}</div>` : ''}<footer><button class="btn" type="button" data-a="xdCreateClose" ${off}>${label('cancel')}</button><button class="btn primary" type="submit" ${off}>${label('create')}</button></footer></form></section></div>`;
}
function dialog(u) {
  const d = u.dialog; if (!d) return '';
  const c = d.connection, field = (label, value) => `<label class="form-field">${label}<input value="${esc(value)}" disabled aria-disabled="true"></label>`;
  return `<div class="modal-wrap" data-modal-root><section class="modal catalog-create-dialog" role="dialog" aria-modal="true" aria-labelledby="cc-title"><header><h2 id="cc-title">${phrase`Edit connection`}</h2><button type="button" class="icon-btn" data-a="ccClose" aria-label="${phrase`Close`}" ${d.busy ? 'disabled' : ''}>×</button></header><form data-submit="ccSave">${field(phrase('Connection name'), c.name)}${field(phrase('Connection type'), DRIVERS[c.driver]?.label || c.driver)}${field(phrase('Host'), c.host)}${field(phrase('Port'), String(c.port))}${field(phrase('Database'), c.database)}${field(phrase('User'), c.username)}<label class="form-field">${phrase`Password`}*<input name="password" type="password" data-in="ccPassword" data-focus="cc-password" autocomplete="new-password" spellcheck="false" maxlength="4096" placeholder="${phrase`Enter a new password`}" required></label><p class="catalog-form-help">${phrase`Host, port, database and user cannot be changed yet. The new password replaces the old one, is sent once and is never shown again.`}</p>${d.error ? `<div class="form-error" role="alert">${esc(d.error)}</div>` : ''}<footer><button class="btn" type="button" data-a="ccClose" ${d.busy ? 'disabled' : ''}>${phrase`Cancel`}</button><button class="btn primary" type="submit" ${d.busy ? 'disabled' : ''}>${phrase`Save`}</button></footer></form>${foreignSection(d)}</section></div>`;
}
// Foreign catalog (DAT-248, CON-05, Warehouse Federation): The tested connection becomes an Explorer catalog with the tables discovered; query in SQL editor, read only.
function foreignSection(d) {
  const c = d.connection; if (!c || !FEDERATION_DRIVERS.includes(c.driver)) return '';
  const f = d.foreign || {name: '', busy: false, error: null};
  return `<form class="cc-foreign" data-submit="ccForeign"><h3>${esc(t('externalData.foreignCatalog.title'))}</h3><p class="catalog-form-help">${esc(t('externalData.foreignCatalog.help'))}</p><label class="form-field">${esc(t('externalData.foreignCatalog.name'))}<input name="foreignName" data-in="ccForeignName" data-focus="cc-foreign" value="${esc(f.name)}" pattern="[a-z0-9][a-z0-9_]{0,62}" maxlength="63" spellcheck="false" autocomplete="off" required></label>${f.error ? `<div class="form-error" role="alert">${esc(f.error)}</div>` : ''}<footer><button class="btn" type="submit" ${f.busy || d.busy ? 'disabled' : ''}>${esc(t('externalData.foreignCatalog.create'))}</button></footer></form>`;
}
document.addEventListener('keydown', e => { if (e.key !== 'Escape' || S.ui.route !== 'catalog' || S.ui.overlay) return; const u = S.ui.catalogConnections; if (u?.create) { e.preventDefault(); CCA.xdCreateClose(); } else if (u?.dialog) { e.preventDefault(); CCA.ccClose(); } });
export const CCA = {
  ccReload: () => loadConnections(),
  xdOpen(el) { closeOverlay(); const tab = el.dataset.value; if (TABS.includes(tab)) return navigateExternalData(tab); },
  xdTab(el) { const tab = el.dataset.value; if (TABS.includes(tab) && connectionsState().tab !== tab) return navigateExternalData(tab); },
  xdReload() { const u = connectionsState(); if (u.tab !== 'connections') loadExternal(u.tab); },
  // Create › Create an external location / Create a credential, and the Create button of each tab.
  async xdCreateOpen(el) {
    closeOverlay();
    // Create a service: the credential dialog with the Service purpose (UC service credential).
    const kind = ['location', 'metadata'].includes(el.dataset.value) ? el.dataset.value : 'credential', purpose = el.dataset.value === 'service' ? 'service' : 'storage', tab = kind === 'location' ? 'locations' : kind === 'metadata' ? 'metadata' : 'credentials', u = connectionsState();
    // Keep only the list destination in the address; form values and credentials never enter browser history.
    const href = externalDataHref(tab);
    if (location.hash !== href) history.pushState(null, '', href);
    S.ui.params = {externalData: tab};
    S.ui.catalog.destination = 'Connections';
    u.detail = null; u.remove = null; u.dialog = null;
    if (u.tab !== tab) { u.tab = tab; u.query = ''; }
    u.create = {kind, busy: false, error: null, key: crypto.randomUUID(), draft: kind === 'location' ? {readOnly: false} : kind === 'metadata' ? {} : {type: 'aws_iam_role', purpose, readOnly: false}};
    const create = u.create;
    render(); focus('[data-focus="xd-name"]');
    await Promise.all([loadExternal(tab), kind === 'location' && tab !== 'credentials' ? loadExternal('credentials') : null]);
    if (S.ui.route === 'catalog' && u.create === create) focus('[data-focus="xd-name"]');
  },
  xdCreateClose() { const u = connectionsState(); if (u.create && !u.create.busy) { u.create = null; render(); } },
  async xdDetail(el, {navigate = true} = {}) {
    const kind = el.dataset.kind, name = el.dataset.name, u = connectionsState(); if (!external[kind]) return;
    if (navigate) return navigateExternalData(kind, name, el.dataset.tab);
    const detail = u.detail = {kind, name, status: 'loading', error: null, item: null, tab: el.dataset.tab === 'lineage' ? 'lineage' : 'overview', lineage: {status: 'idle', items: [], error: null}}; u.remove = null; u.lineageCreate = null; u.lineageRemove = null; render();
    const params = S.ui.params;
    const current = () => {
      const route = externalDataRoute(S.ui.params);
      return S.ui.route === 'catalog' && S.ui.params === params && u.detail === detail && route?.kind === kind && route.name === name && (route.tab || 'overview') === detail.tab;
    };
    try { const item = await external[kind].get(name); if (!current()) return; detail.item = item; detail.status = 'ready'; }
    catch (error) { if (!current()) return; detail.status = 'error'; detail.error = externalDataError(error); }
    if (current()) render();
  },
  xdDetailClose() { const kind = connectionsState().detail?.kind; if (kind) return navigateExternalData(kind); },
  xdDetailTab(el) { const d = connectionsState().detail; if (!d || !['overview', 'lineage'].includes(el.dataset.value)) return; return navigateExternalData(d.kind, d.name, el.dataset.value); },
  async xdLineageReload() {
    const d = connectionsState().detail; if (!d || d.kind !== 'metadata') return;
    const lineage = d.lineage = {status: 'loading', items: [], error: null}; render();
    try { lineage.items = await lineageApi.list(d.name); lineage.status = 'ready'; }
    catch (error) { lineage.status = 'error'; lineage.error = lineageError(error); }
    if (connectionsState().detail?.lineage === lineage) render();
  },
  async xdLineageOpen() {
    const u = connectionsState(); if (!u.detail?.item || u.detail.kind !== 'metadata') return;
    u.lineageCreate = {busy: false, error: null, key: crypto.randomUUID(), draft: {direction: 'upstream', kind: 'table'}};
    render(); focus('[data-focus="xl-table"]');
    if (u.metadata.status !== 'ready') await loadExternal('metadata');
  },
  xdLineageClose() { const u = connectionsState(); if (u.lineageCreate && !u.lineageCreate.busy) { u.lineageCreate = null; render(); } },
  xdLineageDeleteOpen(el) {
    const u = connectionsState(), item = u.detail?.lineage?.items.find(x => x.id === el.dataset.id); if (!item) return;
    u.lineageRemove = {id: item.id, name: item.target.name, busy: false, error: null, key: crypto.randomUUID()}; render(); focus('[data-focus="xl-remove"]');
  },
  xdLineageDeleteClose() { const u = connectionsState(); if (u.lineageRemove && !u.lineageRemove.busy) { u.lineageRemove = null; render(); } },
  xdDeleteOpen() { closeOverlay(); const u = connectionsState(); if (!u.detail?.item) return; u.remove = {busy: false, error: null, key: crypto.randomUUID()}; render(); focus('[data-focus="xd-remove"]'); },
  xdDeleteClose() { const u = connectionsState(); if (u.remove && !u.remove.busy) { u.remove = null; render(); } },
  ccBack() { S.ui.catalog.destination = null; if (location.hash !== '#/catalog') location.hash = '#/catalog'; else render(); },
  async ccEdit(el) {
    const u = connectionsState(); u.dialog = {busy: true, error: null, password: '', connection: u.items.find(c => c.id === el.dataset.id)}; render();
    try { u.dialog.connection = await api.get(el.dataset.id); u.dialog.busy = false; }
    catch (error) { u.dialog.busy = false; u.dialog.error = connectorError(error); }
    render(); focus('[data-focus="cc-password"]');
  },
  ccClose() { const u = connectionsState(); if (u.dialog && !u.dialog.busy) { u.dialog = null; render(); } },
};
export const CCI = {
  xdLineageField(el) {
    const c = connectionsState().lineageCreate; if (!c) return;
    c.draft[el.dataset.name] = el.value;
    // Switching the object type redraws the object field (table name or external metadata list).
    if (el.dataset.name === 'kind' || el.dataset.name === 'direction') render();
  },
  ccFilter(el) { connectionsState().query = el.value; render(); focus('[data-focus="cc-filter"]'); },
  ccPassword(el) { const d = connectionsState().dialog; if (d) d.password = el.value; },
  ccForeignName(el) { const d = connectionsState().dialog; if (d) (d.foreign ||= {name: '', busy: false, error: null}).name = el.value; },
  xdField(el) {
    const d = connectionsState().create; if (!d) return;
    const name = el.dataset.name;
    d.draft[name] = el.type === 'checkbox' ? el.checked : el.value;
    // Switching the credential type redraws the fields (IAM role ARN, or access key ID and secret access key).
    if (name === 'type') { for (const key of ['roleArn', 'accessKeyId', 'secretAccessKey', 'endpoint', 'region', 'pathStyle']) delete d.draft[key]; render(); }
  },
};
export const CCS = {
  async xdLineageCreate() {
    const u = connectionsState(), c = u.lineageCreate, d = u.detail; if (!c || c.busy || !d) return;
    let body;
    try { body = lineageBody(c.draft); } catch (error) { c.error = error.message; render(); return; }
    c.busy = true; c.error = null; render();
    try {
      await lineageApi.create(d.name, body, c.key);
      if (S.ui.route !== 'catalog' || u.lineageCreate !== c || u.detail !== d) return;
      u.lineageCreate = null; d.tab = 'lineage'; toast(t('externalLineage.created'));
      if (S.ui.route === 'catalog' && u.detail === d) navigateExternalData('metadata', d.name, 'lineage');
      await CCA.xdLineageReload();
    } catch (error) { c.busy = false; c.error = lineageError(error); if (error?.status) c.key = crypto.randomUUID(); render(); }
  },
  async xdLineageDelete() {
    const u = connectionsState(), r = u.lineageRemove, d = u.detail; if (!r || r.busy || !d) return;
    r.busy = true; r.error = null; render();
    try {
      await lineageApi.remove(d.name, r.id, r.key);
      if (S.ui.route !== 'catalog' || u.lineageRemove !== r || u.detail !== d) return;
      u.lineageRemove = null; toast(t('externalLineage.deleted'));
      await CCA.xdLineageReload();
    } catch (error) { r.busy = false; r.error = lineageError(error); if (error?.status) r.key = crypto.randomUUID(); render(); }
  },
  async xdDelete() {
    const u = connectionsState(), r = u.remove, d = u.detail; if (!r || r.busy || !d?.item) return;
    r.busy = true; r.error = null; render();
    try {
      await external[d.kind].remove(d.item, r.key);
      if (S.ui.route !== 'catalog' || u.remove !== r || u.detail !== d) return;
      u.remove = null; u.detail = null;
      toast(t(d.kind === 'locations' ? 'externalData.locationDeleted' : d.kind === 'metadata' ? 'externalData.metadataDeleted' : 'externalData.credentialDeleted', {name: d.name}));
      if (S.ui.route === 'catalog') navigateExternalData(d.kind);
    } catch (error) { r.busy = false; r.error = externalDataError(error); if (error?.status) r.key = crypto.randomUUID(); render(); }
  },
  async xdCreate() {
    const u = connectionsState(), d = u.create; if (!d || d.busy) return;
    let body;
    try { body = d.kind === 'location' ? locationBody(d.draft) : d.kind === 'metadata' ? metadataBody(d.draft) : credentialBody(d.draft); }
    catch (error) { d.error = error.message; render(); return; }
    d.busy = true; d.error = null; render();
    try {
      const created = await (d.kind === 'location' ? locationsApi : d.kind === 'metadata' ? metadataApi : credentialsApi).create(body, d.key);
      if (S.ui.route !== 'catalog' || u.create !== d) return;
      u.create = null;
      toast(t(d.kind === 'location' ? 'externalData.locationCreated' : d.kind === 'metadata' ? 'externalData.metadataCreated' : 'externalData.credentialCreated', {name: created.name}));
      loadExternal(d.kind === 'location' ? 'locations' : d.kind === 'metadata' ? 'metadata' : 'credentials');
    } catch (error) { d.busy = false; d.error = externalDataError(error); if (error?.status && error.status !== 503) d.key = crypto.randomUUID(); render(); }
  },
  async ccForeign() {
    const u = connectionsState(), d = u.dialog; if (!d || d.busy || !d.connection) return;
    const f = d.foreign ||= {name: '', busy: false, error: null}; if (f.busy) return;
    const name = String(f.name ?? '').trim();
    if (!/^[a-z0-9][a-z0-9_]{0,62}$/.test(name)) { f.error = t('externalData.foreignCatalog.invalidName'); render(); focus('[data-focus="cc-foreign"]'); return; }
    f.busy = true; f.error = null; render();
    try {
      const created = await foreignCatalogsApi.create({name, connection: d.connection.id});
      if (u.dialog !== d) return;
      d.foreign = null; u.dialog = null; toast(t('externalData.foreignCatalog.created', {name: created.name, tables: created.tables}));
    } catch (error) { f.busy = false; f.error = foreignCatalogError(error); }
    render();
  },
  async ccSave() {
    const u = connectionsState(), d = u.dialog; if (!d || d.busy || !d.connection?.etag) return;
    d.busy = true; d.error = null; render();
    try {
      const updated = await api.changePassword(d.connection, d.password);
      u.items = u.items.map(c => c.id === updated.id ? updated : c); u.dialog = null; toast(phrase('Password changed. Test the connection again in Data Ingestion.'));
    } catch (error) { d.busy = false; d.error = error.message && !error.status ? error.message : connectorError(error); }
    render();
  },
};
