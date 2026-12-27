// Policies of the Catalog (DAT-102): the Policies tab of a catalog, schema, table and function, and the New policy page
// (#/catalog?govern=policy-create&entity=<catalog | catalog.schema | catalog.schema.table>) with the "Policy code (SQL)" side panel.
// The request body of a policy is built in buildBody(); the SQL panel shows what POST /v1/policies:preview-sql answers for that same body.
import {phrase} from '../core/i18n.js';
import {S} from '../core/store.js';
import {render} from '../shell/render.js';
import {esc} from '../core/utils.js';
import {ic} from '../core/icons.js';
import {toast} from '../ui/toast.js';
import {policies, functions, governedTags, POLICY_TYPES, typeLabel, principalText, ALL_USERS, parseCreateFunction} from '../services/governance-api.js';
import {permissionsApi} from '../services/permissions-api.js';
import {catalogApi} from '../services/catalog-api.js';
import {principalPicker, principalKey} from '../components/principal-picker.js';
import {gov, ensure, here, openDialog, closeDialog, dialogOf, registerDialog, modal, errorLine, crumb, infoTip, errorText, pager, redraw} from './governance-core.js';
import {functionChooser, resetChooser, signature} from './function-chooser.js';
import {notebookRemote} from '../services/notebooks-api.js';

const state = () => gov().policies;
const SECURABLES_GRANT = [['model', phrase('Model')], ['model_service', phrase('Model service')], ['model_provider_service', phrase('Model provider service')], ['agent_service', phrase('Agent service (Beta)')], ['mcp_service', phrase('MCP service')], ['skill', phrase('Skill (Beta)')]];
const SECURABLES_DENY = [['table', phrase('Table')], ['volume', phrase('Volume')], ['model', phrase('Model')], ['function', phrase('Function')], ['secret', phrase('Secret')], ['schema', phrase('Schema')], ['catalog', phrase('Catalog')]];
const PRIVILEGES = ['EXECUTE', 'APPLY TAG', 'READ METADATA', 'MANAGE'];
const FILTER_TEXT = phrase('Select a function that evaluates each row and returns a boolean value. Rows for which the function returns TRUE remain visible. Rows where the function returns FALSE are excluded from the query results.');
const DOCS = 'https://datacube.hypercubelabs.xyz/docs/features/permissions-and-policies/';
const KIND_WORD = {catalog: phrase('Catalog'), schema: phrase('Schema'), dataset: phrase('Table')};
const TARGET_WORD = {catalog: 'CATALOG', schema: 'SCHEMA', dataset: 'TABLE', function: 'FUNCTION'};
const groupIcon = '<svg class="gv-people" viewBox="0 0 16 16" width="14" height="14" fill="none" aria-hidden="true"><path fill="currentColor" d="M5.5 7a2.5 2.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5zm5 0a2 2 0 1 1 0-4 2 2 0 0 1 0 4zM1 13c0-2.2 1.8-4 4.5-4S10 10.8 10 13v1H1zm9.5-3.5c2.4 0 4.5 1.3 4.5 3.5v1h-3.5V13c0-1.3-.4-2.4-1-3.5z"/></svg>';
const schemaIcon = '<svg class="gv-schema-ic" viewBox="0 0 16 16" width="14" height="14" fill="none" aria-hidden="true"><path stroke="currentColor" stroke-width="1.4" d="M1.5 4.5h13v9h-13zM1.5 4.5v-2h5l1.5 2"/></svg>';
const principalCell = list => list.length ? list.map(x => `<span class="gv-principal">${groupIcon} ${esc(principalText(x))}</span>`).join(', ') : '—';
function inheritanceCell(p) {
  if (!p.inheritedFrom) return phrase('Direct');
  // The server sends "schema:catalogo.schema" (or "kind: id" already formatted); the metastore has no page to open.
  const text = String(p.inheritedFrom), cut = text.indexOf(':'), kind = cut > 0 ? text.slice(0, cut).trim() : '', id = cut > 0 ? text.slice(cut + 1).trim() : text;
  if (!['catalog', 'schema'].includes(kind)) return `<span class="gv-inherit">${schemaIcon} ${esc(kind === 'metastore' ? phrase('Metastore') : id)}</span>`;
  return `<span class="gv-inherit">${schemaIcon} <a href="#/catalog?${kind}=${encodeURIComponent(id)}">${esc(id)}</a></span>`;
}

// ---- Policies tab (catalog, schema, table, function) ----
// opts: {key, securable, label, name, entity, filter?}. The state is per tab key; changing object or a switch reloads it.
export function policiesTab(opts) {
  const u = state(), t = u.tab;
  if (!t || t.key !== opts.key) { u.tab = {key: opts.key, status: 'loading', items: [], query: '', type: '', inherited: true, error: null, page: 1, menu: null}; queueMicrotask(() => loadTab(opts)); return `<p class="catalog-form-help" role="status">${phrase`Loading policies…`}</p>`; }
  const q = t.query.trim().toLowerCase(), all = t.items.filter(p => (!opts.filter || opts.filter(p)) && (!t.type || p.type === t.type) && (!q || p.name.toLowerCase().includes(q)));
  const size = 20, page = Math.min(t.page, Math.max(1, Math.ceil(all.length / size))), rows = all.slice((page - 1) * size, page * size);
  const bar = `<div class="gv-toolbar"><label class="gv-filter"><input type="search" aria-label="${phrase`Filter policies by name`}" placeholder="${phrase`Filter policies by name`}" value="${esc(t.query)}" data-in="gvPolFilter" data-focus="gv-pol-filter"></label><label class="gv-select"><span class="sr-only">${phrase`Type`}</span><select aria-label="${phrase`Type`}" data-in="gvPolType"><option value="">${phrase`Type`}</option>${POLICY_TYPES.map(([id, label]) => `<option value="${id}" ${id === t.type ? 'selected' : ''}>${label}</option>`).join('')}</select></label><label class="catalog-choice"><input type="checkbox" role="switch" data-in="gvPolInherited" ${t.inherited ? 'checked' : ''}> ${phrase`Include inherited`}</label><span class="gv-spacer"></span><a class="btn primary" href="#/catalog?govern=policy-create&entity=${encodeURIComponent(opts.entity)}">${phrase`New policy`}</a></div>`;
  let body;
  if (t.status === 'loading') body = `<p class="gv-empty" role="status">${phrase`Loading policies…`}</p>`;
  else if (t.status === 'error') body = `<div class="gv-empty" role="alert"><p>${esc(t.error)}</p><button type="button" class="btn" data-a="gvPolReload" data-key="${esc(opts.key)}">${phrase`Try again`}</button></div>`;
  else if (!rows.length) body = `<p class="gv-empty">${all.length || t.items.length ? phrase('No matching policies') : phrase`No policies found for this ${opts.label}: ${esc(opts.name)}.`}</p>`;
  else body = `<table class="catalog-landing-table gv-table"><thead><tr><th scope="col">${phrase`Name`}</th><th scope="col">${phrase`Type`}</th><th scope="col">${phrase`Target`}</th><th scope="col">${phrase`To Principals`}</th><th scope="col">${phrase`Except Principals`}</th><th scope="col">${phrase`Inheritance`}</th><th></th></tr></thead><tbody>${rows.map(p => `<tr><td>${esc(p.name)}</td><td>${esc(typeLabel(p.type).replace(/[a-z]/g, c => c.toUpperCase()))}</td><td title="${esc(p.target)}">${esc(TARGET_WORD[p.scope] || String(p.scope).toUpperCase())}</td><td>${principalCell(p.to)}</td><td>${principalCell(p.except)}</td><td>${inheritanceCell(p)}</td><td class="gv-more"><button type="button" class="icon-btn" data-a="gvPolMenu" data-id="${esc(p.id)}" aria-haspopup="menu" aria-expanded="${t.menu === p.id}" aria-label="${phrase`Actions for ${esc(p.name)}`}" ${p.inheritedFrom ? 'disabled' : ''}>${ic('more')}</button>${t.menu === p.id ? `<div class="gv-menu" role="menu"><button type="button" role="menuitem" class="menu-item" data-a="gvPolDeleteOpen" data-id="${esc(p.id)}">${phrase`Delete policy`}</button></div>` : ''}</td></tr>`).join('')}</tbody></table>${pager(all.length, page, 'gvPolPage')}`;
  return `<section class="gv-policies">${bar}${body}</section>`;
}
let tabOpts = null;
async function loadTab(opts) {
  tabOpts = opts;
  const t = state().tab; if (!t || t.key !== opts.key) return;
  t.status = 'loading'; t.error = null; render();
  try { const items = await policies.list(opts.securable, {includeInherited: t.inherited}); if (state().tab !== t) return; t.items = items; t.status = 'ready'; }
  catch (error) { if (state().tab !== t) return; t.status = 'error'; t.error = error?.status === 403 ? phrase('You need READ METADATA or MANAGE on this object to see its policies.') : errorText(error); }
  render();
}
registerDialog('gvPolicyDelete', d => modal({
  title: phrase`Delete policy ${d.name}`, submit: 'gvPolDeleteSubmit', busy: d.busy, close: 'gvDialogClose',
  body: `<p class="gv-alert"><span aria-hidden="true">⚠</span> ${phrase`The rule stops applying to the data it protects as soon as it is deleted.`}</p>${errorLine(d.error)}`,
  footer: `<button type="button" class="btn" data-a="gvDialogClose" ${d.busy ? 'disabled' : ''}>${phrase`Cancel`}</button><button type="submit" class="btn gv-danger" ${d.busy ? 'disabled' : ''}>${phrase`Delete`}</button>`,
}));

// ---- New policy page ----
const blank = () => (resetChooser('policy'), {
  name: '', description: '', type: 'row_filter', to: [], except: [], pickers: {to: {}, except: {}}, scope: null, catalog: '', schema: '', catalogs: [], schemas: [],
  cond: {mode: 'none', tags: [], expr: ''}, forType: '', privileges: [], fnMode: 'existing', fn: null, createSql: '', createCheck: null, col: {mode: 'tags', tags: [], expr: ''}, inputs: {},
  openTags: null, host: null, showCode: true, sql: '', sqlState: 'idle', error: null, saving: false, tags: [], tagsStatus: 'loading', columns: [],
});
const draft = () => state().draft;
// Create policy code notebook: SQL notebook in Home with the code in a cell (POST /v1/notebooks).
export const policyNotebookContent = (name, sql) => ({name: phrase`${String(name || '').trim() || phrase('Policy')} policy`.slice(0, 120), language: 'sql', cells: [{id: 'cell-1', kind: 'code', language: 'sql', source: sql}]});
const policyNotebook = (name, sql) => notebookRemote.create(undefined, policyNotebookContent(name, sql));
const hasTag = sel => (sel.value ? `has_tag_value('${sel.key.replace(/'/g, "''")}', '${sel.value.replace(/'/g, "''")}')` : `has_tag('${sel.key.replace(/'/g, "''")}')`);
const tagsExpr = tags => tags.map(hasTag).join(' OR ');
const conditionOf = c => c.mode === 'expr' ? c.expr.trim() : c.mode === 'tags' ? tagsExpr(c.tags) : '';
const typed = (type, value) => /^(INT|INTEGER|BIGINT|SMALLINT|TINYINT|LONG|DECIMAL|NUMERIC)/i.test(type) ? {type: 'decimal', value} : /^(DOUBLE|FLOAT|REAL)/i.test(type) ? {type: 'double', value} : {type: 'string', value};
const maskParams = d => d.fn ? (d.type === 'column_mask' ? d.fn.parameters.slice(1) : d.fn.parameters) : [];
const input = (d, p) => d.inputs[p.name] ||= {mode: 'const', tags: [], expr: '', value: ''};
function functionRef(d) {
  if (d.fnMode === 'create') { const parsed = parseCreateFunction(d.createSql); return parsed.error ? null : parsed; }
  return d.fn ? {catalog: d.fn.catalog, schema: d.fn.schema, name: d.fn.name, definition: d.fn} : null;
}
// The body of POST /v1/policies and of POST /v1/policies:preview-sql. null while the draft has no function yet.
export function buildBody(d) {
  const scope = d.scope || (d.schema ? {securable: `schema:${d.catalog}.${d.schema}`, level: 'schema'} : {securable: `catalog:${d.catalog}`, level: 'catalog'});
  const body = {name: d.name.trim(), type: d.type, securable: scope.securable, scopeLevel: scope.level, ...(d.description.trim() ? {description: d.description.trim()} : {}), toPrincipals: d.to.map(p => typeof p === 'string' ? p : {kind: p.kind, id: p.id}), exceptPrincipals: d.except.map(p => typeof p === 'string' ? p : {kind: p.kind, id: p.id})};
  const when = conditionOf(d.cond);
  if (when && d.cond.mode !== 'none') body.when = when;
  if (d.type === 'grant' || d.type === 'deny') { body.forType = d.forType; body.privileges = d.type === 'grant' ? d.privileges : ['MANAGE ACCESS CONTROL']; return body; }
  const ref = functionRef(d);
  if (ref) body.functionName = `${ref.catalog}.${ref.schema}.${ref.name}`;
  const matchColumns = [], using = [];
  // The server masks the column of the FIRST match alias; every alias is named after the function parameter it feeds.
  const first = ref?.definition.parameters[0];
  if (d.type === 'column_mask' && first) { const alias = d.col.alias || first.name; matchColumns.push({alias, condition: conditionOf(d.col)}); using.push({param: first.name, alias}); }
  for (const p of ref ? (d.type === 'column_mask' ? ref.definition.parameters.slice(1) : ref.definition.parameters) : []) {
    const b = input(d, p);
    if (b.mode === 'const') using.push({param: p.name, constant: typed(p.type, b.value)});
    else { matchColumns.push({alias: p.name, condition: conditionOf(b)}); using.push({param: p.name, alias: p.name}); }
  }
  if (matchColumns.length) body.matchColumns = matchColumns;
  if (using.length) body.using = using;
  return body;
}
async function loadDraftChoices() {
  const params = S.ui.params, u = state(), d = u.draft = blank();
  render();
  const entity = String(params.entity || ''), parts = entity.split('.').filter(Boolean);
  try {
    const [catalogs, tags] = await Promise.all([catalogApi.listCatalogs(), governedTags.list().catch(() => [])]);
    d.catalogs = catalogs.map(c => c.name); d.tags = tags; d.tagsStatus = 'ready';
    d.catalog = parts[0] || (d.catalogs.includes('workspace') ? 'workspace' : d.catalogs[0] || '');
    if (parts.length === 3) {
      const table = await catalogApi.getTable(entity);
      if (!table.datasetId) throw new Error(phrase('This table cannot have policies yet.'));
      d.scope = {securable: `dataset:${table.datasetId}`, level: 'dataset', label: entity}; d.columns = table.columns;
    } else if (parts.length === 2) d.schema = parts[1];
    if (!d.scope) await loadDraftSchemas(d, false);
    if (parts.length === 2) d.schema = parts[1];
  } catch (error) { if (here(params)) d.error = errorText(error); }
  if (here(params)) { render(); schedulePreview(); }
}
async function loadDraftSchemas(d, redrawNow = true) {
  try { d.schemas = d.catalog ? (await catalogApi.listSchemas(d.catalog)).map(s => s.name) : []; } catch (error) { d.error = errorText(error); }
  if (redrawNow) render();
}
const radioCards = d => POLICY_TYPES.map(([id, label, text]) => `<label class="gv-card${d.type === id ? ' selected' : ''}"><input type="radio" name="policy-type" value="${id}" data-in="gvPolType2" ${d.type === id ? 'checked' : ''} ${d.scope && (id === 'grant' || id === 'deny') ? `disabled title="${phrase`Grant and deny apply to a catalog or a schema`}"` : ''}><span><strong>${label}</strong><small>${esc(text)}</small></span></label>`).join('');
const choiceList = (list, chosen, name) => list.map(([id, label]) => `<label class="catalog-choice"><input type="checkbox" data-in="${name}" data-value="${esc(id)}" ${chosen.includes(id) ? 'checked' : ''}> ${esc(label)}</label>`).join('');
const radioList = (list, chosen, name) => list.map(([id, label]) => `<label class="catalog-choice"><input type="radio" name="${name}" data-in="${name}" data-value="${esc(id)}" ${chosen === id ? 'checked' : ''}> ${esc(label)}</label>`).join('');
function tagSelector(d, target, sel) {
  const open = d.openTags === target, chosen = new Set(sel.tags.map(t => `${t.key}\u0000${t.value || ''}`));
  const rows = d.tags.flatMap(t => [[t.key, ''], ...t.values.map(v => [t.key, v])]);
  const panel = open ? `<div class="gv-tagpanel" role="group" aria-label="${phrase`Select tags`}">${rows.length ? rows.map(([k, v]) => `<label class="catalog-choice"><input type="checkbox" data-in="gvPolTag" data-target="${target}" data-key="${esc(k)}" data-value="${esc(v)}" ${chosen.has(`${k}\u0000${v}`) ? 'checked' : ''}> ${esc(k)} <small>${v ? `: ${esc(v)}` : phrase('Key only')}</small></label>`).join('') : `<p class="gv-muted">${phrase`No governed tags have been created yet.`}</p>`}</div>` : '';
  return `<div class="gv-tagselect"><button type="button" class="btn" data-a="gvPolTagsOpen" data-target="${target}" aria-expanded="${open}">${phrase`Select tags`}</button>${sel.tags.map(t => `<span class="share-chip">${esc(t.key)}${t.value ? ` : ${esc(t.value)}` : ''}<button type="button" data-a="gvPolTagRemove" data-target="${target}" data-key="${esc(t.key)}" data-value="${esc(t.value || '')}" aria-label="${phrase`Remove ${esc(t.key)}`}">${ic('close')}</button></span>`).join('')}${panel}</div>`;
}
function exprBox(name, value, label) { return `<label class="form-field gv-code-edit">${label}<textarea rows="3" spellcheck="false" data-in="${name}" data-focus="${name}" placeholder="has_tag('pii') AND NOT has_tag_value('class', 'public')">${esc(value)}</textarea></label>`; }
function conditionBlock(d) {
  const c = d.cond, mode = (id, title, text) => `<label class="gv-card${c.mode === id ? ' selected' : ''}"><input type="radio" name="cond" value="${id}" data-in="gvPolCondMode" ${c.mode === id ? 'checked' : ''}><span><strong>${title}</strong><small>${text}</small></span></label>`;
  const noun = d.type === 'grant' ? phrase('Models') : phrase('Tables');
  return `<section class="gv-block"><h3>${phrase`Condition`}</h3><div class="gv-cards">${mode('none', phrase('No condition'), phrase('Policy applies to all tables in scope without additional filtering.'))}${mode('tags', phrase`${noun} matching selected tags`, phrase('Policy applies to tables that match at least one selected tag key or tag value.'))}${mode('expr', phrase`${noun} matching custom expression`, phrase('Policy applies to tables that match a custom expression using operators such as AND, OR, and NOT.'))}</div>${c.mode === 'tags' ? tagSelector(d, 'cond', c) : c.mode === 'expr' ? exprBox('gvPolCondExpr', c.expr, phrase('Expression')) : ''}</section>`;
}
function bindingRow(d, p, i) {
  const b = input(d, p), tagsMode = b.mode === 'tags', exprMode = b.mode === 'expr';
  return `<div class="gv-row" role="group" aria-label="${phrase`Input ${esc(p.name)}`}"><span class="gv-param"><code>${esc(p.name)}</code> <small>${esc(phrase(p.type))}</small></span><select aria-label="${phrase`Value of ${esc(p.name)}`}" data-in="gvPolInputMode" data-param="${esc(p.name)}"><option value="const" ${b.mode === 'const' ? 'selected' : ''}>${phrase`Constant`}</option><option value="tags" ${tagsMode ? 'selected' : ''}>${phrase`Column matching tags`}</option><option value="expr" ${exprMode ? 'selected' : ''}>${phrase`Column matching expression`}</option></select>${b.mode === 'const' ? `<input aria-label="${phrase`Constant for ${esc(p.name)}`}" value="${esc(b.value)}" data-in="gvPolInputValue" data-param="${esc(p.name)}" data-focus="gv-pol-input-${i}" autocomplete="off">` : tagsMode ? tagSelector(d, `in:${p.name}`, b) : `<input aria-label="${phrase`Expression for ${esc(p.name)}`}" value="${esc(b.expr)}" data-in="gvPolInputExpr" data-param="${esc(p.name)}" data-focus="gv-pol-input-${i}" placeholder="has_tag('pii')" autocomplete="off">`}</div>`;
}
const EXAMPLES = {
  'Filter by current user': t => `CREATE OR REPLACE FUNCTION ${t}.filter_by_user(user_id STRING)\nRETURNS BOOLEAN\nDETERMINISTIC\nCOMMENT 'ABAC utility: keep only the rows of the user who queries'\nRETURN user_id = current_user()`,
  'Filter by business hours': t => `CREATE OR REPLACE FUNCTION ${t}.business_hours_only(ts TIMESTAMP)\nRETURNS BOOLEAN\nCOMMENT 'ABAC utility: rows are visible from 8h to 18h'\nRETURN hour(current_timestamp()) BETWEEN 8 AND 18`,
  'Hide all rows': t => `CREATE OR REPLACE FUNCTION ${t}.hide_all_rows(v STRING)\nRETURNS BOOLEAN\nDETERMINISTIC\nCOMMENT 'ABAC utility: no row is visible'\nRETURN FALSE`,
  mask: t => `CREATE OR REPLACE FUNCTION ${t}.mask_value(v STRING)\nRETURNS STRING\nDETERMINISTIC\nCOMMENT 'ABAC utility: hide all but the last two characters'\nRETURN CONCAT('***', RIGHT(v, 2))`,
};
const exampleSql = (type, d) => (type === 'column_mask' ? EXAMPLES.mask : EXAMPLES['Filter by current user'])(`${d.catalog || 'workspace'}.${d.schema || 'default'}`);
function functionBlock(d) {
  const mask = d.type === 'column_mask', title = mask ? phrase('Column mask function') : phrase('Row filter function');
  const help = mask ? phrase('Select a function that returns the masked value of the column. It must return a type convertible to the column type.') : FILTER_TEXT;
  const modeBtn = (id, label) => `<button type="button" role="radio" aria-checked="${d.fnMode === id}" data-a="gvPolFnMode" data-value="${id}">${label}</button>`;
  let content;
  if (d.fnMode === 'existing') content = `${functionChooser('policy', {fn: d.fn, accept: f => mask ? f.parameters.length > 0 : f.returnType === 'BOOLEAN', onPick: fn => change(() => { d.fn = fn; d.inputs = {}; d.error = null; })})}${d.fn ? `<p class="catalog-form-help">${esc(signature(d.fn))}</p>` : ''}`;
  else content = `<div class="gv-chips">${Object.keys(EXAMPLES).filter(k => mask ? k === 'mask' : k !== 'mask').map(k => `<button type="button" class="gv-chip" data-a="gvPolFnExample" data-value="${esc(k)}">${k === 'mask' ? phrase('Mask all but the last 2 characters') : esc(k)}</button>`).join('')}</div><label class="form-field gv-code-edit">${phrase`Function SQL`}<textarea rows="9" spellcheck="false" data-in="gvPolFnSql" data-focus="gv-pol-fn-sql">${esc(d.createSql)}</textarea></label><div class="gv-row"><button type="button" class="btn" data-a="gvPolFnCheck">${phrase`Check syntax`}</button>${d.createCheck ? `<span class="${d.createCheck.error ? 'form-error' : 'gv-ok'}" role="status">${esc(d.createCheck.error || phrase('Syntax looks correct.'))}</span>` : ''}</div>`;
  const params = maskParams(d), ref = functionRef(d), inputs = ref ? (mask ? ref.definition.parameters.slice(1) : ref.definition.parameters) : [];
  const bindings = inputs.length ? `<h4>${phrase`Function inputs`}</h4>${inputs.map((p, i) => bindingRow(d, p, i)).join('')}` : '';
  void params;
  return `<section class="gv-block"><h3>${title}</h3><p class="catalog-form-help">${esc(help)}</p><div class="gv-seg" role="radiogroup" aria-label="${phrase`Function source`}">${modeBtn('existing', phrase('Select existing'))}${modeBtn('create', phrase('Create'))}</div>${content}${bindings}</section>`;
}
function columnConditions(d) {
  const c = d.col, mode = (id, title, text) => `<label class="gv-card${c.mode === id ? ' selected' : ''}"><input type="radio" name="colcond" value="${id}" data-in="gvPolColMode" ${c.mode === id ? 'checked' : ''}><span><strong>${title}</strong><small>${text}</small></span></label>`;
  return `<section class="gv-block"><h3>${phrase`Column conditions`}</h3><p class="catalog-form-help">${phrase`Specify the column to mask (ON COLUMN) using tags or a custom tag expression.`}</p><div class="gv-cards">${mode('tags', phrase('Columns matching selected tags'), phrase('Pass columns that match at least one selected tag key or tag value.'))}${mode('expr', phrase('Columns matching custom expression'), phrase('Pass columns that match a custom expression using operators such as AND, OR, and NOT.'))}</div>${c.mode === 'tags' ? tagSelector(d, 'col', c) : exprBox('gvPolColExpr', c.expr, phrase('Expression'))}</section>`;
}
function scopeBlock(d) {
  const scope = d.scope ? `<div class="form-field"><span class="gv-label">${phrase`Scope`}*</span><p class="gv-fixed">${esc(d.scope.label)}</p><p class="catalog-form-help">${phrase`This policy applies to this table.`}</p></div>`
    : `<div class="gv-two-cols"><label class="form-field">${phrase`Scope`}*<select aria-label="${phrase`Catalog`}" data-in="gvPolCatalog">${d.catalogs.map(c => `<option value="${esc(c)}" ${c === d.catalog ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label><label class="form-field">${phrase`Schema`}<select aria-label="${phrase`Schema`}" data-in="gvPolSchema"><option value="">${phrase`All schemas`}</option>${d.schemas.map(s => `<option value="${esc(s)}" ${s === d.schema ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select></label></div><p class="catalog-form-help">${phrase`All tables in ${d.schema ? phrase`schema ${esc(d.catalog)}.${esc(d.schema)}` : phrase`catalog ${esc(d.catalog)}`}`}</p>`;
  const picker = (field, label, hint) => principalPicker({field, label, picker: d.pickers[field], selected: d[field], hint});
  const retain = ['row_filter', 'column_mask'].includes(d.type) ? phrase('Excluded principals retain full table access, including cloning, OpenSharing, and time travel.') : '';
  return `<section class="gv-block"><h3>${phrase`Principals and scope`}</h3>${picker('to', phrase('Applied to…*'), '')}${picker('except', phrase('Except for…'), retain)}${scope}</section>`;
}
function typeBlocks(d) {
  if (d.type === 'grant') return `${conditionBlockGrant(d)}<section class="gv-block"><h3>${phrase`Privileges`}</h3><div class="gv-checks">${choiceList(PRIVILEGES.map(p => [p, p]), d.privileges, 'gvPolPrivilege')}</div></section>`;
  if (d.type === 'deny') return `<section class="gv-block"><h3>${phrase`Securable objects`}</h3><div class="gv-checks">${radioList(SECURABLES_DENY, d.forType, 'gvPolForType')}</div><p class="catalog-form-help">${phrase`Privilege: MANAGE ACCESS CONTROL. It wins over any grant, including the owner's.`}</p></section>${conditionBlock(d)}`;
  return `${conditionBlock(d)}${d.type === 'column_mask' ? columnConditions(d) : ''}${functionBlock(d)}`;
}
function conditionBlockGrant(d) { return `<section class="gv-block"><h3>${phrase`Securable objects`}</h3><div class="gv-checks">${radioList(SECURABLES_GRANT, d.forType, 'gvPolForType')}</div></section>${conditionBlock(d)}`; }
function codePanel(d) {
  if (!d.showCode) return '';
  const text = d.sqlState === 'ready' ? d.sql : d.sqlState === 'error' ? d.sql : phrase('The SQL appears here as you fill in the policy.');
  return `<aside class="gv-codepanel" aria-label="${phrase`Policy code (SQL)`}"><header><h3>${phrase`Policy code (SQL)`}</h3><button type="button" class="icon-btn" data-a="gvPolCodeHide" aria-label="${phrase`Hide code`}">×</button></header><p>${phrase`You can use the code below to build your own policies or copy to use in automation tools.`}</p><div class="gv-actions"><button type="button" class="btn" data-a="gvPolCodeCopy" ${d.sqlState === 'ready' ? '' : 'disabled'}>${phrase`Copy code`}</button><button type="button" class="btn" data-a="gvPolCodeNotebook" ${d.sqlState === 'ready' && !d.notebookBusy ? '' : 'disabled'}>${phrase`Create notebook`}</button></div><pre class="gv-code-body" tabindex="0"><code>${esc(text)}</code></pre></aside>`;
}
// The form itself, shared by the New policy page and by any panel that hosts it (Data Classification > Review > New policy).
// cancel: the HTML of the Cancel control (a link on the page, a button in a panel).
export function policyFormHtml(d, cancel) {
  return `<form class="gv-form" data-submit="gvPolSubmit"><section class="gv-block"><h3>${phrase`Policy identification`}</h3><label class="form-field">${phrase`Name`}*<input value="${esc(d.name)}" maxlength="256" data-in="gvPolName" data-focus="gv-pol-name" autocomplete="off"></label><label class="form-field">${phrase`Description`}<textarea rows="2" maxlength="2000" data-in="gvPolDescription" data-focus="gv-pol-description">${esc(d.description)}</textarea></label></section><section class="gv-block"><h3>${phrase`Policy type`}</h3><div class="gv-cards">${radioCards(d)}</div></section>${scopeBlock(d)}${typeBlocks(d)}${errorLine(d.error)}<footer class="gv-foot">${cancel}<button type="submit" class="btn primary" ${d.saving ? 'disabled' : ''}>${d.saving ? phrase('Creating…') : phrase('Create policy')}</button>${d.showCode ? '' : `<button type="button" class="btn" data-a="gvPolCodeShow">${phrase`&lt;&gt; Show code`}</button>`}</footer></form>`;
}
export function policyCreatePage(params) {
  ensure(loadDraftChoices);
  const d = draft(), back = backHref(params.entity);
  const head = `<a class="gv-back" href="${back}">← ${phrase`Back to policies`}</a><h1>${phrase`New policy`}</h1><p class="gv-note">${phrase`ABAC policies enforce row-level and column-level security based on governed tags.`} <a href="${DOCS}" target="_blank" rel="noreferrer">${phrase`Learn more`}</a></p>`;
  if (!d) return `<section class="gv-page">${head}<p class="gv-empty" role="status">${phrase`Loading…`}</p></section>`;
  const form = policyFormHtml(d, `<a class="btn" href="${back}">${phrase`Cancel`}</a>`);
  return `<section class="gv-page gv-policy-page"><div class="gv-policy-head">${head}${d.showCode ? `<button type="button" class="btn gv-hide-code" data-a="gvPolCodeHide">${phrase`&lt;&gt; Hide code`}</button>` : ''}</div><div class="gv-policy-body${d.showCode ? ' with-code' : ''}">${form}${codePanel(d)}</div></section>`;
}
// ---- The same form inside a panel of another screen (Data Classification > Review > New policy) ----
// startPolicyDraft(prefill, {onDone(policy), onCancel()}) fills the draft from a policy request body ({name, securable: 'catalog:c', type, matchColumns, functionName, toPrincipals})
// and the host draws policyPanelBody(). There is one editor: the buttons, validation, SQL panel and POST /v1/policies are the page's own.
export async function startPolicyDraft(prefill, host) {
  const u = state(), d = u.draft = blank(), match = prefill.matchColumns?.[0], tagKey = /^s*has_tag('((?:[^']|'')*)')s*$/.exec(match?.condition || '')?.[1]?.replace(/''/g, "'");
  Object.assign(d, {host, showCode: false, name: prefill.name || '', type: prefill.type || 'column_mask', to: (prefill.toPrincipals || []).map(x => x === 'all' ? ALL_USERS : x), catalog: String(prefill.securable || '').replace(/^catalog:/, '')});
  if (match) d.col = tagKey ? {mode: 'tags', tags: [{key: tagKey}], expr: '', alias: match.alias} : {mode: 'expr', tags: [], expr: match.condition, alias: match.alias};
  render();
  try {
    const [catalogs, tags, fn] = await Promise.all([catalogApi.listCatalogs(), governedTags.list().catch(() => []), prefill.functionName ? functions.get(prefill.functionName).catch(() => null) : null]);
    if (state().draft !== d) return;
    d.catalogs = catalogs.map(c => c.name); d.tags = tags; d.tagsStatus = 'ready'; d.fn = fn;
    if (!d.catalogs.includes(d.catalog)) d.catalog = d.catalogs.includes('workspace') ? 'workspace' : d.catalogs[0] || '';
    await loadDraftSchemas(d, false);
  } catch (error) { if (state().draft === d) d.error = errorText(error); }
  if (state().draft !== d) return;
  render(); schedulePreview();
}
export const policyDraftOf = host => state().draft?.host === host ? state().draft : null;
export function closePolicyDraft(host) { if (state().draft?.host === host) state().draft = null; }
export function policyPanelBody(host, cancelAction) {
  const d = policyDraftOf(host); if (!d) return '';
  return `<div class="gv-policy-body gv-policy-panel${d.showCode ? ' with-code' : ''}">${policyFormHtml(d, `<button type="button" class="btn" data-a="${cancelAction}">${phrase`Cancel`}</button>`)}${codePanel(d)}</div>`;
}

function backHref(entity) {
  const parts = String(entity || '').split('.').filter(Boolean);
  return parts.length === 3 ? `#/catalog?table=${encodeURIComponent(entity)}&tab=Policies` : parts.length === 2 ? `#/catalog?schema=${encodeURIComponent(entity)}&tab=Policies` : `#/catalog?catalog=${encodeURIComponent(parts[0] || '')}&tab=Policies`;
}

// ---- The SQL panel: refreshed 400 ms after the last change, without redrawing the page (so typing is never interrupted) ----
let previewTimer = null, previewSerial = 0;
export function schedulePreview() {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(async () => {
    const d = draft(); if (!d || !d.showCode) return;
    const mine = ++previewSerial;
    const ready = d.catalog || d.scope;
    if (!ready || !d.name.trim() || !d.to.length) { d.sqlState = 'idle'; paintCode(d); return; }
    try { const sql = await policies.previewSql(buildBody(d)); if (mine !== previewSerial) return; d.sql = d.scope?.securable?.startsWith('dataset:') ? String(sql).replace(`TABLE ${d.scope.securable.slice(8)}`, `TABLE ${d.scope.label}`) : sql; d.sqlState = sql ? 'ready' : 'idle'; }
    catch (error) { if (mine !== previewSerial) return; d.sql = `-- ${errorText(error)}`; d.sqlState = 'error'; }
    paintCode(d);
  }, 400);
}
function paintCode(d) {
  const code = document.querySelector('.gv-code-body code'); if (!code) return;
  code.textContent = d.sqlState === 'ready' || d.sqlState === 'error' ? d.sql : phrase('The SQL appears here as you fill in the policy.');
  const copy = document.querySelector('[data-a="gvPolCodeCopy"]'); if (copy) copy.disabled = d.sqlState !== 'ready';
  const notebook = document.querySelector('[data-a="gvPolCodeNotebook"]'); if (notebook) notebook.disabled = d.sqlState !== 'ready' || !!d.notebookBusy;
}
const change = (fn) => { fn(); schedulePreview(); };

// ---- Principals ----
let searchTimer = null, searchSerial = 0;
async function searchPrincipals(field, query) {
  const d = draft(), p = d.pickers[field], mine = ++searchSerial;
  p.searching = true; render();
  try { const page = await permissionsApi.principals(query); if (mine !== searchSerial) return; p.results = page.items; p.truncated = page.truncated; }
  catch { if (mine !== searchSerial) return; p.results = []; }
  p.searching = false; redraw(document.querySelector(`[data-focus="gv-pp-${field}"]`));
}
const principalFrom = el => el.dataset.special ? el.dataset.special : {kind: el.dataset.kind, id: el.dataset.id, displayName: el.textContent.trim()};

export const PA = {
  gvPolReload(el) { state().tab = null; render(); },
  gvPolMenu(el) { const t = state().tab; t.menu = t.menu === el.dataset.id ? null : el.dataset.id; render(); },
  gvPolPage(el) { state().tab.page = Number(el.dataset.value) || 1; render(); },
  gvPolDeleteOpen(el) { const t = state().tab, item = t.items.find(p => p.id === el.dataset.id); t.menu = null; if (item) openDialog('gvPolicyDelete', {id: item.id, name: item.name}); },
  gvPpOpen(el) { const d = draft(), p = d.pickers[el.dataset.field]; if (!p.open) { p.open = true; render(); void searchPrincipals(el.dataset.field, p.query || ''); } },
  gvPpToggle(el) { const d = draft(), p = d.pickers[el.dataset.field]; p.open = !p.open; render(); if (p.open) void searchPrincipals(el.dataset.field, p.query || ''); },
  gvPpPick(el) {
    const d = draft(), field = el.dataset.field, picked = principalFrom(el), key = principalKey(picked), list = d[field];
    const i = list.findIndex(x => principalKey(x) === key);
    change(() => { if (i >= 0) list.splice(i, 1); else list.push(picked); d.pickers[field].query = ''; });
    render();
  },
  gvPpRemove(el) { const d = draft(), field = el.dataset.field; change(() => { d[field] = d[field].filter(x => principalKey(x) !== el.dataset.key); }); render(); },
  gvPolTagsOpen(el) { const d = draft(); d.openTags = d.openTags === el.dataset.target ? null : el.dataset.target; render(); },
  gvPolTagRemove(el) { const d = draft(), s = selectionOf(d, el.dataset.target); change(() => { s.tags = s.tags.filter(t => !(t.key === el.dataset.key && (t.value || '') === el.dataset.value)); }); render(); },
  gvPolFnMode(el) { const d = draft(); change(() => { d.fnMode = el.dataset.value; if (d.fnMode === 'create' && !d.createSql) d.createSql = exampleSql(d.type, d); }); render(); },
  gvPolFnExample(el) { const d = draft(); change(() => { d.createSql = EXAMPLES[el.dataset.value](`${d.catalog || 'workspace'}.${d.schema || 'default'}`); d.createCheck = null; }); render(); },
  gvPolFnCheck() { const d = draft(), r = parseCreateFunction(d.createSql); d.createCheck = r.error ? {error: r.error} : {ok: true}; render(); },
  gvPolCodeHide() { draft().showCode = false; render(); },
  gvPolCodeShow() { const d = draft(); d.showCode = true; render(); schedulePreview(); },
  // Create notebook: an SQL notebook in the Home folder with the policy code, opened in the editor (POST /v1/notebooks).
  async gvPolCodeNotebook() {
    const d = draft(); if (!d || d.sqlState !== 'ready' || d.notebookBusy) return;
    d.notebookBusy = true; render();
    try { const id = await policyNotebook(d.name, d.sql); location.hash = `/editor?id=${encodeURIComponent(id)}`; }
    catch (error) { toast(errorText(error), true); }
    finally { d.notebookBusy = false; render(); }
  },
  async gvPolCodeCopy() { const d = draft(); try { await navigator.clipboard.writeText(d.sql); toast(phrase('Copied to clipboard')); } catch { toast(phrase('Copy is unavailable in this browser'), true); } },
};
function selectionOf(d, target) { return target === 'cond' ? d.cond : target === 'col' ? d.col : input(d, {name: target.slice(3)}); }
export const PI = {
  gvPolFilter(el) { const t = state().tab; t.query = el.value; t.page = 1; redraw(el); },
  gvPolType(el) { const t = state().tab; t.type = el.value; t.page = 1; render(); },
  gvPolInherited(el) { const t = state().tab; t.inherited = el.checked; if (tabOpts) void loadTab(tabOpts); },
  gvPolName(el) { change(() => { draft().name = el.value; }); },
  gvPolDescription(el) { change(() => { draft().description = el.value; }); },
  gvPolType2(el) { const d = draft(); change(() => { d.type = el.value; d.error = null; d.fn = null; d.inputs = {}; d.forType = ''; d.privileges = []; d.createCheck = null; if (d.fnMode === 'create') d.createSql = exampleSql(d.type, d); }); render(); },
  gvPolCatalog(el) { const d = draft(); change(() => { d.catalog = el.value; d.schema = ''; d.fn = null; }); void loadDraftSchemas(d); },
  gvPolSchema(el) { const d = draft(); change(() => { d.schema = el.value; }); render(); },
  gvPpQuery(el) {
    const d = draft(), field = el.dataset.field, p = d.pickers[field]; p.query = el.value; p.open = true;
    clearTimeout(searchTimer); searchTimer = setTimeout(() => searchPrincipals(field, p.query), 250);
  },
  gvPolCondMode(el) { const d = draft(); change(() => { d.cond.mode = el.value; if (el.value === 'expr' && !d.cond.expr) d.cond.expr = tagsExpr(d.cond.tags); }); render(); },
  gvPolCondExpr(el) { change(() => { draft().cond.expr = el.value; }); },
  gvPolColMode(el) { const d = draft(); change(() => { d.col.mode = el.value; if (el.value === 'expr' && !d.col.expr) d.col.expr = tagsExpr(d.col.tags); }); render(); },
  gvPolColExpr(el) { change(() => { draft().col.expr = el.value; }); },
  gvPolTag(el) {
    const d = draft(), s = selectionOf(d, el.dataset.target), key = el.dataset.key, value = el.dataset.value;
    change(() => { s.tags = el.checked ? [...s.tags, value ? {key, value} : {key}] : s.tags.filter(t => !(t.key === key && (t.value || '') === value)); });
    render();
  },
  gvPolForType(el) { const d = draft(); change(() => { d.forType = el.dataset.value; }); },
  gvPolPrivilege(el) { const d = draft(), s = new Set(d.privileges); change(() => { el.checked ? s.add(el.dataset.value) : s.delete(el.dataset.value); d.privileges = [...s]; }); },
  gvPolFnSql(el) { change(() => { const d = draft(); d.createSql = el.value; d.createCheck = null; }); },
  gvPolInputMode(el) { const d = draft(); change(() => { input(d, {name: el.dataset.param}).mode = el.value; }); render(); },
  gvPolInputValue(el) { change(() => { input(draft(), {name: el.dataset.param}).value = el.value; }); },
  gvPolInputExpr(el) { change(() => { input(draft(), {name: el.dataset.param}).expr = el.value; }); },
};
function problem(d) {
  if (!d.name.trim()) return phrase('Enter a name for the policy.');
  if (!d.to.length) return phrase('Choose who the policy applies to.');
  if (!d.scope && !d.catalog) return phrase('Choose the scope of the policy.');
  if (d.scope && (d.type === 'grant' || d.type === 'deny')) return phrase('Grant and deny policies apply to a catalog or a schema, not to a table.');
  if (d.cond.mode === 'tags' && !d.cond.tags.length) return phrase('Select at least one tag for the condition.');
  if (d.cond.mode === 'expr' && !d.cond.expr.trim()) return phrase('Enter the condition expression.');
  if (d.type === 'grant' && !d.forType) return phrase('Choose the securable object.');
  if (d.type === 'grant' && !d.privileges.length) return phrase('Choose at least one privilege.');
  if (d.type === 'deny' && !d.forType) return phrase('Choose the securable object.');
  if (d.type === 'grant' || d.type === 'deny') return '';
  if (d.fnMode === 'existing' && !d.fn) return phrase('Select a function.');
  if (d.fnMode === 'create') { const r = parseCreateFunction(d.createSql); if (r.error) return r.error; }
  if (d.type === 'column_mask') {
    if (d.col.mode === 'tags' && !d.col.tags.length) return phrase('Select the tags of the column to mask.');
    if (d.col.mode === 'expr' && !d.col.expr.trim()) return phrase('Enter the expression of the column to mask.');
  }
  const ref = functionRef(d);
  for (const p of ref ? (d.type === 'column_mask' ? ref.definition.parameters.slice(1) : ref.definition.parameters) : []) {
    const b = input(d, p);
    if (b.mode === 'const' && !b.value.trim()) return phrase`Enter a value for the input ${p.name}.`;
    if (b.mode === 'tags' && !b.tags.length) return phrase`Select tags for the input ${p.name}.`;
    if (b.mode === 'expr' && !b.expr.trim()) return phrase`Enter an expression for the input ${p.name}.`;
  }
  return '';
}
export const PS = {
  async gvPolSubmit() {
    const d = draft(); if (!d || d.saving) return;
    const wrong = problem(d);
    if (wrong) { d.error = wrong; render(); return; }
    d.saving = true; d.error = null; render();
    try {
      if (d.fnMode === 'create' && d.type !== 'grant' && d.type !== 'deny') {
        const r = parseCreateFunction(d.createSql);
        await functions.save(r.catalog, r.schema, r.name, r.definition);
      }
      const created = await policies.create(buildBody(d));
      toast(phrase('Policy created'));
      state().tab = null;
      if (d.host) { d.saving = false; d.host.onDone?.(created); return; }
      location.hash = backHref(S.ui.params.entity);
    } catch (error) {
      d.saving = false;
      d.error = error?.status === 403 ? phrase('You need MANAGE on this object to create policies (and EXECUTE on the function).') : error?.status === 429 ? phrase('This object reached its limit of policies.') : error?.status === 409 ? phrase('A policy with this name already exists here.') : errorText(error);
      render();
    }
  },
  async gvPolDeleteSubmit() {
    const d = dialogOf('gvPolicyDelete'), t = state().tab; if (!d || d.busy || !t) return;
    const item = t.items.find(p => p.id === d.id); d.busy = true; render();
    try { await policies.remove(item); d.busy = false; closeDialog(); toast(phrase('Policy deleted')); if (tabOpts) void loadTab(tabOpts); }
    catch (error) { d.busy = false; d.error = errorText(error); render(); }
  },
};
export {infoTip, ALL_USERS};
