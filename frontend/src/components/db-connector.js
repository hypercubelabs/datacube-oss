// PostgreSQL and MySQL ingestion wizard of Add data: connection, source tables, destination, review and run.
// Design of the reference wizard: steps numbered on the side, form on the right with label above the field, details
// of the connection on a card with the test inside and the test result in a warning (success or error) right below.
import {esc} from '../core/utils.js';
import {skeleton, spinner} from '../shell/skeletons.js';
import {glyph} from '../core/dc-icons.js';
import {ingestionFileHeader} from './ingestion-file-view.js';
import {DRIVERS, opLabel, failureText, watermarkColumns, driverNotice} from '../services/database-connections.js';
import {t, formatNumber} from '../core/i18n.js';

const STEPS = ['dbc.step.setup', 'dbc.step.source', 'dbc.step.destination', 'dbc.step.review'];
const opts = (items, current, label) => `<option value="">${esc(label)}</option>${items.map(value => `<option value="${esc(value)}" ${value === current ? 'selected' : ''}>${esc(value)}</option>`).join('')}`;
const err = text => text ? `<div class="form-error dbc-alert dbc-alert-danger" role="alert">${glyph('error-solid')}<div>${esc(text)}</div></div>` : '';
const frequencies=['','15m','hourly','daily','weekly'];
const schedules=u=>(u.schedules||[]).filter(s=>s.connection.id===u.connection?.id).map(s=>`<p class="dbc-schedule">${esc(s.ingestion.sourceSchema)}.${esc(s.ingestion.sourceTable)} · ${esc(t('ingestion.schedule.'+s.every))} · ${esc(t('ingestion.schedule.'+s.state))} <button class="btn" data-a="dbcScheduleState" data-id="${esc(s.ref.id)}" data-action="${s.state==='active'?'pause':'resume'}" ${u.scheduleBusy?'disabled':''}>${esc(t(s.state==='active'?'ingestion.schedule.pause':'ingestion.schedule.resume'))}</button></p>`).join('');
const busy = test => test.state === 'running' || test.state === 'queued';
// A step already made comes back with a click, while the ingestion did not begin.
function steps(u) {
  const locked = u.runs?.length > 0;
  return `<ol class="dbc-steps" aria-label="${esc(t('dbc.steps'))}">${STEPS.map((key, i) => {
    const n = i + 1, state = n < u.step ? 'done' : n === u.step ? 'current' : 'todo';
    const mark = `<span class="dbc-step-mark">${state === 'done' ? glyph('check') : n}</span><span class="dbc-step-name">${esc(t(key))}</span>`;
    return `<li class="dbc-step is-${state}" ${state === 'current' ? 'aria-current="step"' : ''}>${state === 'done' && !locked ? `<button type="button" class="dbc-step-link" data-a="dbcGoto" data-step="${n}">${mark}</button>` : `<span class="dbc-step-link">${mark}</span>`}</li>`;
  }).join('')}</ol>`;
}
const head = (title, intro) => `<header class="dbc-panel-head"><h2>${esc(title)}</h2>${intro ? `<p>${esc(intro)}</p>` : ''}</header>`;
const footer = ({hint = '', back = false, cancel = false, next = ''}) => `<footer class="dbc-footer"><span class="dbc-footer-hint">${esc(hint)}</span><span class="dbc-footer-actions">${cancel ? `<button class="btn" data-a="ingestionHome">${esc(t('dbc.cancel'))}</button>` : ''}${back ? `<button class="btn" data-a="dbcBack">${esc(t('dbc.back'))}</button>` : ''}${next}</span></footer>`;
const nextButton = (enabled, label = t('dbc.next')) => `<button class="btn primary" data-a="dbcNext" ${enabled ? '' : 'disabled'}>${esc(label)}</button>`;

// Snowflake: Account identifier (host is derived from server), optional warehouse and scroll, database. BigQuery: only project (datasets have seen schemas).
function saasFields(u, f, input) {
  if (u.driver === 'snowflake') return `${input('account', esc(t('ingestion.saas.account')) + '*', 'required placeholder="myorg-myaccount" spellcheck="false"')}${input('database', esc(t('dbc.databaseReq')), 'required')}${input('warehouse', esc(t('ingestion.saas.warehouse')), 'placeholder="COMPUTE_WH"')}${input('role', esc(t('ingestion.saas.role')), '')}`;
  if (u.driver === 'bigquery') return input('database', esc(t('ingestion.saas.project')) + '*', 'required placeholder="my-gcp-project" spellcheck="false"');
  return '';
}
// The credentials is sent once: password (hidden field), private key PEM of the key pair or JSON of the service account (text area, never shown again).
function credentialField(u, f, editing = false) {
  const kind = u.driver === 'snowflake' ? (f.auth || 'key_pair') : u.driver === 'bigquery' ? 'service_account_json' : 'password';
  const chooser = u.driver === 'snowflake' ? `<label class="form-field">${esc(t('ingestion.saas.auth'))}<select name="auth" data-in="dbcAuthField"><option value="key_pair" ${kind === 'key_pair' ? 'selected' : ''}>${esc(t('ingestion.saas.authKeyPair'))}</option><option value="password" ${kind === 'password' ? 'selected' : ''}>${esc(t('ingestion.saas.authPassword'))}</option></select></label>` : '';
  if (kind === 'password') return `${chooser}<label class="form-field">${esc(t('dbc.passwordReq'))}<input name="password" type="password" data-in="dbcDialogField" autocomplete="new-password" spellcheck="false" maxlength="4096" ${editing ? `placeholder="${esc(t('dbc.password.keep'))}"` : 'required'}></label>`;
  const label = kind === 'key_pair' ? t('ingestion.saas.privateKey') : t('ingestion.saas.serviceAccount');
  return `${chooser}<label class="form-field">${esc(label)}*<textarea name="password" data-in="dbcDialogField" rows="6" autocomplete="off" spellcheck="false" maxlength="16384" required placeholder="${esc(kind === 'key_pair' ? '-----BEGIN PRIVATE KEY-----' : '{ "type": "service_account", ... }')}"></textarea></label>`;
}
function dialog(u) {
  const d = u.dialog; if (!d) return '';
  const driver = DRIVERS[u.driver], f = d.fields, input = (name, label, extra = '') => `<label class="form-field">${label}<input name="${name}" data-in="dbcDialogField" value="${esc(f[name] ?? '')}" ${extra}></label>`;
  // Port: digits only (the field deletes letters while typing) and at most 5.
  const server = u.driver === 'odata' ? input('endpoint', esc(t('ingestion.odata.endpointRequired')), 'required type="url"') : driver.saas ? ''
    : `<div class="dbc-dialog-row">${input('host', esc(t('dbc.hostReq')), 'required placeholder="db.internal" spellcheck="false"')}${input('port', esc(t('dbc.portReq')), 'required inputmode="numeric" pattern="[0-9]{1,5}" maxlength="5" autocomplete="off"')}</div>${input('database', u.driver === 'oracle' ? esc(t('ingestion.source.serviceNameRequired')) : esc(t('dbc.databaseReq')), 'required spellcheck="false"')}`;
  return `<div class="modal-wrap" data-modal-root><section class="modal catalog-create-dialog dbc-dialog" role="dialog" aria-modal="true" aria-labelledby="dbc-dialog-title"><header><h2 id="dbc-dialog-title">${esc(t(d.edit ? 'dbc.edit.title' : 'dbc.dialog.title'))}</h2><button type="button" class="icon-btn" data-a="dbcCloseDialog" aria-label="${esc(t('dbc.close'))}" ${d.busy ? 'disabled' : ''}>×</button></header>
<form data-submit="dbcCreate"><p class="dbc-dialog-intro">${esc(t('dbc.dialog.kind', {driver: driver.label}))} ${esc(t(driver.saas ? 'ingestion.saas.credentialOnce' : 'ingestion.saas.passwordOnce'))}</p>${input('name', esc(t('dbc.nameReq')), 'required')}${saasFields(u, f, input)}${server}${u.driver==='bigquery'?'':input('username', esc(t('dbc.userReq')), 'required spellcheck="false" autocomplete="off"')}
${credentialField(u, f, Boolean(d.edit))}${err(d.error)}
<footer><button class="btn" type="button" data-a="dbcCloseDialog" ${d.busy ? 'disabled' : ''}>${esc(t('dbc.cancel'))}</button><button class="btn primary" type="submit" ${d.busy ? 'disabled' : ''}>${d.busy ? spinner() : ''}${esc(t(d.edit ? 'dbc.edit.save' : 'dbc.dialog.title'))}</button></footer></form></section></div>`;
}
// Test result in a warning: what happened on a strong line and what to do right below.
function testResult(u) {
  const test = u.test, c = u.connection;
  if (busy(test)) return `<p class="dbc-test-note" role="status">${spinner()} ${esc(t('dbc.test.running'))}</p>`;
  if (test.state === 'succeeded') return `<div class="dbc-alert dbc-alert-success" role="status">${glyph('check-solid')}<div><strong>${esc(t('dbc.test.okTitle'))}</strong><p>${esc(t('dbc.test.ok'))}</p></div></div>`;
  if (test.state === 'failed') {
    const known = test.failureCode && test.failureCode !== 'execution_failed';
    return `<div class="dbc-alert dbc-alert-danger" role="alert">${glyph('error-solid')}<div><strong>${esc(t('dbc.test.failTitle', {name: c.name}))}</strong><p>${esc(known ? failureText(test.failureCode, c) : t('dbc.test.failHelp'))}</p>${test.failureCode ? `<p class="dbc-alert-code">${esc(t('dbc.test.code', {code: test.failureCode}))}</p>` : ''}</div></div>`;
  }
  if (test.state) return `<p class="dbc-test-note" role="status">${esc(opLabel(test.state))}…</p>`;
  return `<p class="dbc-test-note" role="status">${esc(t('dbc.test.idle'))}</p>`;
}
function connectionCard(u) {
  const c = u.connection;
  if (!c) return `<p class="dbc-empty">${esc(t(u.connections.length ? 'dbc.connection.pick' : 'dbc.connection.first'))}</p>`;
  const dbLabel = u.driver === 'odata' ? t('ingestion.odata.serviceRoot') : u.driver === 'oracle' ? t('ingestion.source.serviceName') : t('dbc.database');
  return `<section class="dbc-card" aria-label="${esc(t('dbc.connection.details'))}"><header class="dbc-card-head"><span class="dbc-card-icon">${glyph('database')}</span><strong>${esc(c.name)}</strong><span class="dbc-tag">${esc(DRIVERS[u.driver].label)}</span></header>
<dl class="dbc-kv"><div><dt>${esc(t('dbc.host'))}</dt><dd class="dbc-mono">${esc(c.host)}:${esc(c.port)}</dd></div><div><dt>${esc(dbLabel)}</dt><dd class="dbc-mono">${esc(c.database)}</dd></div><div><dt>${esc(t('dbc.user'))}</dt><dd class="dbc-mono">${esc(c.username)}</dd></div><div><dt>${esc(t('dbc.password'))}</dt><dd>••••••••</dd></div></dl>
<div class="dbc-card-foot">${u.driver === 'odata' || DRIVERS[u.driver].saas ? '' : `<button class="btn" data-a="dbcEditConnection" ${busy(u.test) ? 'disabled' : ''}>${esc(t('dbc.edit'))}</button>`}<button class="btn" data-a="dbcTest" ${busy(u.test) || driverNotice(u.driverStatus) !== null ? 'disabled' : ''}>${busy(u.test) ? spinner() : ''}${esc(t('dbc.test'))}</button>${testResult(u)}</div></section>`;
}
// Vendor driver not installed (Teradata): the card says why and what the administrator does; creating and testing connections stays off until it is installed.
function vendorNotice(u) {
  const notice = driverNotice(u.driverStatus);
  return notice ? `<div class="form-error" role="alert" data-vendor-driver="${esc(u.driver)}"><strong>${esc(t('ingestion.vendor.title').replace('{driver}', DRIVERS[u.driver].label))}</strong><p>${esc(notice.reason)}</p><p>${esc(notice.step)}</p></div>` : '';
}
function step1(u) {
  const mine = u.connections, c = u.connection, ok = u.test.state === 'succeeded', locked = driverNotice(u.driverStatus) !== null;
  const list = `<select id="dbc-connection" data-in="dbcConnection"><option value="">${esc(t(mine.length ? 'dbc.connection.select' : 'dbc.connection.none'))}</option>${mine.map(x=>`<option value="${esc(x.id)}" ${x.id===c?.id?'selected':''}>${esc(x.name)}</option>`).join('')}</select>`;
  return `<section class="dbc-panel">${head(t('dbc.step.setup'), t('dbc.setup.intro', {driver: DRIVERS[u.driver].label}))}${vendorNotice(u)}
<div class="dbc-field"><label for="dbc-connection">${esc(t('dbc.connection'))}</label><div class="dbc-inline">${list}<button class="btn" data-a="dbcNewConnection" ${locked ? 'disabled' : ''}>${glyph('plus')}${esc(t('dbc.dialog.title'))}</button></div></div>
${connectionCard(u)}${schedules(u)}${err(u.error)}</section>${footer({cancel: true, hint: c && !ok ? t('dbc.next.needTest') : '', next: nextButton(ok)})}`;
}
function step2(u) {
  const picked = u.tables.filter(x => u.picked[x.name]).length, all = u.tables.length > 0 && picked === u.tables.length;
  const rows = u.tables.map(x => `<tr class="${u.picked[x.name] ? 'is-picked' : ''}"><td class="dbc-check"><input type="checkbox" id="dbc-t-${esc(x.name)}" data-in="dbcPick" data-table="${esc(x.name)}" ${u.picked[x.name] ? 'checked' : ''}></td><td><label for="dbc-t-${esc(x.name)}" class="dbc-mono">${esc(x.name)}</label></td><td class="dbc-num">${esc(t('dbc.columnCount', {count: x.columns.length}))}${x.skippedColumns?.length ? `<br><span class="dbc-muted">${esc(t('dbc.skippedColumns', {count: x.skippedColumns.length}))}</span>` : ''}</td><td class="dbc-muted dbc-mono">${esc(x.columns.slice(0, 5).map(col => col.name + ' ' + col.type).join(', '))}${x.columns.length > 5 ? '…' : ''}</td></tr>`).join('');
  const table = `<div class="dbc-table-wrap"><table class="dbc-table"><thead><tr><th scope="col" class="dbc-check"><input type="checkbox" data-in="dbcPickAll" aria-label="${esc(t('dbc.selectAll'))}" ${all ? 'checked' : ''}></th><th scope="col">${esc(t('dbc.table'))}</th><th scope="col">${esc(t('dbc.columns'))}</th><th scope="col">${esc(t('dbc.preview'))}</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  const body = u.tablesStatus === 'loading' ? `<p class="dbc-test-note" role="status">${spinner()} ${esc(t('dbc.tables.loading'))}</p>` : u.tables.length ? table : u.schema ? `<p class="dbc-empty">${esc(t('dbc.tables.none'))}</p>` : '';
  const hint = u.tables.length ? (picked ? t('dbc.selected', {count: picked, total: u.tables.length}) : t('dbc.source.needPick')) : '';
  return `<section class="dbc-panel">${head(t('dbc.step.source'), t('dbc.source.intro'))}
<div class="dbc-field"><label for="dbc-schema">${esc(t('dbc.schema'))}</label><select id="dbc-schema" data-in="dbcSchema">${opts(u.schemas, u.schema, t('dbc.schema.select'))}</select></div>
${body}${err(u.error)}</section>${footer({back: true, hint, next: nextButton(picked > 0)})}`;
}
function step3(u) {
  const chosen = u.tables.filter(x => u.picked[x.name]);
  const rows = chosen.map(x => { const s = u.plan[x.name], marks = watermarkColumns(x).map(col => col.name); return `<tr><td class="dbc-mono">${esc(x.name)}</td><td><input class="dbc-cell-input" data-in="dbcTarget" data-table="${esc(x.name)}" value="${esc(s.target)}" spellcheck="false" aria-label="${esc(t('dbc.destTableFor', {table: x.name}))}"></td><td><select class="dbc-cell-input" data-in="dbcMode" data-table="${esc(x.name)}" aria-label="${esc(t('dbc.modeFor', {table: x.name}))}"><option value="full" ${s.mode === 'full' ? 'selected' : ''}>${esc(t('dbc.mode.full'))}</option><option value="incremental" ${s.mode === 'incremental' ? 'selected' : ''} ${marks.length ? '' : `disabled title="${esc(t('dbc.mode.noWatermark'))}"`}>${esc(t('dbc.mode.incremental'))}</option></select></td><td>${s.mode === 'incremental' ? `<select class="dbc-cell-input" data-in="dbcWatermark" data-table="${esc(x.name)}" aria-label="${esc(t('dbc.watermarkFor', {table: x.name}))}">${opts(marks, s.watermark, t('dbc.watermark.select'))}</select>` : '<span class="dbc-muted">—</span>'}</td></tr>`; }).join('');
  return `<section class="dbc-panel">${head(t('dbc.step.destination'), t('dbc.dest.intro'))}
<div class="dbc-grid2"><div class="dbc-field"><label for="dbc-dest-catalog">${esc(t('dbc.catalog'))}</label><select id="dbc-dest-catalog" data-in="dbcDest" name="catalog">${opts(u.catalogs, u.dest.catalog, t('dbc.catalog.select'))}</select></div>
<div class="dbc-field"><label for="dbc-dest-schema">${esc(t('dbc.schema'))}</label><select id="dbc-dest-schema" data-in="dbcDest" name="schema">${opts(u.destSchemas, u.dest.schema, t('dbc.schema.select'))}</select></div></div>
<div class="dbc-table-wrap"><table class="dbc-table"><thead><tr><th scope="col">${esc(t('dbc.sourceTable'))}</th><th scope="col">${esc(t('dbc.destTable'))}</th><th scope="col">${esc(t('dbc.mode'))}</th><th scope="col">${esc(t('dbc.watermark'))}</th></tr></thead><tbody>${rows}</tbody></table></div>
<div class="dbc-alert dbc-alert-info">${glyph('info-solid')}<div><p>${esc(t('dbc.dest.help'))}</p></div></div>
${err(u.error)}</section>${footer({back: true, next: nextButton(u.dest.catalog && u.dest.schema)})}`;
}
function step4(u) {
  const chosen = u.tables.filter(x => u.picked[x.name]), started = u.runs.length > 0;
  const rows = chosen.map(x => { const s = u.plan[x.name], run = u.runs.find(r => r.table === x.name), op = run?.op; const dest = `${u.dest.catalog}.${u.dest.schema}.${s.target}`;
    const state = run?.error ? 'failed' : op?.state ?? (run ? 'queued' : 'ready');
    const status = run ? (run.error ? `<span class="form-error">${esc(run.error)}</span>` : `<span class="dbc-state is-${esc(state)}">${esc(opLabel(op?.state ?? 'queued'))}</span>${op?.state === 'failed' ? ` <span class="dbc-muted">${esc(failureText(op.failureCode))}</span>` : ''}`) : `<span class="dbc-state is-ready">${esc(t('dbc.ready'))}</span>`;
    return `<tr><td class="dbc-mono">${esc(u.schema)}.${esc(x.name)}</td><td class="dbc-mono">${op?.state === 'succeeded' ? `<a href="#/catalog?table=${encodeURIComponent(dest)}&tab=Overview">${esc(dest)}</a>` : esc(dest)}</td><td>${s.mode === 'full' ? esc(t('dbc.mode.full')) : esc(t('dbc.incrementalOn', {column: s.watermark}))}</td><td>${status}</td><td class="dbc-num">${Number.isFinite(op?.rows) ? esc(t('dbc.rows', {count: op.rows, n: formatNumber(op.rows)})) : '—'}${op?.watermark ? ' · ' + esc(t('dbc.watermarkValue', {value: op.watermark.value ?? ''})) : ''}</td></tr>`; }).join('');
  const done = started && u.runs.every(r => r.error || ['succeeded', 'failed'].includes(r.op?.state));
  const summary = `<dl class="dbc-kv dbc-summary"><div><dt>${esc(t('dbc.connection'))}</dt><dd>${esc(u.connection.name)} <span class="dbc-tag">${esc(DRIVERS[u.driver].label)}</span></dd></div><div><dt>${esc(t('dbc.review.source'))}</dt><dd class="dbc-mono">${esc(u.schema)}</dd></div><div><dt>${esc(t('dbc.review.dest'))}</dt><dd class="dbc-mono">${esc(u.dest.catalog)}.${esc(u.dest.schema)}</dd></div></dl>`;
  const schedule = started ? schedules(u) : `<div class="dbc-field"><label for="dbc-schedule">${esc(t('ingestion.schedule'))}</label><select id="dbc-schedule" data-in="dbcSchedule">${frequencies.map(value=>`<option value="${value}" ${u.every===value?'selected':''}>${esc(t('ingestion.schedule.'+(value||'once')))}</option>`).join('')}</select></div>`;
  const next = done ? `<button class="btn primary" data-a="ingestionHome">${esc(t('dbc.backToAddData'))}</button>` : `<button class="btn primary" data-a="dbcRun" ${started ? 'disabled' : ''}>${started ? spinner() : ''}${esc(t('dbc.create'))}</button>`;
  return `<section class="dbc-panel">${head(t('dbc.step.review'), t('dbc.review.intro'))}${summary}
<div class="dbc-table-wrap"><table class="dbc-table"><thead><tr><th scope="col">${esc(t('dbc.source'))}</th><th scope="col">${esc(t('dbc.destination'))}</th><th scope="col">${esc(t('dbc.mode'))}</th><th scope="col">${esc(t('dbc.status'))}</th><th scope="col">${esc(t('dbc.result'))}</th></tr></thead><tbody>${rows}</tbody></table></div>
${schedule}${err(u.error)}</section>${footer({back: !started, next})}`;
}
export function dbConnectorPage(u) {
  const label = DRIVERS[u.driver]?.label ?? t('dbc.database');
  const header = ingestionFileHeader('', label);
  if (u.status === 'loading') return `<section class="ingestion-index dbc">${header}${skeleton(t('dbc.loading'))}</section>`;
  if (u.status === 'unavailable') return `<section class="ingestion-index dbc">${header}<div class="empty-state capability-state"><strong>${esc(label)}</strong><p>${esc(t('dbc.unavailable'))}</p><p>${esc(t('dbc.unavailableHow'))}</p><p><button class="btn" data-a="ingestionHome">${esc(t('dbc.backToAddData'))}</button></p></div></section>`;
  if (u.status === 'error') return `<section class="ingestion-index dbc">${header}${err(u.error)}<button class="btn" data-a="dbcRetry">${esc(t('dbc.retry'))}</button></section>`;
  const body = [step1, step2, step3, step4][u.step - 1](u);
  return `<section class="ingestion-index dbc">${header}<div class="dbc-wizard">${steps(u)}<div class="dbc-body${u.step === 1 ? ' is-narrow' : ''}">${body}</div></div>${dialog(u)}</section>`;
}
