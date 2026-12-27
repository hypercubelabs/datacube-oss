// Govern > Data Classification: header, catalog selector, scan cards, "Classified tags" table, the Manage catalogs panel and the Review panel.
// Pure renderers over S.ui.dc and the overlay; actions/data-classification.js owns state and requests.
import {esc} from '../core/utils.js';
import {personLabel} from '../services/people.js';
import {dcIcon, tagChip, hint, spin, barChart, relativeDay} from './data-classification-parts.js';
import {FRAMEWORKS, frameworkLabel, classKeyName} from '../services/data-classification-api.js';
import {DC_DOCS} from './data-classification-catalog.js';
import {spinner} from '../shell/skeletons.js';
import {phrase, intlLocale, t} from '../core/i18n.js';

const learn = `<a class="text-link" href="${DC_DOCS}" target="_blank" rel="noopener noreferrer">${phrase`Learn more`}</a>`;
const num = n => Number(n ?? 0).toLocaleString(intlLocale());
export const PAGE_SIZE = 10;

function breadcrumbs() { return `<nav class="catalog-breadcrumbs" aria-label="${phrase`Breadcrumb`}"><a href="#/catalog">${phrase`Catalog Explorer`}</a><span class="catalog-crumb-sep" aria-hidden="true">${dcIcon.chevronRight}</span></nav>`; }
function header(u) {
  return `<header class="dc-head">${breadcrumbs()}<div class="dc-title-row"><h1>Data Classification</h1><div class="dc-actions"><button class="text-link" data-a="dcFeedback">${phrase`Send feedback`}</button><button class="btn" data-a="dcClassifiersOpen">${phrase`Manage custom classifiers`} <span class="dc-beta">${phrase`Beta`}</span></button><button class="btn" data-a="dcManageOpen">${phrase`Manage catalogs`}</button><button class="btn dc-compute" data-a="dcComputeOpen" title="${esc(t('dataClassification.compute.hint'))}" aria-label="${esc(t('dataClassification.compute.title'))}" aria-haspopup="dialog">${dcIcon.catalog} ${esc(u.compute?.computePoolId ? u.compute.computePoolName || u.compute.computePoolId : t('dataClassification.compute.installation'))}</button></div></div></header>`;
}
function catalogMenu(u) {
  const q = u.catalogQuery.trim().toLowerCase(), list = u.catalogs.filter(c => c.enabled && c.catalog.toLowerCase().includes(q));
  const label = u.catalog || phrase('All catalogs');
  return `<div class="dc-select" data-dc-menu><button class="btn dc-select-btn" data-a="dcMenu" data-value="catalog" aria-haspopup="listbox" aria-expanded="${u.menu === 'catalog'}">${dcIcon.catalog}<span>${esc(label)}</span>${dcIcon.chevronDown}</button>${u.menu === 'catalog'
    ? `<div class="dc-menu" role="listbox" aria-label="Catalogs"><div class="dc-menu-search">${dcIcon.search}<input type="search" placeholder="${phrase`Search`}" aria-label="${phrase`Search catalogs`}" data-in="dcCatalogSearch" data-focus="dc-catalog-search" value="${esc(u.catalogQuery)}"></div><button role="option" class="dc-option" aria-selected="${!u.catalog}" data-a="dcCatalogPick" data-value="">${phrase`All catalogs`}</button>${list.map(c => `<button role="option" class="dc-option" aria-selected="${u.catalog === c.catalog}" data-a="dcCatalogPick" data-value="${esc(c.catalog)}">${esc(c.catalog)}</button>`).join('')}${list.length ? '' : `<p class="catalog-form-help">${phrase`No catalogs found.`}</p>`}</div>` : ''}</div>`;
}
function empty() {
  return `<section class="dc-empty"><div class="dc-empty-icon">${dcIcon.book}</div><h2>${phrase`Get started with Data Classification`}</h2><p>${phrase`Data Classification helps you discover and classify sensitive data in your Datacube Catalog tables. ${learn}`}</p><button class="btn primary" data-a="dcManageOpen">${phrase`Enable`}</button></section>`;
}
function progress(u) {
  const minutes = u.config?.estimatedMinutes ?? 15;
  return `<section class="dc-progress" role="status" aria-live="polite">${spinner('large')}<h2>${phrase`Data classification in progress`}</h2><p>${phrase`Smart-scanning your catalogs to detect sensitive columns.`}</p><p class="catalog-table-muted">${phrase`Estimated time: ~${num(minutes)} minutes.`}</p></section>`;
}
function cards(r) {
  const state = r.scanState, scanning = state === 'in_progress';
  return `<div class="dc-cards"><section class="dc-stat"><h3>${phrase`Tables scanned ${hint(phrase('Tables read by Data Classification in the enabled catalogs.'))}`}</h3><p class="dc-stat-number">${num(r.tablesScanned)}</p><div class="dc-progress-bar ${scanning ? 'dc-running' : ''}"><span></span></div><p class="catalog-table-muted">${scanning ? phrase('Scanning…') : state === 'complete' ? phrase('Scan complete') : phrase('Scan not started')}</p></section><section class="dc-stat dc-stat-wide"><h3>${phrase`Tables scanned in the last 30 days`}</h3>${barChart(r.tablesScannedByDay, {days: 30, label: phrase('Tables scanned per day in the last 30 days')})}</section></div>`;
}
function frameworkCell(row) {
  const list = row.frameworks || [];
  if (!list.length) return '<span class="catalog-table-muted">-</span>';
  return `<span class="dc-frameworks" tabindex="0">${dcIcon.shield} ${list.length}<span class="dc-pop" role="tooltip"><strong>${phrase`Compliance frameworks`}</strong>${list.map(f => `<span>${esc(frameworkLabel(f))}</span>`).join('')}</span></span>`;
}
const rowName = row => row.kind === 'custom' ? row.name : classKeyName(row.classKey);
function autoCell(row) {
  const s = row.autoTagging;
  return s === 'active' ? `<span class="dc-auto dc-auto-on">${dcIcon.check} ${phrase`Active`}</span>` : s === 'partially_active' ? `<span class="dc-auto dc-auto-on">${dcIcon.check} ${phrase`Partially Active`}</span>` : `<span class="dc-auto">${dcIcon.minus} ${phrase`Inactive`}</span>`;
}
export const visibleRows = u => {
  const q = u.q.trim().toLowerCase();
  return (u.results?.items || []).filter(r => (u.kind === 'all' || r.kind === u.kind) && (!u.frameworks.size || (r.frameworks || []).some(f => u.frameworks.has(f))) && (!q || `${rowName(r)} ${r.classKey} ${r.name}`.toLowerCase().includes(q)));
};
function table(u) {
  const all = u.results.items, rows = visibleRows(u), system = all.filter(r => r.kind !== 'custom').length, custom = all.length - system;
  const seg = (v, label, n) => `<button class="dc-seg" data-a="dcKind" data-value="${v}" aria-pressed="${u.kind === v}">${label} ${n}</button>`;
  const fw = u.menu === 'framework' ? `<div class="dc-menu dc-menu-check" role="group" aria-label="${phrase`Compliance framework`}">${FRAMEWORKS.map(([k, l]) => `<label class="dc-option"><input type="checkbox" data-in="dcFramework" data-id="${esc(k)}" ${u.frameworks.has(k) ? 'checked' : ''}> ${esc(l)}</label>`).join('')}</div>` : '';
  const th = (label, tip) => `<th scope="col">${label}${tip ? ' ' + hint(tip) : ''}</th>`;
  return `<section class="dc-results"><h2>${phrase`Classified tags`}</h2><p class="catalog-table-muted">${phrase`Review detected classification tags to enable auto-tagging or create a masking policy`}</p>${(u.results.suspended || []).map(s => `<div class="dc-warning" role="alert">${phrase`Custom classifier ${esc(s.name)} is suspended: ${esc(suspendedText(s.reason))}`}</div>`).join('')}
  <div class="dc-toolbar"><div class="dc-search">${dcIcon.search}<input type="search" placeholder="${phrase`Search`}" aria-label="${phrase`Search classified tags`}" data-in="dcSearch" data-focus="dc-search" value="${esc(u.q)}"></div><div class="dc-segs" role="group" aria-label="${phrase`Kind`}">${seg('all', phrase('All'), all.length)}<button class="dc-seg" data-a="dcKind" data-value="builtin" aria-pressed="${u.kind === 'builtin'}">${dcIcon.wrench} ${phrase`System ${system}`}</button><button class="dc-seg" data-a="dcKind" data-value="custom" aria-pressed="${u.kind === 'custom'}">${dcIcon.lock} ${phrase`Custom ${custom}`}</button></div><div class="dc-select" data-dc-menu><button class="btn dc-select-btn" data-a="dcMenu" data-value="framework" aria-haspopup="true" aria-expanded="${u.menu === 'framework'}">${phrase`Compliance framework`}${u.frameworks.size ? ` (${u.frameworks.size})` : ''}${dcIcon.chevronDown}</button>${fw}</div></div>
  <div class="dc-table-wrap" role="region" aria-label="${phrase`Classified tags`}" tabindex="0"><table class="dc-table"><thead><tr>${th(phrase('Classified tag'))}${th(phrase('Detected columns'), phrase('Columns where this classification was detected.'))}${th(phrase('Auto-tagging'), phrase('When active, the tag is applied to detected columns on every scan.'))}${th(phrase('Compliance framework'), phrase('Regulations that cover this kind of data.'))}${th(phrase('Unmasked user access (last 7d)'), phrase('Users who read columns of this class without a mask in the last 7 days.'))}<th scope="col"><span class="sr-only">${phrase`Review`}</span></th></tr></thead><tbody>${rows.length ? rows.map(r => `<tr><td>${tagChip({key: r.kind === 'custom' ? r.name : r.classKey, system: r.kind !== 'custom'}, {lock: r.kind === 'custom'})}</td><td><span class="dc-count">${num(r.detectedColumns)}</span></td><td>${autoCell(r)}</td><td>${frameworkCell(r)}</td><td>${r.unmaskedUsers ? num(r.unmaskedUsers) : `<span class="catalog-table-muted">${phrase`No recent access`}</span>`}</td><td class="dc-cell-action"><button class="text-link" data-a="dcReviewOpen" data-id="${esc(r.classKey)}">${phrase`Review`}</button></td></tr>`).join('') : `<tr><td colspan="6" class="dc-table-empty">${all.length ? phrase('No classified tags match the filters.') : phrase('No sensitive columns were detected yet.')}</td></tr>`}</tbody></table></div></section>`;
}
export const suspendedText = reason => ({tag_deleted: phrase('the tag was deleted.'), tag_value_required: phrase('the tag now requires a value.'), tag_value_deleted: phrase('the tag value was deleted.'), rule_generation_failed: phrase('the detection rule could not be generated.')})[reason] || phrase('it has no new detections.');

export function dataClassificationPage(u) {
  let body;
  if (u.status === 'loading' && !u.results) body = `<p class="catalog-form-help" role="status">${spin} ${phrase`Loading…`}</p>`;
  else if (u.status === 'error') body = `<div class="form-error" role="alert">${esc(u.error)} <button class="text-link" data-a="dcRetry">${phrase`Try again`}</button></div>`;
  else {
    const enabled = u.catalogs.some(c => c.enabled) || (u.results?.enabledCatalogs ?? 0) > 0;
    const r = u.results;
    const running = u.config?.scanInProgress || r?.scanState === 'in_progress';
    const filters = `<div class="dc-filters">${catalogMenu(u)}<button class="btn" data-a="dcScan" ${enabled && !u.scanning ? '' : 'disabled'} ${u.scanning ? 'aria-busy="true"' : ''}>${phrase`Trigger Full Scan`}</button>${u.errorScans?.length ? `<button class="btn" data-a="dcErrorsOpen">${phrase`Errors (${u.errorScans.length})`}</button>` : ''}</div>`;
    if (!enabled) body = `${filters}${empty()}`;
    else if (r && running && !r.items.length) body = `${filters}${progress(u)}`;
    else body = `${filters}${r ? cards(r) + table(u) : ''}`;
  }
  return `<div class="dc-page" data-keep="dc-page">${header(u)}<div class="dc-body">${body}</div></div>`;
}

// ---- Manage catalogs ----------------------------------------------------------------------------------------------
export function manageCatalogsPanel(o) {
  const q = o.query.trim().toLowerCase(), list = o.items.filter(c => !q || c.catalog.toLowerCase().includes(q) || c.schemas.some(s => s.toLowerCase().includes(q)));
  const changes = o.items.filter(c => c.draft !== c.enabled), on = changes.filter(c => c.draft).length, off = changes.length - on;
  const label = on || !off ? phrase`Enabling ${on} catalog${on === 1 ? '' : 's'}` : phrase`Disabling ${off} catalog${off === 1 ? '' : 's'}`;
  const rows = list.map(c => { const k = 'c:' + c.catalog, open = o.expanded.has(k);
    return `<li role="treeitem" aria-expanded="${open}"><div class="dc-row"><button class="icon-btn dc-caret" data-a="dcManageNode" data-value="${esc(k)}" aria-label="${open ? phrase('Collapse') : phrase('Expand')} ${esc(c.catalog)}">${open ? dcIcon.chevronDown : dcIcon.chevronRight}</button><label class="dc-check"><input type="checkbox" data-in="dcManageCheck" data-id="${esc(c.catalog)}" ${c.draft ? 'checked' : ''} ${o.saving ? 'disabled' : ''}>${dcIcon.catalog}<span>${esc(c.catalog)}</span></label></div>${open ? `<ul role="group">${c.schemas.map(s => `<li class="dc-tree-leaf"><span class="dc-row">${dcIcon.schema}<span>${esc(s)}</span></span></li>`).join('')}</ul>` : ''}</li>`; }).join('');
  return `<div class="dc-drawer-wrap" data-modal-root><aside class="dc-drawer" role="dialog" aria-modal="true" aria-labelledby="dc-manage-title"><header><h2 id="dc-manage-title">${phrase`Manage catalogs`}</h2><button class="icon-btn" data-a="dcClose" aria-label="${phrase`Close`}" ${o.saving ? 'disabled' : ''}>${dcIcon.close}</button></header><div class="dc-drawer-body"><p>${phrase`Select catalogs to enable Data Classification. This will include all current and future schemas in the catalogs. Only catalogs that you have permissions to configure are shown. ${learn}`}</p><div class="dc-search">${dcIcon.search}<input type="search" placeholder="${phrase`Type to search...`}" aria-label="${phrase`Search catalogs`}" data-in="dcManageSearch" data-focus="dc-manage-search" value="${esc(o.query)}"></div>${o.status === 'loading' ? `<p class="catalog-form-help" role="status">${spin} ${phrase`Loading…`}</p>` : o.status === 'error' ? `<p class="form-error" role="alert">${esc(o.error)}</p>` : `<p class="dc-tree-title">${phrase`Available catalogs to enable (${o.items.length})`}</p><ul class="dc-tree" role="tree">${rows}</ul>`}</div>${o.saveError ? `<div class="form-error" role="alert">${esc(o.saveError)}</div>` : ''}<footer><span class="catalog-table-muted">${label}</span><button class="btn" data-a="dcClose" ${o.saving ? 'disabled' : ''}>${phrase`Cancel`}</button><button class="btn primary" data-a="dcManageSave" ${changes.length && !o.saving ? '' : 'disabled'} ${o.saving ? 'aria-busy="true"' : ''}>${phrase`Save`}</button></footer></aside></div>`;
}

// ---- Review -------------------------------------------------------------------------------------------------------
const AUTO = [['default', phrase('Default (Inherit)'), phrase('Follows parent settings')], ['active', phrase('Activate'), phrase('Auto-tagging current and new')], ['inactive', phrase('Deactivate'), phrase('Stop auto-tagging (existing stay)')]];
function autoButton(o, d) {
  const state = d.autoTagging, active = state === 'active' || state === 'partially_active';
  if (d.kind === 'custom') return '';
  if (!active) return `<button class="btn primary" data-a="dcAutoSet" data-value="active" ${o.autoBusy ? 'disabled' : ''}>${phrase`Activate auto-tagging`}</button>${hint(phrase('Applies the tag to every detected column now and on each new scan.'))}`;
  const options = AUTO.filter(([v]) => v !== 'default' || o.catalog);
  return `<div class="dc-select" data-dc-menu><button class="btn dc-auto-active" data-a="dcMenu" data-value="auto" aria-haspopup="menu" aria-expanded="${o.menu === 'auto'}" ${o.autoBusy ? 'disabled' : ''}>${dcIcon.check} ${phrase`Auto-tagging active ${dcIcon.chevronDown}`}</button>${o.menu === 'auto' ? `<div class="dc-menu dc-menu-right" role="menu">${options.map(([v, l, t]) => `<button role="menuitem" class="dc-option" data-a="dcAutoSet" data-value="${v}"><strong>${l}</strong><small>${t}</small></button>`).join('')}</div>` : ''}</div>${hint(phrase('Applies the tag to every detected column now and on each new scan.'))}`;
}
function detectedTab(o, d) {
  const cols = d.columns, pages = Math.max(1, Math.ceil(cols.length / PAGE_SIZE)), page = Math.min(o.page, pages - 1), slice = cols.slice(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE);
  const sample = c => {
    if (c.samples === null || c.samples === undefined) return `<span class="catalog-table-muted">${phrase`Not available`}</span>`;
    const open = o.expanded.has(c.id);
    return `<button class="icon-btn dc-caret" data-a="dcSampleToggle" data-id="${esc(c.id)}" aria-expanded="${open}" aria-label="${phrase`${open ? phrase('Hide') : phrase('Show')} sample values of ${esc(c.column)}`}">${open ? dcIcon.chevronDown : dcIcon.chevronRight}</button>${open ? `<span class="dc-samples"><strong>${phrase`${c.samples.length} values`}</strong>${c.samples.map(v => `<span>${esc(v)}</span>`).join('')}</span>` : `<code>[${esc(c.samples.slice(0, 2).join(', '))}${c.samples.length > 2 ? ', ...' : ''}]</code>`}`;
  };
  const status = c => `<span class="dc-review"><button class="icon-btn dc-review-tag" data-a="dcReviewSet" data-id="${esc(c.id)}" data-value="tagged" aria-pressed="${c.reviewStatus === 'tagged'}" aria-label="${phrase`Tag detection of ${esc(c.column)}`}" title="${phrase`Tag detection`}" ${o.busyId === c.id ? 'disabled' : ''}>${dcIcon.check}</button><button class="icon-btn dc-review-exclude" data-a="dcReviewSet" data-id="${esc(c.id)}" data-value="excluded" aria-pressed="${c.reviewStatus === 'excluded'}" aria-label="${phrase`Exclude detection of ${esc(c.column)}`}" title="${phrase`Exclude detection`}" ${o.busyId === c.id ? 'disabled' : ''}>${dcIcon.minus}</button></span>`;
  return `<section class="dc-chart"><h3>${phrase`Detections over time`}</h3>${barChart(d.detectionsByDay, {days: 14, label: phrase('Detections over time')})}</section><div class="dc-table-wrap" role="region" aria-label="${phrase`Detected columns`}" tabindex="0"><table class="dc-table"><thead><tr><th scope="col">${phrase`Detected`}</th><th scope="col">${phrase`Columns (${cols.length})`}</th><th scope="col">${phrase`Sample values`}</th><th scope="col">${phrase`Review status ${hint(phrase('Tag ✓ or exclude ⊖. The system learns from each action to improve future detections.'))}`}</th></tr></thead><tbody>${slice.length ? slice.map(c => `<tr><td>${esc(relativeDay(c.firstDetectedAt))}</td><td><strong>${esc(c.column)}</strong><br><a class="text-link" href="#/catalog?table=${encodeURIComponent(`${c.catalog}.${c.schema}.${c.table}`)}">${esc(`${c.catalog}.${c.schema}.${c.table}`)}</a></td><td>${sample(c)}</td><td>${status(c)}</td></tr>`).join('') : `<tr><td colspan="4" class="dc-table-empty">${phrase`No detected columns.`}</td></tr>`}</tbody></table></div><div class="dc-pager"><button class="btn" data-a="dcPage" data-value="-1" ${page <= 0 ? 'disabled' : ''}>${dcIcon.back} ${phrase`Previous`}</button><span class="catalog-table-muted">${phrase`Page ${page + 1} of ${pages}`}</span><button class="btn" data-a="dcPage" data-value="1" ${page >= pages - 1 ? 'disabled' : ''}>${phrase`Next ${dcIcon.chevronRight}`}</button></div>`;
}
function accessTab(o, d) {
  const users = d.userAccess, policies = d.policies || [];
  const list = users === undefined || users === null ? `<p class="catalog-form-help">${phrase`Access information is available to catalog administrators.`}</p>`
    : users.length ? `<table class="dc-table"><thead><tr><th scope="col">${phrase`User`}</th><th scope="col">${phrase`Access`}</th><th scope="col">${phrase`Reads`}</th><th scope="col">${phrase`Last read`}</th></tr></thead><tbody>${users.map(x => `<tr><td>${esc(personLabel(x.subjectId))}</td><td>${x.unmasked ? phrase('Unmasked') : phrase('Masked')}</td><td>${num(x.reads)}</td><td>${esc(relativeDay(x.lastReadAt))}</td></tr>`).join('')}</tbody></table>`
      : `<div class="dc-empty dc-empty-small"><h3>${phrase`No recent access detected`}</h3><p>${phrase`No users accessed this classification in the last 7 days. Access activity will appear here automatically.`}</p></div>`;
  return `<div class="dc-access"><div class="dc-access-main">${list}</div><aside class="dc-access-side"><h3>${phrase`Assigned ABAC policy`}</h3>${policies.length ? `<ul>${policies.map(p => `<li>${esc(p.name)}</li>`).join('')}</ul>` : `<p class="catalog-table-muted">${phrase`No policy assigned`}</p>`}${o.catalog && d.kind !== 'custom' ? `<button class="btn" data-a="dcNewPolicy">${phrase`New policy`}</button>` : ''}</aside></div>`;
}
export function reviewPanel(o) {
  const d = o.detail, title = d?.kind === 'custom' || o.classKey.startsWith('custom:') ? (o.title || o.classKey) : o.classKey;
  const body = o.status === 'loading' ? `<p class="catalog-form-help" role="status">${spin} ${phrase`Loading…`}</p>` : o.status === 'error' ? `<p class="form-error" role="alert">${esc(o.error)}</p>`
    : `<div role="tablist" class="dc-tabs"><button role="tab" aria-selected="${o.tab === 'columns'}" data-a="dcTab" data-value="columns">${phrase`Detected Columns`}</button><button role="tab" aria-selected="${o.tab === 'access'}" data-a="dcTab" data-value="access">${phrase`User Access (last 7d)`}</button></div><div role="tabpanel" class="dc-tabpanel">${o.tab === 'columns' ? detectedTab(o, d) : accessTab(o, d)}</div>`;
  return `<div class="dc-drawer-wrap" data-modal-root><aside class="dc-drawer dc-drawer-wide" role="dialog" aria-modal="true" aria-labelledby="dc-review-title"><header><h2 id="dc-review-title">${esc(title)}</h2><span class="dc-chip dc-chip-plain">${dcIcon.catalog} ${esc(o.catalog || phrase('All catalogs'))}</span><span class="dc-spacer"></span>${d ? autoButton(o, d) : ''}<button class="icon-btn" data-a="dcClose" aria-label="${phrase`Close`}">${dcIcon.close}</button></header><div class="dc-drawer-body">${body}</div></aside></div>`;
}
// The server sends "table: motive" with a fixed text motif in English; what is not known appears as it came.
const SCAN_REASONS = {'no permission to read': phrase('no permission to read'), 'no compute capacity': phrase('no compute capacity. Run the scan again later'), 'the read timed out': phrase('the read timed out'),
  'the read failed': phrase('the read failed'), 'the read is unavailable': phrase('the read is unavailable'), 'access changed during the read': phrase('access changed during the read. Run the scan again')};
const scanError = message => { const text = String(message), at = text.indexOf(': '), reason = SCAN_REASONS[text.slice(at + 2)]; return at > 0 && reason ? text.slice(0, at + 2) + reason : text; };
export function errorsDialog(o) {
  return `<div class="modal-wrap" data-modal-root><section class="modal dc-dialog" role="dialog" aria-modal="true" aria-labelledby="dc-err-title"><header><h2 id="dc-err-title">${phrase`Scan errors`}</h2><button class="icon-btn" data-a="dcClose" aria-label="${phrase`Close`}">${dcIcon.close}</button></header><div class="dc-dialog-body">${o.items.map(s => `<section class="dc-error-scan"><strong>${esc(s.catalog)}</strong> <span class="catalog-table-muted">${phrase`${esc(s.kind)} scan, ${num(s.errors)} error`}${s.errors === 1 ? '' : 's'}</span><ul>${(s.errorMessages || []).map(m => `<li>${esc(scanError(m))}</li>`).join('')}</ul></section>`).join('') || `<p class="catalog-form-help">${phrase`No scan errors.`}</p>`}</div><footer><button class="btn" data-a="dcClose">${phrase`Close`}</button></footer></section></div>`;
}

// Compute for scans (DAT-248, GOV-08): the installation engine or one SQL warehouse of the workspace for the sample reads.
export function computeDialog(o) {
  const options = [{id: '', name: t('dataClassification.compute.installation')}, ...(o.pools || []).map(p => ({id: p.id, name: p.name || p.id}))], locked = !o.canManage || o.saving;
  const body = o.status === 'loading' ? spinner() : o.status === 'error' ? `<p class="form-error" role="alert">${esc(o.error)}</p>` : `<p class="dc-help">${esc(t('dataClassification.compute.hint'))}</p><div class="dc-compute-options" role="radiogroup" aria-label="${esc(t('dataClassification.compute.title'))}">${options.map(p => `<label class="dc-check dc-row"><input type="radio" name="dc-compute" value="${esc(p.id)}" data-in="dcComputePick" ${o.draft === p.id ? 'checked' : ''} ${locked ? 'disabled' : ''}><span>${esc(p.name)}</span></label>`).join('')}</div>${o.canManage ? '' : `<p class="dc-help">${esc(t('dataClassification.compute.readOnly'))}</p>`}${o.saveError ? `<p class="form-error" role="alert">${esc(o.saveError)}</p>` : ''}`;
  return `<div class="modal-wrap" data-modal-root><section class="modal dc-dialog" role="dialog" aria-modal="true" aria-labelledby="dc-compute-title" aria-busy="${!!o.saving}"><header><h2 id="dc-compute-title">${esc(t('dataClassification.compute.title'))}</h2><button class="icon-btn" data-a="dcClose" aria-label="${esc(t('dataClassification.compute.close'))}">${dcIcon.close}</button></header><div class="dc-dialog-body">${body}</div><footer><button class="btn" data-a="dcClose">${esc(t('dataClassification.compute.cancel'))}</button><button class="btn primary" data-a="dcComputeSave" ${locked || o.status !== 'ready' || o.draft === (o.current || '') ? 'disabled' : ''}>${esc(t('dataClassification.compute.save'))}</button></footer></section></div>`;
}
