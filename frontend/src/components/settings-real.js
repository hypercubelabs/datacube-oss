// Settings sections on the real API, in the reference layout (checked in the real workspace on 24/10/2026):
// User > Profile and Preferences; Workspace admin > Appearance (Workspace Name) and Notifications (notification destinations).
// Pure renderers; src/actions/settings-real.js owns the data.
import {esc} from '../core/utils.js';
import {personLabel} from '../services/people.js';
import {tessCube} from '../core/brand.js';
import {skeleton} from '../shell/skeletons.js';
import {NOTIFICATION_CATEGORIES, notificationsOf, THEMES, TESS_REPLY_LANGUAGES, WORKSPACE_DATE_FORMATS, WORKSPACE_TIME_FORMATS, LABEL_COLORS, REVISION_TIMEFRAMES, THEME_COLORS, TITLE_ALIGNMENTS, GIT_URL_PERMISSIONS} from '../services/preferences-bodies.js';
import {DESTINATION_TYPES, typeLabel, errorText} from '../services/notifications-bodies.js';
import {hostMemory} from '../services/notifications-api.js';
import {sessionInfo} from '../core/session-info.js';
import {vendorOf} from '../services/serving-api.js';
import {mapRegionsSettings} from './map-regions-settings.js';
import {markingsSettings} from './markings-settings.js';
import {LIFECYCLE_TEXT as lt} from '../core/resource-lifecycle-strings.js';
import {checkpointsSettings} from './checkpoints-settings.js';
import {HOSTED_KINDS, hostedLabel} from '../services/tess-hosted-data-api.js';
import {TESS_VENDORS, vendorLabel, modelsOf, statusOf, STATUS_TEXT} from '../services/tess-model-api.js';
import {phrase, intlLocale, t as tr, locale, languages} from '../core/i18n.js';
import {setupKeyGroups, isOtpauth, otpauthQr} from '../services/mfa-bodies.js';
import {tessModels} from './settings-tess.js';
import {updateRow, updateDialog} from './settings-update.js';
import {SUPPORT_DAYS, SUPPORT_LEVELS} from '../services/support-access-api.js';

const OFF = ` disabled aria-disabled="true" title="${phrase`Not available in this installation yet`}"`;
export function row(label, description, control) {
  return `<div class="settings-cell-container"><div class="settings-cell"><div class="settings-label"><strong>${esc(label)}</strong><span>${esc(description)}</span></div><div class="settings-value">${control}</div></div></div>`;
}
export const select = (name, value, options, {label, disabled, extra = ''} = {}) => {
  const list = options.some(option => option.value === value) ? options : [{value, label: value}, ...options];
  return `<select class="settings-native" name="${esc(name)}" aria-label="${esc(label || name)}" data-in="srField" data-field="${esc(name)}" data-focus="sr-${esc(name)}"${disabled ? ' disabled' : ''}${extra}>${list.map(option => `<option value="${esc(option.value)}"${option.value === value ? ' selected' : ''}>${esc(option.label)}</option>`).join('')}</select>`;
};
export const failure = u => u.error ? `<p class="settings-error" role="alert">${esc(u.error)}</p>` : '';

// The heading under the title of a section (the reference product writes it under Profile and Preferences).
export const SUBTITLES = {get 'workspace-tess'() { return tr('tessAuto.subtitle'); }, profile: phrase('Manage your Datacube profile'), preferences: phrase('Manage your preferences'), get notifications() { return tr('settings.notify.subtitle'); }, developer: phrase('Manage your development settings')};

function profile() {
  const who = sessionInfo.get();
  const groups = who.groups.length ? who.groups.map(group => `<span class="settings-group">${esc(group)}</span>`).join('') : '<span class="identity-muted">—</span>';
  return `<section>${row(phrase('Display name'), phrase('Your display name'), esc(who.email || '—'))}${row(phrase('Groups'), phrase('Your group memberships'), `<span class="settings-groups">${groups}</span>`)}</section><section><h3>${esc(tr('mfa.title'))}</h3><p>${esc(tr('mfa.profileLead'))}</p><button type="button" class="btn settings-mfa" data-a="srMfaOpen" data-focus="sr-mfa">${esc(tr('mfa.manage'))}</button></section>`;
}

// the reference product shows Language and Interface theme here. The server also keeps time zone, date format and shortcuts; they are sent back unchanged.
function preferences(u) {
  const p = u.data, busy = u.busy;
  // Only ready languages appear; the display is what the screen is now using.
  return `<section><h3>${phrase`General`}</h3>${row(tr('settings.language'), tr('settings.languageHelp'), select('locale', locale(), languages(), {label: tr('settings.language'), disabled: busy}))}</section>`
    + `<section><h3>${esc(tr('settings.tessReplyHeading'))}</h3>${row(tr('settings.tessReplyLanguage'), tr('settings.tessReplyHelp'), select('tessReplyLanguage', p.tessReplyLanguage ?? 'auto', TESS_REPLY_LANGUAGES.map(value => ({value, label: tr(`settings.tessReply.${value}`)})), {label: tr('settings.tessReplyLanguage'), disabled: busy}))}</section>`
    + `<section><h3>${phrase`Appearance`}</h3>${row(phrase('Interface theme'), phrase('Select your interface scheme'), select('theme', p.theme, THEMES, {label: phrase('Interface theme'), disabled: busy}))}</section>${failure(u)}`;
}

// User > Notifications (SET-05): e-mails that the person himself receives. Only categories that the server actually sends enter; each key records on time.
function userNotifications(u) {
  const on = notificationsOf(u.data);
  const line = key => row(tr(`settings.notify.${key}`), tr(`settings.notify.${key}Help`), switchOn(on[key], 'srNotifySwitch', u.busy, tr(`settings.notify.${key}`), `sr-notify-${key}`).replace('data-a="srNotifySwitch"', `data-a="srNotifySwitch" data-field="${key}"`));
  return `<section><h3>${esc(tr('settings.notify.heading'))}</h3>${NOTIFICATION_CATEGORIES.map(line).join('')}</section>${failure(u)}`;
}

// Workspace admin > Appearance: name, label, the date and time formats and the workspace theme have a backend; Plotly and the Tess homepage stay off.
const pencil = '<svg viewBox="0 0 16 16" width="16" height="16" fill="none" aria-hidden="true"><path fill="currentColor" fill-rule="evenodd" d="M11.014.99a2.1 2.1 0 0 1 2.97 0l1.026 1.026a2.1 2.1 0 0 1 0 2.97l-8.5 8.5a.75.75 0 0 1-.34.196l-4 1a.75.75 0 0 1-.91-.91l1-4a.75.75 0 0 1 .196-.34zm1.91 1.06a.6.6 0 0 0-.85 0L10.5 3.626 12.374 5.5l1.576-1.575a.6.6 0 0 0 0-.85zM11.314 6.56 9.44 4.686 3.19 10.936l-.55 2.424 2.424-.55z" clip-rule="evenodd"/></svg>';
// Date format and Time format are valid for the dates of all screens (core/date-format.js); 'locale' is the language format of each person.
const formatOptions = list => list.map(value => ({value, label: value === 'locale' ? tr('settings.formatBrowser') : value}));
const wsSelect = (field, value, options, label, busy) => `<select class="settings-native" aria-label="${esc(label)}" data-in="srWsField" data-field="${esc(field)}" data-focus="sr-ws-${esc(field)}"${busy ? ' disabled' : ''}>${options.map(option => `<option value="${esc(option.value)}"${option.value === value ? ' selected' : ''}>${esc(option.label)}</option>`).join('')}</select>`;
export const workspaceTag = label => `<span class="workspace-tag" data-color="${esc(label.color)}">${esc(label.text)}</span>`;
function labelEditor(u) {
  const d = u.labelDraft || {text: '', color: 'default'}, busy = u.busy ? ' disabled' : '';
  const colors = LABEL_COLORS.map(color => `<option value="${color}"${color === d.color ? ' selected' : ''}>${esc(tr('settings.color.' + color))}</option>`).join('');
  return `<form class="settings-name-edit" data-submit="srLabelSave"><input name="text" aria-label="${esc(tr('settings.labelText'))}" placeholder="${esc(tr('settings.labelPlaceholder'))}" value="${esc(d.text)}" maxlength="40" data-in="srLabelDraft" data-field="text" data-focus="sr-label"${busy}><select class="settings-native" name="color" aria-label="${esc(tr('settings.labelColor'))}" data-in="srLabelDraft" data-field="color"${busy}>${colors}</select>`
    + `<button type="submit" class="btn primary"${busy}>${esc(tr('settings.save'))}</button><button type="button" class="btn" data-a="srLabelCancel"${busy}>${esc(tr('settings.cancel'))}</button></form><p class="settings-lead">${esc(tr('settings.labelHint'))}</p>`;
}
// Workspace theme (SET-09): Add when there is none; with one, its palette, Edit and Remove. Dashboards use it (pages/dashboard-editor.js).
const swatch = color => `<span class="settings-theme-swatch" style="background:${esc(color)}" title="${esc(color)}"></span>`;
function themeValue(theme, busy) {
  const off = busy ? ' disabled' : '';
  if (!theme) return `<span class="settings-nc"><span class="settings-nc-text">${esc(tr('settings.themeNone'))}</span><button type="button" class="btn" data-a="srThemeEdit" data-focus="sr-theme-edit"${off}>${esc(tr('settings.themeAdd'))}</button></span>`;
  const colors = [...THEME_COLORS.map(field => theme[field]).filter(Boolean), ...theme.categoricalColors].slice(0, 12).map(swatch).join('');
  return `<span class="settings-nc"><span class="settings-nc-text">${esc(tr('settings.themeSet'))}</span><span class="settings-theme-swatches">${colors}</span><button type="button" class="btn" data-a="srThemeEdit" data-focus="sr-theme-edit"${off}>${esc(tr('settings.themeEdit'))}</button><button type="button" class="btn" data-a="srThemeRemove" data-focus="sr-theme-remove"${off}>${esc(tr('settings.themeRemove'))}</button></span>`;
}
function appearance(u) {
  const w = u.data;
  const nameValue = u.editName
    ? `<form class="settings-name-edit" data-submit="srNameSave"><input name="name" aria-label="${phrase`Workspace Name`}" value="${esc(u.nameDraft ?? w.name)}" maxlength="200" required data-in="srNameDraft" data-focus="sr-name"${u.busy ? ' disabled' : ''}><button type="submit" class="btn primary"${u.busy ? ' disabled' : ''}>${phrase`Save`}</button><button type="button" class="btn" data-a="srNameCancel"${u.busy ? ' disabled' : ''}>${phrase`Cancel`}</button></form>`
    : `<span class="settings-name-view">${esc(w.name)}<button type="button" class="icon-btn" data-a="srNameEdit" data-focus="sr-name-edit" aria-label="${phrase`Edit Workspace Name`}">${pencil}</button></span>`;
  const labelValue = u.editLabel ? labelEditor(u)
    : `<span class="settings-name-view">${w.label ? workspaceTag(w.label) : `<span class="identity-muted">${phrase`No label set`}</span>`}<button type="button" class="icon-btn" aria-label="${phrase`Edit Workspace Label`}" data-a="srLabelEdit" data-focus="sr-label-edit"${u.busy ? ' disabled' : ''}>${pencil}</button></span>`;
  return `<section><h3>SQL</h3>${row(tr('settings.plotlyRow'), tr('settings.plotlyRowHelp'), switchOn(w.plotlyToolbar !== false, 'srPlotlySwitch', u.busy, tr('settings.plotlyRow'), 'sr-plotly-switch'))}${row(phrase('Date format'), phrase('Date format used in query visualizations'), wsSelect('dateFormat', w.dateFormat, formatOptions(WORKSPACE_DATE_FORMATS), phrase('Date format'), u.busy))}${row(phrase('Time format'), phrase('Time format used in query visualizations'), wsSelect('timeFormat', w.timeFormat, formatOptions(WORKSPACE_TIME_FORMATS), phrase('Time format'), u.busy))}</section>`
    + `<section><h3>AI / BI</h3>${row(tr('settings.themeRow'), tr('settings.themeRowHelp'), themeValue(w.dashboardTheme, u.busy))}</section>`
    + `<section><h3>${phrase`Tess`}</h3>${row(phrase('Tess homepage'), phrase('Customize the appearance of the Tess homepage'), `<button type="button" class="btn"${OFF}>${phrase`Edit`}</button>`)}</section>`
    + `<section><h3>${phrase`Workspace`}</h3>${row(phrase('Workspace Name'), phrase('Human readable name for your workspace'), nameValue)}${row(phrase('Workspace Label'), phrase('Custom label and color displayed alongside the workspace name'), labelValue)}</section>${failure(u)}`;
}

// Workspace admin > Advanced > Other > Tess (the reference product: "Partner-powered AI features"). The admin turns Tess on or off and picks only the
// provider, the model and the provider key; the key is never shown again. Test connection calls POST /v1/providers/{id}/test.
export const switchOn = (on, action, busy, label = 'Tess', focus = 'sr-tess-switch', states = {on:phrase('On'),off:phrase('Off')}) => `<span class="settings-switch-wrap"><span class="settings-switch-state">${esc(states[on?'on':'off'])}</span><button type="button" class="settings-switch" role="switch" aria-label="${esc(label)}" aria-checked="${on}" data-a="${action}" data-focus="${focus}"${busy ? ' disabled' : ''}><span class="settings-switch-handle"></span></button></span>`;
// Ideas Portal and Help Center (SET-19): the key asks for confirmation before recording, as in the reference.
const portalSwitch = (w, field, busy) => { const on = field === 'enforceUnityGateway' ? w[field] === true : w[field] !== false, label = tr(`settings.${field}Row`); return `<span class="settings-switch-wrap"><span class="settings-switch-state">${on ? phrase('On') : phrase('Off')}</span><button type="button" class="settings-switch" role="switch" aria-label="${esc(label)}" aria-checked="${on}" data-a="srPortalAsk" data-field="${field}" data-focus="sr-${field}-switch"${busy ? ' disabled' : ''}><span class="settings-switch-handle"></span></button></span>`; };
const testNote = t => t.test?.state === 'ok' ? `<span class="identity-status on tess-reveal" role="status">${esc(t.test.text)}</span>` : t.test?.state === 'failed' ? `<span class="settings-error" role="alert">${esc(t.test.text)}</span>` : '';
function testButton(t, cur, status, u) {
  const running = t.test?.state === 'running', ready = status === 'ready' && !!cur.provider && !t.changeKey;
  const why = ready ? '' : ` title="${phrase`Save the model and the key, and turn Tess on, to test the connection`}"`;
  return `<button type="button" class="btn" data-a="srTessTest"${running || u.busy || !ready ? ' disabled' : ''}${why}>${running ? tessCube('think', 'tess-inline-cube') : ''}${running ? phrase('Testing…') : phrase('Test connection')}</button>`;
}
// Below the model: the company data Tess may not send to the cloud model (a table like the notification destinations).
function hostedData(u) {
  const h = u.tess.hosted; if (!h) return '';
  const p = h.policy, busy = u.busy ? ' disabled' : '', off = !p ? ' disabled' : busy, memory = h.kind === 'memory';
  const rows = h.blocked.map((item, i) => `<tr><td>${esc(HOSTED_KINDS[item.kind])}</td><td>${item.kind === 'memory' ? `<span class="identity-muted">${phrase`All Tess memory`}</span>` : `<strong>${esc(hostedLabel(item))}</strong>`}</td><td class="identity-actions"><button type="button" class="btn" data-a="srHostedRemove" data-i="${i}"${off}>${phrase`Remove`}</button></td></tr>`).join('');
  const changed = p && p.version > 0 && p.updatedAt ? `<p class="settings-lead">${phrase`Last changed: ${esc(personLabel(p.updatedBy))} on ${esc(when(p.updatedAt))}`}</p>` : '';
  const add = `<select class="settings-native" aria-label="${phrase`Kind`}" data-in="srHostedField" data-field="kind"${off}>${Object.entries(HOSTED_KINDS).map(([value, label]) => `<option value="${value}"${value === h.kind ? ' selected' : ''}>${label}</option>`).join('')}</select>`
    + (memory ? '' : `<input class="settings-native" aria-label="${phrase`Identifier`}" placeholder="${h.kind === 'dataset' ? phrase('Dataset id') : phrase('Object type, for example Order')}" maxlength="256" autocomplete="off" spellcheck="false" value="${esc(h.id)}" data-in="srHostedField" data-field="id" data-focus="sr-hosted-id"${off}>`)
    + `<button type="button" class="btn" data-a="srHostedAdd" data-focus="sr-hosted-add"${off}>${phrase`Block`}</button>`;
  const err = h.error ? `<p class="settings-error" role="alert">${esc(h.error)}</p>` : '';
  const master = row(phrase('Let Tess send company data to the cloud model'), phrase('On: Tess sends the configured model the data the person can see. Off: objects, links, queries and memory never leave.'), switchOn(h.allow, 'srHostedAllow', u.busy || !p, phrase('Let Tess send company data to the cloud model'), 'sr-hosted-allow'));
  const saveRow = `<div class="identity-toolbar"><button type="button" class="btn primary" data-a="srHostedSave" data-focus="sr-hosted-save"${off}>${u.busy ? phrase('Saving…') : phrase('Save')}</button></div>`;
  if (!h.allow) return `<h4>${phrase`Data sent to the cloud model`}</h4>${changed}${err}${master}${saveRow}`;
  return `<h4>${phrase`Data sent to the cloud model`}</h4><p class="settings-lead">${phrase`By default Tess sends to the configured model the data the person can see. Block here what must not leave.`}</p>${changed}${err}${master}`
    + `<div class="identity-toolbar">${add}<button type="button" class="btn primary" data-a="srHostedSave" data-focus="sr-hosted-save"${off}>${u.busy ? phrase('Saving…') : phrase('Save')}</button></div>`
    + `<div class="identity-table-wrap"><table class="identity-table"><thead><tr><th>${phrase`Type`}</th><th>${phrase`Identifier`}</th><th><span class="sr-only">${phrase`Actions`}</span></th></tr></thead><tbody>${rows || `<tr><td colspan="3" class="identity-empty">${phrase`Nothing is blocked. Tess may send everything the person can see.`}</td></tr>`}</tbody></table></div>`;
}
function tessConfig(u) {
  const t = u.tess, f = t.form, cur = t.current, busy = u.busy ? ' disabled' : '';
  const hasKey = !!cur.provider?.credential && !t.changeKey && vendorOf(cur.provider) === f.vendor;
  const key = hasKey
    ? `<span class="settings-name-view"><span>••••••••</span><button type="button" class="btn" data-a="srTessChangeKey"${busy}>${phrase`Change key`}</button></span>`
    : `<input type="password" class="settings-native" aria-label="${phrase`API key`}" placeholder="${phrase`Paste the API key`}" autocomplete="off" spellcheck="false" maxlength="4096" data-in="srTessField" data-field="apiKey" data-focus="sr-tess-key"${busy}>`;
  const vendors = TESS_VENDORS.map(v => ({value: v, label: vendorLabel(v)}));
  const status = statusOf(cur), tone = status === 'ready' ? 'on' : status === 'none' ? '' : 'off';
  const note = status === 'other' ? `<p class="settings-warning" role="status">${phrase`The model Tess uses now was set outside these settings. Saving here replaces it.`}</p>` : '';
  return `${note}${row(phrase('Provider'), phrase('The company that hosts the model'), `<select class="settings-native" aria-label="${phrase`Provider`}" data-in="srTessField" data-field="vendor"${busy}>${vendors.map(o => `<option value="${esc(o.value)}"${o.value === f.vendor ? ' selected' : ''}>${esc(o.label)}</option>`).join('')}</select>`)}`
    + row(phrase('Model'), phrase('The model name at the provider'), `<input class="settings-native" list="sr-tess-models" aria-label="${phrase`Model`}" maxlength="256" value="${esc(f.model)}" data-in="srTessField" data-field="model" data-focus="sr-tess-model"${busy}><datalist id="sr-tess-models">${modelsOf(f.vendor).map(m => `<option value="${esc(m)}"></option>`).join('')}</datalist>`)
    + row(phrase('API key'), hasKey ? phrase('Saved. It is never shown again; change it to replace it.') : phrase('Stored in the secrets vault and never shown again'), key)
    + row(phrase('Status'), phrase('Whether Tess has a model to use'), `<span class="settings-nc"><span class="identity-status ${tone}">${esc(STATUS_TEXT[status])}</span>${testButton(t, cur, status, u)}</span>${testNote(t)}`)
    + `<div class="settings-cell-container"><div class="settings-cell"><div class="settings-label"></div><div class="settings-value"><button type="button" class="btn primary" data-a="srTessSave" data-focus="sr-tess-save"${busy}>${u.busy ? phrase('Saving…') : phrase('Save')}</button></div></div></div>` + hostedData(u);
}
// Workspace admin > Tess: General (the switch, the provider, the model and the key) and Models (Auto, allowed models, cost tier, fallback).
function tessPage(u) {
  const t = u.tess, tab = u.tessTab === 'models' ? 'models' : 'general', host = u.warning ? `<p class="settings-warning" role="alert">${esc(u.warning)}</p>` : '';
  const tabs = `<nav class="dx-tabs" role="tablist" aria-label="${phrase`Tess`}">${['general', 'models'].map(id => `<button type="button" role="tab" class="${id === tab ? 'on' : ''}" aria-selected="${id === tab}" data-a="srTessTab" data-value="${id}">${esc(tr(id === 'general' ? 'tessAuto.tabGeneral' : 'tessAuto.tabModels'))}</button>`).join('')}</nav>`;
  if (tab === 'models') return `${tabs}${tessModels(u)}`;
  const account = row(tr('tessAccount.title'), tr(t.accountConnected ? 'tessAccount.connected' : 'tessAccount.help'),
    `<button type="button" class="btn primary" data-a="srTessAccountConnect">${esc(tr(t.accountConnected ? 'tessAccount.reconnect' : 'tessAccount.connect'))}</button>`
    + (t.accountConnected ? ` <button type="button" class="btn" data-a="srTessAccountDisconnect">${esc(tr('tessAccount.disconnect'))}</button>` : ''));
  return `${tabs}${account}${row(tr('tessAccount.manual'), tr('tessAccount.manualHelp'), switchOn(t.on, 'srTessSwitch', u.busy || !sessionInfo.isAdmin()))}${t.on ? tessConfig(u) : ''}${host}${u.warning ? '' : failure(u)}`;
}
// The rows of the reference page (read in the real workspace on 24/10/2026). Personal Access Tokens, the purge of workspace storage,
// the default catalog and the verbose audit logs are saved on the server (DAT-272); the others stay visible and off until they have a backend.
const offSelect = (label, value) => `<select class="settings-native" aria-label="${esc(label)}"${OFF}><option>${esc(value)}</option></select>`;
const offSave = (label, control) => `<span class="settings-nc">${control}<button type="button" class="btn"${OFF} aria-label="${phrase`Save ${esc(label)}`}">${phrase`Save`}</button></span>`;
// The Filter field keeps the rows whose name or description has the text, and the sections that still have a row.
const matches = (u, label, description) => { const q = (u.filter || '').trim().toLowerCase(); return !q || `${label} ${description}`.toLowerCase().includes(q); };
const section = (title, rows) => { const body = rows.filter(Boolean).join(''); return body ? `<section><h3>${esc(title)}</h3>${body}</section>` : ''; };
// Workspace access for Datacube personnel (SET-12): Off by default; on shows who has access and until when. The switch opens a dialog.
const supportDate = value => new Date(value).toLocaleString(intlLocale(), {dateStyle: 'medium', timeStyle: 'short'});
function supportControl(u) {
  const a = u.support;
  const label = tr('supportAccess.row');
  if (!a) return `<span class="settings-nc">${switchOn(false, 'srSupportAsk', true, label, 'sr-support-switch')}${u.supportError ? `<span class="settings-error" role="alert">${esc(u.supportError)}</span>` : ''}</span>`;
  const info = a.enabled ? `<span class="settings-hint" role="status">${esc(tr('supportAccess.until', {date: supportDate(a.expiresAt), email: a.email, level: tr(a.workspaceAdmin ? 'supportAccess.levelAdmin' : 'supportAccess.levelRead'), pending: a.registered ? '' : tr('supportAccess.notSignedUp')}))}</span>` : '';
  return `<span class="settings-nc">${switchOn(a.enabled, 'srSupportAsk', u.busy || !sessionInfo.isAdmin(), label, 'sr-support-switch')}${info}</span>`;
}
function advanced(u) {
  const w = u.ws, busy = u.busy ? ' disabled' : '';
  const cell = (label, description, control) => matches(u, label, description) ? row(label, description, control) : '';
  const host = u.warning ? `<p class="settings-warning" role="alert">${esc(u.warning)}</p>` : '';
  const filter = `<input type="search" class="settings-native settings-filter" placeholder="${phrase`Filter`}" aria-label="${phrase`Filter`}" value="${esc(u.filter || '')}" autocomplete="off" data-in="srFilter" data-focus="sr-filter">`;
  const storage = section(phrase('Storage'), [
    cell(phrase('Permanently purge workspace storage'), '', `<button type="button" class="btn" data-a="srPurgeAsk" data-target="workspace_storage" data-focus="sr-purge-storage"${busy}>${phrase`Purge`}</button>`),
    cell(phrase('Permanently purge all revision history'), phrase('This action purges revision history saved before the selected timeframe for all notebooks in the workspace. Once purged, revision history is not recoverable.'), `<span class="settings-nc"><select class="settings-native" aria-label="${esc(tr('settings.revisionTimeframe'))}" data-in="srRevisionTimeframe" data-focus="sr-revision-timeframe"${busy}>${REVISION_TIMEFRAMES.map(value => `<option value="${value}"${value === (u.revisionTimeframe || '24h') ? ' selected' : ''}>${esc(tr('settings.timeframe.' + value))}</option>`).join('')}</select><button type="button" class="btn" data-a="srPurgeAsk" data-target="revision_history" data-focus="sr-purge-revisions"${busy}>${esc(tr('settings.purgeAction'))}</button></span>`),
    cell(tr('settings.clusterLogsRow'), tr('settings.clusterLogsRowHelp'), `<button type="button" class="btn" data-a="srPurgeAsk" data-target="cluster_logs" data-focus="sr-purge-logs"${busy}>${esc(tr('settings.purgeAction'))}</button>`),
    cell(phrase('Auto-Enable Deletion Vectors'), '', offSave(phrase('Auto-Enable Deletion Vectors'), offSelect(phrase('Auto-Enable Deletion Vectors'), phrase('Default (All new tables)'))))]);
  const external = section(phrase('External integrations'), [
    cell(tr('settings.ideasPortalRow'), tr('settings.ideasPortalRowHelp'), portalSwitch(w, 'ideasPortal', u.busy)),
    cell(tr('settings.helpCenterRow'), tr('settings.helpCenterRowHelp'), portalSwitch(w, 'helpCenter', u.busy))]);
  const catalog = `<form class="settings-nc" data-submit="srCatalogSave"><input class="settings-native" name="defaultCatalog" aria-label="${phrase`Default catalog for the workspace`}" value="${esc(u.catalogDraft ?? w.defaultCatalog)}" maxlength="63" required autocomplete="off" spellcheck="false" data-in="srCatalogDraft" data-focus="sr-catalog"${busy}><button type="submit" class="btn" aria-label="${phrase`Save Default catalog`}"${busy}>${esc(tr('settings.save'))}</button></form>`;
  const other = section(phrase('Other'), [
    cell(phrase('Default catalog for the workspace'), '', catalog),
    cell(phrase('Tess'), tr('tessAuto.advancedHint'), `<a class="btn" href="#/settings?section=workspace-tess">${esc(tr('tessAuto.open'))}</a>`),
    cell(tr('supportAccess.row'), tr('supportAccess.help'), supportControl(u)),
    cell('Datacube Autologging', phrase('Automatically log supported scikit-learn training from interactive notebooks using the Datacube ML runtime to Experiments.'), optionSwitch(u,'mlAutologging','srAutologgingSwitch','sr-autologging','Datacube Autologging')),
    cell(tr('settings.enforceUnityGatewayRow'), tr('settings.enforceUnityGatewayRowHelp'), portalSwitch(w, 'enforceUnityGateway', u.busy))]);
  // The installed version comes first, only for the admin of the installation (DAT-331).
  const version = updateRow(u.update), datacube = version ? section(phrase('Datacube'), [cell(version.label, version.help, version.control)]) : '';
  const body = datacube + storage + external + other;
  return `${filter}${body || `<p class="identity-empty">${esc(tr('settings.filterEmpty'))}</p>`}${host}${u.warning ? '' : failure(u)}`;
}

// Workspace admin > Security (SET-01): the controls that already live on the server, shown here only (not in Advanced), as in the reference product.
// Personal access tokens, restricted sharing and verbose audit logs are the same fields of /v1/workspace-settings; MFA stays in Profile.
function security(u) {
  const w = u.ws, busy = u.busy ? ' disabled' : '';
  const perms = w.tokenUsers.includes('users') ? tr('settings.tokenPermsAll') : tr('settings.tokenPermsCount', {count: w.tokenUsers.length});
  const access = [
    row(phrase('Personal Access Tokens'), phrase('Enabling tokens allows users to use personal access tokens to access the Datacube REST API.'), `<span class="settings-nc">${switchOn(w.tokensEnabled, 'srTokensSwitch', u.busy, phrase('Personal Access Tokens'), 'sr-tokens-switch')}<button type="button" class="btn" data-a="srTokenPerms" data-focus="sr-token-perms" title="${esc(perms)}"${busy}>${phrase`Permission Settings`}</button></span>`),
    row(phrase('Restrict sharing when assuming role'), phrase('Select the groups that will not be able to manage permissions or grant access to objects in this workspace when assumed as roles. Users and service principals who are members of these groups are not restricted when acting as themselves.'), `<span class="settings-name-view">${esc(tr('settings.restrictCount', {count: (w.restrictSharingGroups || []).length}))}<button type="button" class="icon-btn" aria-label="${phrase`Edit groups`}" data-a="srRestrictGroups" data-focus="sr-restrict-groups"${busy}>${pencil}</button></span>`)];
  const auth = [
    row(phrase('Multi-factor authentication'), phrase('Each person sets up and manages their own second factor in Profile.'), `<a class="btn" href="#/settings?section=profile">${phrase`Open Profile`}</a>`),
    row(phrase('Personal access token lifetime'), phrase('Maximum lifetime of a new personal access token.'), offSave(phrase('Personal access token lifetime'), offSelect(phrase('Personal access token lifetime'), phrase('No limit')))),
    row(phrase('Cluster, pool and job access control'), phrase('Control who can see and manage compute and jobs they do not own.'), switchOff(phrase('Cluster, pool and job access control')))];
  const network = [row(phrase('IP access lists'), phrase('Allow connections to the API and the web app only from approved addresses.'), switchOff(phrase('IP access lists')))];
  const audit = [row(phrase('Verbose Audit Logs'), phrase('Enable or disable verbose audit logs.'), switchOn(w.verboseAudit, 'srVerboseSwitch', u.busy, phrase('Verbose Audit Logs'), 'sr-verbose-switch'))];
  return section(phrase('Access control'), access) + section(phrase('Authentication'), auth) + section(phrase('Network'), network) + section(phrase('Auditing'), audit) + failure(u);
}

// Workspace admin > Compute (SET-02): the query limits are workspace settings on the server; warehouses and pools are managed on the Compute page.
const switchOff = label => `<span class="settings-switch-wrap"><span class="settings-switch-state">${phrase`Off`}</span><button type="button" class="settings-switch" role="switch" aria-label="${esc(label)}" aria-checked="false"${OFF}><span class="settings-switch-handle"></span></button></span>`;
function compute(u) {
  const w = u.ws, busy = u.busy ? ' disabled' : '', limits = w.queryLimits || {};
  const field = (label, name, value, max) => `<input class="settings-native" type="number" name="${name}" aria-label="${esc(label)}" value="${esc(String(value ?? ''))}" min="1" max="${max}" step="1" required${busy}>`;
  const form = `<form class="settings-nc settings-nc-limits" data-submit="srLimitsSave">${field(phrase('Query timeout in seconds'), 'timeoutSeconds', limits.timeoutSeconds, 3600)}${field(phrase('Maximum rows returned'), 'maxRows', limits.maxRows, 1000000)}<button type="submit" class="btn" aria-label="${phrase`Save query limits`}" data-focus="sr-limits"${busy}>${esc(tr('settings.save'))}</button></form>`;
  const manage = (label, tab) => `<a class="btn" href="#/compute?tab=${tab}">${esc(label)}</a>`;
  return section(phrase('Query limits'), [row(phrase('Query timeout and row limit'), phrase('Seconds (1 to 3600) and rows (1 to 1,000,000) a query may use in this workspace.'), form)])
    + section(phrase('Compute resources'), [
      row('SQL warehouses', phrase('Create, edit and stop the SQL warehouses of this workspace.'), manage(phrase('Manage'), 'sql-warehouses')),
      row(phrase('Serverless compute'), phrase('See the serverless pools that run queries and notebooks.'), manage(phrase('Manage'), 'serverless')),
      row(phrase('Default SQL warehouse'), phrase('The warehouse new queries start on.'), offSelect(phrase('Default SQL warehouse'), phrase('Automatic')))])
    + section(phrase('Policies'), [
      row(phrase('Compute policies'), phrase('Rules that limit the size and settings of new compute.'), offSave(phrase('Compute policies'), offSelect(phrase('Compute policies'), phrase('Unrestricted')))),
      row(phrase('Default auto stop'), phrase('Minutes of inactivity before a new warehouse stops.'), offSave(phrase('Default auto stop'), offSelect(phrase('Default auto stop'), '10 minutes')))])
    + failure(u);
}

// Workspace admin > Notifications: the overview (Manage opens the destinations), then the destinations list.
const when = value => value ? new Date(value).toLocaleString(intlLocale()) : '—';
function testCell(u, item) {
  const t = u.tests?.[item.id];
  if (!t) return '';
  if (t.state === 'delivered') return `<span class="identity-status on">${phrase`Test delivered`}</span>`;
  if (t.state === 'failed') return `<span class="identity-status off" role="alert">${phrase`Test failed`}</span>`;
  return `<span class="identity-muted">${phrase`Sending test…`}</span>`;
}
function destinationNotice(u) {
  const failed = Object.entries(u.tests || {}).filter(([, t]) => t.state === 'failed');
  return failed.map(([id, t]) => `<p class="${t.code === 'destination_denied' ? 'settings-warning' : 'settings-error'}" role="alert">${esc(errorText(t.code, hostMemory.get(id)))}</p>`).join('');
}
const href = (view = '') => '#/settings?section=workspace-notifications' + (view ? '&view=' + view : '');
// "Enable default email destinations for access requests in UC" is the sendToOwners of the metastore (DAT-272); without permission the key is stopped.
function accessRequestsSwitch(u) {
  const a = u.accessRequests || {state: 'loading'}, label = phrase('Enable default email destinations for access requests in UC');
  if (a.state !== 'ready') {
    const note = a.state === 'denied' ? `<span class="identity-muted">${esc(tr('settings.accessRequestsDenied'))}</span>` : a.state === 'error' ? `<span class="settings-error" role="alert">${esc(a.error)}</span>` : '';
    return `<span class="settings-nc">${switchOn(false, 'srAccessRequestsSwitch', true, label, 'sr-access-requests')}${note}</span>`;
  }
  return switchOn(a.value.sendToOwners, 'srAccessRequestsSwitch', a.busy, label, 'sr-access-requests') + (a.error ? `<span class="settings-error" role="alert">${esc(a.error)}</span>` : '');
}
// e-mail keys that are workspace (DAT-272) options: "Enable dashboard email subscriptions" (SET-25: offline, no one signs a dashboard
// by e-mail and e-mail subscriptions are paused) and "Model registry email notifications" (SET-26: turned on, the owner of
// template gets a e-mail when someone else registers a new version). Stops until the configuration loads.
function optionSwitch(u, key, action, focus, label) {
  const w = u.ws;
  if (!w) return `<span class="settings-nc">${switchOn(false, action, true, label, focus)}${u.wsState === 'error' ? `<span class="settings-error" role="alert">${esc(u.wsError)}</span>` : ''}</span>`;
  return switchOn(w[key], action, u.busy, label, focus);
}
// Operational emails (DAT-248, SET-28): List saved in workspace; Add options opens the field, x removes. Still no system warning that you use it.
function operationalEmails(u) {
  const w = u.ws, busy = !w || u.busy ? ' disabled' : '', list = w?.operationalEmails || [];
  const items = list.map(email => `<li class="settings-name-view"><span>${esc(email)}</span><button type="button" class="icon-btn" aria-label="${esc(tr('settings.opEmailRemove', {email}))}" data-a="srOpEmailRemove" data-email="${esc(email)}"${busy}>&times;</button></li>`).join('');
  const add = u.addOpEmail
    ? `<form class="settings-nc" data-submit="srOpEmailSave"><input class="settings-native" type="email" name="email" aria-label="${esc(tr('settings.opEmail'))}" value="${esc(u.opEmailDraft ?? '')}" placeholder="${esc(tr('settings.opEmailPlaceholder'))}" autocomplete="off" spellcheck="false" data-in="srOpEmailDraft" data-focus="sr-op-email"${busy}><button type="submit" class="btn primary"${busy}>${esc(tr('settings.opEmailAdd'))}</button><button type="button" class="btn" data-a="srOpEmailCancel"${busy}>${esc(tr('settings.cancel'))}</button></form>`
    : `<button type="button" class="btn" data-a="srOpEmailStart" data-focus="sr-op-email-add"${busy}>${phrase`Add`}</button>`;
  return `<span class="settings-nc">${list.length ? `<ul class="settings-nc">${items}</ul>` : ''}${add}</span>`;
}
function notificationsOverview(u) {
  return `<section>${row(phrase('Notification destinations'), phrase('Available when adding notifications to alerts and jobs (job run events, etc.)'), `<a class="btn" href="${href('destinations')}" data-focus="sr-dest-manage">${phrase`Manage`}</a>`)}</section>`
    + `<section><h3>${phrase`Email`}</h3>${row(phrase('Enable dashboard email subscriptions'), '', optionSwitch(u, 'dashboardEmailSubscriptions', 'srDashboardEmailsSwitch', 'sr-dashboard-emails', phrase('Enable dashboard email subscriptions')))}${row(phrase('Model registry email notifications'), '', optionSwitch(u, 'modelRegistryEmails', 'srModelEmailsSwitch', 'sr-model-emails', phrase('Model registry email notifications')))}${row(phrase('Enable default email destinations for access requests in UC'), '', accessRequestsSwitch(u))}${row(phrase('Operational emails'), phrase('Specify who will receive operational emails for this workspace.'), operationalEmails(u))}</section>${failure(u)}`;
}
function destinations(u) {
  const q = (u.query || '').trim().toLowerCase(), items = u.data.filter(item => !q || item.name.toLowerCase().includes(q));
  const rows = items.map(item => `<tr><td><strong>${esc(item.name)}</strong> <span class="identity-muted">${esc(typeLabel(item.type))}</span></td><td>${esc(when(item.updatedAt))}</td><td>${testCell(u, item)}</td><td class="identity-actions"><button type="button" class="btn" data-a="srDestTest" data-id="${esc(item.id)}"${u.busy ? ' disabled' : ''}>${phrase`Send test`}</button><button type="button" class="btn" data-a="ishareOpenItem" data-kind="notification_destination" data-id="${esc(item.id)}" data-name="${esc(item.name)}">${phrase`Permissions`}</button><button type="button" class="btn" data-a="srDestEdit" data-id="${esc(item.id)}">${phrase`Edit`}</button><button type="button" class="btn" data-a="srDestDeleteAsk" data-id="${esc(item.id)}">${phrase`Delete`}</button></td></tr>`).join('');
  return `<nav class="identity-crumbs" aria-label="${phrase`Breadcrumb`}"><a href="#/settings?section=workspace-appearance">${phrase`Workspace settings`}</a><span class="identity-crumb-sep">›</span><a href="${href()}">${phrase`Notifications`}</a><span class="identity-crumb-sep">›</span></nav><h2 class="settings-page-title">${phrase`Notification destinations`}</h2><p class="settings-lead">${phrase`Configure the destinations that will be available for your users when adding notifications to their jobs (job run events, etc)`}</p>`
    + `<div class="identity-toolbar"><label class="identity-filter"><span class="sr-only">${phrase`Filter destinations`}</span><input type="search" autocomplete="off" placeholder="${phrase`Filter destinations`}" value="${esc(u.query || '')}" data-in="srDestQuery" data-focus="sr-dest-filter"></label><button type="button" class="btn primary" data-a="srDestAdd" data-focus="sr-dest-add">${phrase`Add destination`}</button></div>${failure(u)}${destinationNotice(u)}`
    + `<div class="identity-table-wrap"><table class="identity-table"><thead><tr><th>${phrase`Name`}</th><th>${phrase`Last changed`}</th><th>${phrase`Test`}</th><th><span class="sr-only">${phrase`Actions`}</span></th></tr></thead><tbody>${rows || `<tr><td colspan="4" class="identity-empty">${q ? phrase('No destinations match this filter.') : phrase('This workspace has no notification destinations.')}</td></tr>`}</tbody></table></div>`;
}

// Workspace admin > Development (DAT-272, SET-03), as in the reference: "Git URL allow list permission" (select + Save) and "Git URL
// allow list" (comma-separated prefixes edited by pencil). The server applies the rule to Git folders and Git code that jobs seek.
function development(u) {
  const w = u.data, busy = u.busy ? ' disabled' : '', perm = u.gitPermDraft ?? w.gitUrlAllowlistPermission ?? 'disabled', list = w.gitUrlAllowlist || [];
  const permission = `<form class="settings-nc" data-submit="srGitPermSave"><select class="settings-native" name="gitUrlAllowlistPermission" aria-label="${esc(tr('settings.gitPermission'))}" data-in="srGitPermDraft" data-focus="sr-git-permission"${busy}>${GIT_URL_PERMISSIONS.map(value => `<option value="${value}"${value === perm ? ' selected' : ''}>${esc(tr('settings.gitPermission.' + value))}</option>`).join('')}</select><button type="submit" class="btn"${busy}>${esc(tr('settings.save'))}</button></form>`;
  const allowlist = u.editGitList
    ? `<form class="settings-nc" data-submit="srGitListSave"><input class="settings-native" name="gitUrlAllowlist" aria-label="${esc(tr('settings.gitAllowlist'))}" value="${esc(u.gitListDraft ?? list.join(', '))}" placeholder="${esc(tr('settings.gitAllowlistPlaceholder'))}" autocomplete="off" spellcheck="false" data-in="srGitListDraft" data-focus="sr-git-list"${busy}><button type="submit" class="btn primary"${busy}>${esc(tr('settings.save'))}</button><button type="button" class="btn" data-a="srGitListCancel"${busy}>${esc(tr('settings.cancel'))}</button></form>`
    : `<span class="settings-name-view">${list.length ? esc(list.join(', ')) : `<span class="identity-muted">${esc(tr('settings.gitAllowlistEmpty'))}</span>`}<button type="button" class="icon-btn" aria-label="${esc(tr('settings.gitAllowlistEdit'))}" data-a="srGitListEdit" data-focus="sr-git-list-edit"${busy}>${pencil}</button></span>`;
  return `<section><h3>${esc(tr('settings.gitSection'))}</h3>${row(tr('settings.gitPermission'), tr('settings.gitPermissionHelp'), permission)}${row(tr('settings.gitAllowlist'), tr('settings.gitAllowlistHelp'), allowlist)}</section>${failure(u)}`;
}

export function settingsRealContent(u) {
  if (u.section === 'profile') return profile();
  if (u.section === 'workspace-notifications' && u.view !== 'destinations') return notificationsOverview(u);
  if (u.status === 'loading' || u.status === 'idle') return skeleton(phrase('Loading settings'));
  if (u.status === 'error') return `<div class="settings-error" role="alert"><strong>${esc(u.title || phrase('Settings unavailable'))}</strong><p>${esc(u.error)}</p><button class="btn" data-a="srRetry">${phrase`Try again`}</button></div>`;
  if (u.section === 'preferences') return preferences(u);
  if (u.section === 'notifications') return userNotifications(u);
  if (u.section === 'workspace-appearance') return appearance(u);
  if (u.section === 'workspace-development') return development(u);
  if (u.section === 'workspace-maps') return mapRegionsSettings(u);
  if (u.section === 'workspace-markings') return markingsSettings(u);
  if (u.section === 'workspace-checkpoints') return checkpointsSettings(u);
  if (u.section === 'workspace-advanced') return advanced(u);
  if (u.section === 'workspace-security') return security(u);
  if (u.section === 'workspace-compute') return compute(u);
  if (u.section === 'workspace-tess') return tessPage(u);
  if (u.section === 'workspace-notifications') return destinations(u);
  return '';
}

const modal = (title, body, footer, submit) => `<div class="modal-wrap" data-modal-root><section class="modal identity-modal" role="dialog" aria-modal="true" aria-labelledby="sr-dialog-title"><header><h2 id="sr-dialog-title">${esc(title)}</h2><button type="button" class="icon-btn" data-a="closeOverlay" aria-label="${phrase`Close`}">×</button></header>${submit ? `<form data-submit="${submit}" autocomplete="off">` : '<div>'}${body}<footer>${footer}</footer>${submit ? '</form>' : '</div>'}</section></div>`;
const input = (label, name, d, {type = 'text', placeholder = '', extra = ''} = {}) => `<label class="form-field">${esc(label)}<input name="${name}" type="${type}" value="${type === 'password' ? '' : esc(d[name] ?? '')}" placeholder="${esc(placeholder)}" data-in="srDraft" autocomplete="off" spellcheck="false"${extra}${d.saving ? ' disabled' : ''}></label>`;
// "Create a new destination", as in the reference product: Type first, then Name, then what the type needs.
const ALL_TYPES = [['email', phrase('Email')], ['slack', 'Slack'], ['webhook', 'Webhook'], ['pagerduty', 'PagerDuty'], ['teams', 'Microsoft Teams']];
export function srDialog(o) {
  const busy = o.saving ? ' disabled' : '', error = o.error ? `<p class="${o.warning ? 'settings-warning' : 'settings-error'}" role="alert">${esc(o.error)}</p>` : '';
    if(o.kind==='deleteMarkingCategory')return modal(lt.categoryTitle,`<p>${esc(lt.categoryConfirm(o.name))}</p>${error}`,`<button type="button" class="btn" data-a="closeOverlay">${lt.cancel}</button><button type="button" class="btn primary" data-a="markingCategoryConfirm"${busy}>${lt.delete}</button>`);
    if (o.kind === 'destination') {
    const d = o.draft, supported = new Set(DESTINATION_TYPES.map(t => t.value));
    const fields = d.type === 'email'
      ? input(phrase('SMTP host'), 'host', d, {placeholder: 'smtp.example.com'}) + `<label class="form-field">${phrase`Port`}<select name="port" data-in="srDraft"${busy}>${[465, 443].map(port => `<option value="${port}"${Number(d.port) === port ? ' selected' : ''}>${port}</option>`).join('')}</select></label>` + input(phrase('User'), 'username', d) + input(phrase('Password'), 'password', d, {type: 'password'}) + input(phrase('From'), 'from', d, {type: 'email', placeholder: 'datacube@example.com'}) + input(phrase('Addresses'), 'recipients', d, {placeholder: 'user1@acme.com, user2@acme.com'})
      : d.type === 'webhook'
        ? `<p class="settings-info">${phrase`To improve security when interacting with external endpoints, Datacube recommends generating a new username and password for each configured destination.`}</p><label class="form-field">${phrase`Authentication mode`}<select name="auth" data-in="srDraftAuth"${busy}>${[['none', tr('settings.webhookNoAuth')], ['basic', tr('settings.webhookBasicAuth')]].map(([value, label]) => `<option value="${value}"${(d.auth || 'none') === value ? ' selected' : ''}>${esc(label)}</option>`).join('')}</select></label>` + input('URL', 'url', d, {type: 'url', placeholder: 'https://'})
          + (d.auth === 'basic' ? input(tr('settings.webhookUsername'), 'username', d, {extra: ' maxlength="254" required data-focus="sr-dest-username"'}) + input(tr('settings.webhookPassword'), 'password', d, {type: 'password', extra: ' maxlength="4096" required'}) : '')
        : d.type === 'teams' ? `<p class="settings-info">${esc(tr('settings.teamsHelp'))}</p>` + input(tr('settings.teamsUrl'), 'url', d, {type: 'url', placeholder: 'https://'})
        : d.type === 'pagerduty' ? `<p class="settings-info">${esc(tr('settings.pagerDutyHelp'))}</p>` + input(tr('settings.pagerDutyKey'), 'integrationKey', d, {extra: ' maxlength="32" required autocomplete="off"'})
        : input(phrase('Webhook URL'), 'url', d, {type: 'url', placeholder: 'https://hooks.slack.com/services/…'});
    const hint = o.mode === 'edit' ? `<p class="ingestion-help">${phrase`The saved settings are never shown. Enter the settings again to change them.`}</p>` : '';
    return modal(o.mode === 'edit' ? phrase('Edit destination') : phrase('Create a new destination'), `${hint}<label class="form-field">${phrase`Type`}<select name="type" data-in="srDraftType"${busy}${o.mode === 'edit' ? ' disabled' : ''}>${ALL_TYPES.map(([value, label]) => `<option value="${value}"${value === d.type ? ' selected' : ''}${supported.has(value) ? '' : ' disabled'}>${esc(label)}</option>`).join('')}</select></label>${input(phrase('Name'), 'name', d, {extra: ' maxlength="200" data-focus="sr-dest-name"'})}${fields}${error}`,
      `<button type="button" class="btn" data-a="closeOverlay">${phrase`Cancel`}</button><button type="submit" class="btn primary"${busy}>${o.saving ? phrase('Saving…') : o.mode === 'edit' ? phrase('Save') : phrase('Create')}</button>`, 'srDestSave');
  }
  // Settings › Workspace admin › Advanced › Workspace access for Datacube personnel (SET-12).
  if (o.kind === 'supportOn') {
    const d = o.draft, cancel = `<button type="button" class="btn" data-a="closeOverlay">${esc(tr('settings.cancel'))}</button>`;
    const days = `<label class="form-field">${esc(tr('supportAccess.duration'))}<select name="durationDays" data-in="srDraft"${busy}>${SUPPORT_DAYS.map(n => `<option value="${n}"${String(n) === String(d.durationDays) ? ' selected' : ''}>${esc(tr(n === 1 ? 'supportAccess.day' : 'supportAccess.days', {n}))}</option>`).join('')}</select></label>`;
    const level = `<label class="form-field">${esc(tr('supportAccess.level'))}<select name="level" data-in="srDraft"${busy}>${SUPPORT_LEVELS.map(l => `<option value="${l.value}"${l.value === d.level ? ' selected' : ''}>${esc(tr(l.value === 'admin' ? 'supportAccess.levelAdmin' : 'supportAccess.levelRead'))}</option>`).join('')}</select></label>`;
    return modal(tr('supportAccess.onTitle'), `<p class="settings-lead">${esc(tr('supportAccess.onLead'))}</p>${input(tr('supportAccess.email'), 'email', d, {type: 'email', placeholder: tr('supportAccess.emailHint'), extra: ' maxlength="254" required data-focus="sr-support-email"'})}${days}${level}${d.level === 'admin' ? `<p class="settings-warning" role="status">${esc(tr('supportAccess.adminWarning'))}</p>` : ''}${error}`,
      `${cancel}<button type="submit" class="btn primary"${busy}>${esc(tr(o.saving ? 'supportAccess.turningOn' : 'supportAccess.turnOn'))}</button>`, 'srSupportOn');
  }
  if (o.kind === 'supportOff') return modal(tr('supportAccess.offTitle'), `<p>${esc(tr('supportAccess.offText'))}</p>${error}`, `<button type="button" class="btn" data-a="closeOverlay">${esc(tr('settings.cancel'))}</button><button type="button" class="btn danger" data-a="srSupportOffConfirm" data-focus="sr-support-off-confirm"${busy}>${esc(tr(o.saving ? 'supportAccess.turningOff' : 'supportAccess.turnOff'))}</button>`);
  if (o.kind === 'supportLink') {
    const body = o.link ? `<p>${esc(tr('supportAccess.linkText', {email: o.email}))}</p><label class="form-field">${esc(tr('supportAccess.link'))}<input readonly value="${esc(o.link)}" aria-label="${esc(tr('supportAccess.link'))}" data-focus="sr-support-link" onfocus="this.select()"></label>` : `<p>${esc(tr('supportAccess.existing', {email: o.email}))}</p>`;
    return modal(tr('supportAccess.enabledTitle'), `${body}<p class="settings-lead">${esc(tr('supportAccess.enabledUntil', {date: supportDate(o.expiresAt)}))}</p>`, `<button type="button" class="btn primary" data-a="srSupportLinkDone" data-focus="sr-support-link-done">${esc(tr('supportAccess.done'))}</button>`);
  }
  // Settings › Workspace admin › Advanced (DAT-272).
  if (o.kind === 'update') {
    const d = updateDialog(o);
    return modal(d.title, `${d.body}${error}`, `<button type="button" class="btn" data-a="closeOverlay">${esc(tr('settings.cancel'))}</button><button type="button" class="btn primary" data-a="srUpdateConfirm" data-focus="sr-update-confirm"${busy}>${esc(d.action)}</button>`);
  }
  if (o.kind === 'purge') {
    const revisions = o.target === 'revision_history', logs = o.target === 'cluster_logs';
    const text = revisions ? tr('settings.revisionPurgeConfirm', {timeframe: tr('settings.timeframe.' + o.timeframe)}) : tr(logs ? 'settings.clusterLogsConfirm' : 'settings.purgeConfirm');
    return modal(tr(revisions ? 'settings.revisionPurgeTitle' : logs ? 'settings.clusterLogsTitle' : 'settings.purgeTitle'), `<p>${esc(text)}</p>${error}`, `<button type="button" class="btn" data-a="closeOverlay">${esc(tr('settings.cancel'))}</button><button type="button" class="btn danger" data-a="srPurgeConfirm" data-focus="sr-purge-confirm"${busy}>${esc(tr(o.saving ? 'settings.purging' : 'settings.purgeAction'))}</button>`);
  }
  // Ideas Portal and Help Center (SET-19): Confirm save the new key.
  if (o.kind === 'portal') {
    const name = tr(`settings.${o.field}Row`), next = o.on ? phrase('On') : phrase('Off');
    return modal(tr(o.on ? 'settings.portalOnTitle' : 'settings.portalOffTitle', {name}), `<p>${esc(tr(`settings.${o.field}${next}Text`))}</p>${error}`, `<button type="button" class="btn" data-a="closeOverlay">${esc(tr('settings.cancel'))}</button><button type="button" class="btn primary" data-a="srPortalConfirm" data-focus="sr-portal-confirm"${busy}>${esc(tr(o.saving ? 'settings.saving' : 'settings.confirm'))}</button>`);
  }
  // Workspace theme (SET-09): Empty colors are in the default; palette is the list of views colors.
  if (o.kind === 'dashboardTheme') {
    const d = o.draft, color = field => `<label class="form-field">${esc(tr('settings.theme.' + field))}<span class="settings-theme-field"><input name="${field}" value="${esc(d[field] ?? '')}" placeholder="${esc(tr('settings.themeDefault'))}" maxlength="7" pattern="#[0-9a-fA-F]{6}" autocomplete="off" spellcheck="false" data-in="srThemeDraft" data-field="${field}"${field === THEME_COLORS[0] ? ' data-focus="sr-theme-first"' : ''}${busy}>${d[field] && /^#[0-9a-fA-F]{6}$/.test(d[field]) ? swatch(d[field]) : ''}</span></label>`;
    const align = `<label class="form-field">${esc(tr('settings.theme.titleAlignment'))}<select name="titleAlignment" data-in="srThemeDraft" data-field="titleAlignment"${busy}>${TITLE_ALIGNMENTS.map(value => `<option value="${value}"${d.titleAlignment === value ? ' selected' : ''}>${esc(tr('settings.themeAlign.' + value))}</option>`).join('')}</select></label>`;
    const palette = `<label class="form-field">${esc(tr('settings.theme.categoricalColors'))}<input name="categoricalColors" value="${esc(d.categoricalColors ?? '')}" placeholder="#2272B4, #E8590C" autocomplete="off" spellcheck="false" data-in="srThemeDraft" data-field="categoricalColors"${busy}></label><p class="settings-lead">${esc(tr('settings.themePaletteHelp'))}</p>`;
    return modal(tr(o.mode === 'edit' ? 'settings.themeEditTitle' : 'settings.themeAddTitle'), `<p class="settings-lead">${esc(tr('settings.themeLead'))}</p>${THEME_COLORS.map(color).join('')}${align}${palette}${error}`,
      `<button type="button" class="btn" data-a="closeOverlay">${esc(tr('settings.cancel'))}</button><button type="submit" class="btn primary"${busy}>${esc(tr(o.saving ? 'settings.saving' : 'settings.save'))}</button>`, 'srThemeSave');
  }
  // Restrict sharing (SET-14): groups that do not share when the person acts for them. System groups do not enter, as in the reference.
  if (o.kind === 'restrictGroups') {
    const loading = !o.groups;
    const groups = loading ? skeleton(tr('settings.restrictGroups')) : o.groups.length ? o.groups.map(group => `<label class="identity-check"><input type="checkbox" name="group" value="${esc(group.id)}" data-in="srRestrictPick"${o.selected.includes(group.id) ? ' checked' : ''}${o.saving ? ' disabled' : ''}> ${esc(group.name)}</label>`).join('') : `<p class="identity-muted">${esc(tr('settings.restrictNoGroups'))}</p>`;
    return modal(tr('settings.restrictTitle'), `<p class="settings-lead">${esc(tr('settings.restrictLead'))}</p><fieldset class="form-field"><legend>${esc(tr('settings.restrictGroups'))}</legend>${groups}</fieldset>${error}`,
      `<button type="button" class="btn" data-a="closeOverlay">${esc(tr('settings.cancel'))}</button><button type="submit" class="btn primary"${busy}${loading ? ' disabled' : ''}>${esc(tr(o.saving ? 'settings.saving' : 'settings.save'))}</button>`, 'srRestrictSave');
  }
  if (o.kind === 'tokenPerms') {
    const all = o.selected.includes('users'), loading = !o.groups;
    const check = (value, label, {checked, disabled}) => `<label class="identity-check"><input type="checkbox" name="group" value="${esc(value)}" data-in="srTokenPermsPick"${checked ? ' checked' : ''}${disabled || o.saving ? ' disabled' : ''}> ${esc(label)}</label>`;
    const groups = loading ? skeleton(tr('settings.tokenPermsGroups')) : (o.groups || []).map(group => check(group.id, group.name, {checked: all || o.selected.includes(group.id), disabled: all})).join('');
    return modal(tr('settings.tokenPermsTitle'), `<p class="settings-lead">${esc(tr('settings.tokenPermsLead'))}</p>${check('admin', tr('settings.tokenPermsAdmins'), {checked: true, disabled: true})}${check('users', tr('settings.tokenPermsAll'), {checked: all})}<fieldset class="form-field"><legend>${esc(tr('settings.tokenPermsGroups'))}</legend>${groups}</fieldset>${error}`,
      `<button type="button" class="btn" data-a="closeOverlay">${esc(tr('settings.cancel'))}</button><button type="submit" class="btn primary"${busy}${loading ? ' disabled' : ''}>${esc(tr(o.saving ? 'settings.saving' : 'settings.save'))}</button>`, 'srTokenPermsSave');
  }
  // Manage MFA (SET-06): Authenticator application and recovery codes. The secret appears only in the registration step.
  if (o.kind === 'mfa') return mfaDialog(o, error, busy);
  if (o.kind === 'deleteDestination') return modal(phrase('Delete notification destination'), `<p>${phrase`Delete the destination "${esc(o.name)}"? Alerts and jobs that use it stop notifying.`}</p>${error}`, `<button type="button" class="btn" data-a="closeOverlay">${phrase`Cancel`}</button><button type="button" class="btn primary" data-a="srDestDelete"${busy}>${o.saving ? phrase('Deleting…') : phrase('Delete')}</button>`);
  return '';
}

function mfaDialog(o, error, busy) {
  const close = `<button type="button" class="btn" data-a="closeOverlay">${esc(tr('mfa.close'))}</button>`;
  const codeInput = (label, focusKey) => `<label class="form-field">${esc(label)}<input name="code" inputmode="${o.step === 'enroll' ? 'numeric' : 'text'}" autocomplete="one-time-code" maxlength="19" spellcheck="false" required data-focus="${focusKey}"${busy}></label>`;
  if (o.step === 'loading') return modal(tr('mfa.title'), skeleton(tr('mfa.loading')), close);
  if (o.step === 'enroll') {
    const link = isOtpauth(o.enroll.uri) ? `<p><a class="btn" href="${esc(o.enroll.uri)}">${esc(tr('mfa.enrollOpen'))}</a></p>` : '';
    // QR code of the same otpauth link, designed here (SVG), without external service; the application reader needs dark modules in clear background on both themes.
    const qr = otpauthQr(o.enroll.uri);
    const code = qr ? `<svg class="settings-mfa-qr" viewBox="0 0 ${qr.size} ${qr.size}" shape-rendering="crispEdges" role="img" aria-label="${esc(tr('mfa.enrollQr'))}" data-brand-skip><path d="${qr.path}"/></svg>` : '';
    return modal(tr('mfa.enrollTitle'), `<ol class="settings-mfa-steps"><li>${esc(tr('mfa.enrollStep1'))}</li><li>${esc(tr('mfa.enrollStep2'))}${code}<code class="settings-mfa-key" data-brand-skip>${esc(setupKeyGroups(o.enroll.secret))}</code>${link}</li><li>${esc(tr('mfa.enrollStep3'))}</li></ol>${codeInput(tr('mfa.code'), 'sr-mfa-code')}${error}`,
      `<button type="button" class="btn" data-a="srMfaCancel">${esc(tr('mfa.cancel'))}</button><button type="submit" class="btn primary"${busy}>${esc(tr(o.saving ? 'mfa.verifying' : 'mfa.verify'))}</button>`, 'srMfaConfirm');
  }
  if (o.step === 'codes') {
    return modal(tr('mfa.codesTitle'), `<p class="settings-lead">${esc(tr('mfa.codesLead'))}</p><ul class="settings-mfa-codes" data-brand-skip>${o.codes.map(code => `<li><code>${esc(code)}</code></li>`).join('')}</ul><p><button type="button" class="btn" data-a="srMfaDownload">${esc(tr('mfa.codesDownload'))}</button></p><label class="identity-check"><input type="checkbox" data-in="srMfaSaved" data-focus="sr-mfa-saved"${o.saved ? ' checked' : ''}> ${esc(tr('mfa.codesSaved'))}</label>`,
      `<button type="button" class="btn primary" data-a="srMfaDone"${o.saved ? '' : ' disabled'}>${esc(tr('mfa.done'))}</button>`);
  }
  if (o.step === 'disable') {
    return modal(tr('mfa.disableTitle'), `<p class="settings-lead">${esc(tr('mfa.disableLead'))}</p>${codeInput(tr('mfa.codeOrRecovery'), 'sr-mfa-code')}${error}`,
      `<button type="button" class="btn" data-a="closeOverlay">${esc(tr('mfa.cancel'))}</button><button type="submit" class="btn danger"${busy}>${esc(tr(o.saving ? 'mfa.turningOff' : 'mfa.turnOff'))}</button>`, 'srMfaDisable');
  }
  const s = o.status;
  if (!s) return modal(tr('mfa.title'), error, close);
  if (!s.available && !s.enabled) return modal(tr('mfa.title'), `<p>${esc(tr('mfa.unavailable'))}</p>${error}`, close);
  const body = s.enabled
    ? `<p>${esc(tr('mfa.on', {date: new Date(s.enabledAt).toLocaleDateString(intlLocale(), {dateStyle: 'medium'})}))}</p><p class="settings-lead">${esc(tr('mfa.recoveryLeft', {count: s.recoveryCodesRemaining}))}</p>`
    : `<p>${esc(tr('mfa.off'))}</p>`;
  const action = s.enabled
    ? `<button type="button" class="btn danger" data-a="srMfaDisableAsk" data-focus="sr-mfa-action">${esc(tr('mfa.turnOff'))}</button>`
    : `<button type="button" class="btn primary" data-a="srMfaEnroll" data-focus="sr-mfa-action"${busy}>${esc(tr('mfa.setUp'))}</button>`;
  return modal(tr('mfa.title'), body + error, close + action);
}
