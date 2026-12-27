import {connectTess, disconnectTess, tessAccountStatus} from '../services/tess-account.js';
// Settings sections on the real API: Preferences (theme applied at once), Workspace > Advanced.
import {S} from '../core/store.js';
import {render} from '../shell/render.js';
import {toast} from '../ui/toast.js';
import {sessionInfo} from '../core/session-info.js';
import {currentSection} from '../core/settings-navigation.js';
import {preferencesApi, workspaceSettingsApi, accessRequestDefaultsApi} from '../services/preferences-api.js';
import {THEME_COLORS, dashboardThemeBody, NOTIFICATION_CATEGORIES, notificationsOf} from '../services/preferences-bodies.js';
import {notificationsApi} from '../services/notifications-api.js';
import {tessStatus} from '../services/tess-status.js';
import {loadPeople} from '../services/people.js';
import {tessHostedDataApi, addBlock, hostedError} from '../services/tess-hosted-data-api.js';
import {tessModelApi, tessError, testConnection, statusOf, TESS_ID, TESS_VENDORS} from '../services/tess-model-api.js';
import {vendorOf} from '../services/serving-api.js';
import {lastError} from '../services/notifications-api.js';
import {hostOf, errorText} from '../services/notifications-bodies.js';
import {openOverlay, closeOverlay} from '../overlays/layer.js';
import {renderOverlay} from '../shell/render.js';
import {focus} from '../core/utils.js';
import {mapRegionsApi} from '../services/map-regions-api.js';
import {markingsApi} from '../services/markings-api.js';
import {identityApi} from '../services/identity-api.js';
import {supportAccessApi} from '../services/support-access-api.js';
import {askApp, cancelUpdate, loadUpdate} from './settings-update.js';
import {tessRoutingApi, routingError, deriveTiers, fallbackList} from '../services/tess-routing.js';
// The page also needs the directory, so a member is picked from a list and saved with the id the server expects.
async function markingsWithPrincipals(signal) { const page = await markingsApi.list(signal); const dir = await markingsApi.principals(signal).catch(() => ({items: [], truncated: false})); return {...page, principals: dir.items, principalsTruncated: dir.truncated}; }
import {loadCheckpoints} from '../services/checkpoints-api.js';
import {phrase, t as tr, locale} from '../core/i18n.js';
import {mfaStatus, mfaMutation} from '../real/auth.js';
import {mfaCode, mfaError, recoveryFile} from '../services/mfa-bodies.js';

let request, mapPoll;
export const srState = () => S.ui.sr ||= {section: null, status: 'idle', error: null, busy: false, data: null};
export const wantedSection = () => currentSection(S.ui.params.section, sessionInfo.isAdmin());
const active = () => S.ui.route === 'settings';
export function cancelSettingsReal() { request?.abort(); request = null; clearTimeout(mapPoll); cancelUpdate(); }

export async function loadSettingsReal({quiet = false} = {}) {
  const u = srState(), section = wantedSection();
  clearTimeout(mapPoll);
  cancelUpdate();
  request?.abort();
  const controller = request = new AbortController(), signal = controller.signal;
  const view = section === 'workspace-notifications' ? (S.ui.params.view === 'destinations' ? 'destinations' : '') : '';
  if (u.section !== section || u.view !== view) { u.query = ''; u.editName = false; u.editLabel = false; u.filter = ''; u.catalogDraft = undefined; u.tests = {}; u.editGitList = false; u.gitListDraft = undefined; u.gitPermDraft = undefined; }
  Object.assign(u, {section, view, error: null, warning: null, title: null});
  if (section === 'profile' || (section === 'workspace-notifications' && !view)) { u.status = 'ready'; u.data = null; render(); if (section !== 'profile') { void loadAccessRequests(signal); void loadNotificationOptions(signal); } return; }
  if (!quiet) { u.status = 'loading'; u.data = null; render(); }
  try {
    u.data = section === 'workspace-maps' ? await mapRegionsApi.list(signal) : section === 'workspace-notifications' ? await notificationsApi.list(signal) : section === 'preferences' || section === 'notifications' ? await preferencesApi.get(signal) : section === 'workspace-appearance' || section === 'workspace-development' ? await workspaceSettingsApi.get(signal) : section === 'workspace-advanced' ? await loadAdvanced(signal) : section === 'workspace-security' || section === 'workspace-compute' ? await loadWorkspace(signal) : section === 'workspace-tess' ? await loadTessPage(signal) : section === 'workspace-markings' ? await markingsWithPrincipals(signal) : section === 'workspace-checkpoints' ? await loadCheckpoints(signal) : null;
    if (signal.aborted || !active()) return;
    u.status = 'ready';
  } catch (error) {
    if (signal.aborted || !active()) return;
    const hidden = error?.status === 404 && ['workspace-appearance', 'workspace-development', 'workspace-notifications', 'workspace-advanced', 'workspace-security', 'workspace-compute', 'workspace-tess', 'workspace-maps', 'workspace-markings', 'workspace-checkpoints'].includes(section);
    Object.assign(u, {status: 'error', title: hidden ? phrase('Not available') : phrase('Settings unavailable'), error: hidden ? phrase('This is only available to workspace admins.') : error.message});
  }
  render();
  if(section==='workspace-maps'&&u.status==='ready'&&u.data.items.some(r=>['downloading','verifying'].includes(r.state)))mapPoll=setTimeout(()=>{if(active()&&wantedSection()==='workspace-maps')void loadSettingsReal({quiet:true});},1500);
}
// Workspace admin > Notifications (DAT-272, SET-26): e-mail keys that are workspace options read the configuration after the page appears.
async function loadNotificationOptions(signal) {
  const u = srState(); u.ws = null; u.wsState = 'loading';
  try { const value = await workspaceSettingsApi.get(signal); if (signal.aborted) return; Object.assign(u, {ws: value, wsState: 'ready'}); }
  catch (error) { if (signal.aborted) return; Object.assign(u, {wsState: 'error', wsError: error.message}); }
  if (active() && wantedSection() === 'workspace-notifications') render();
}
// Workspace admin > Notifications: The key to access requests reads the metastore after the page appears; without permission it is stopped and says why.
async function loadAccessRequests(signal) {
  const u = srState(); u.accessRequests = {state: 'loading'}; render();
  try { const value = await accessRequestDefaultsApi.get(signal); if (signal.aborted) return; u.accessRequests = {state: 'ready', value}; }
  catch (error) { if (signal.aborted) return; u.accessRequests = error?.status === 404 ? {state: 'denied'} : {state: 'error', error: error.message}; }
  if (active() && wantedSection() === 'workspace-notifications') render();
}
// Workspace admin > Advanced: Workspace (DAT-272) options and, as before, Tess model.
// Workspace admin > Security and Compute: only the workspace settings (the same document Advanced reads).
async function loadWorkspace(signal) { const ws = await workspaceSettingsApi.get(signal); srState().ws = ws; return ws; }
async function loadAdvanced(signal) {
  const ws = await workspaceSettingsApi.get(signal); srState().ws = ws;
  // The support access row never hides the rest of Advanced: if it cannot be read, the row says so.
  try { srState().support = await supportAccessApi.get({signal}); srState().supportError = null; }
  catch (error) { if (signal?.aborted || error?.name === 'AbortError') throw error; srState().support = null; srState().supportError = error.message; }
  await loadUpdate(signal);
  return loadTess(signal);
}
// Workspace admin > Tess: the switch and the provider (General) and the routing of the models (Models). A failure of the routing never hides General.
async function loadTessPage(signal) {
  const current = await loadTess(signal), u = srState();
  try { const r = await tessRoutingApi.read(signal); u.tessRouting = {...r, saved: JSON.stringify(r.form), error: null, saving: false}; }
  catch (error) { if (signal?.aborted || error?.name === 'AbortError') throw error; u.tessRouting = {policy: null, models: [], form: null, error: routingError(error)}; }
  return current;
}
// Workspace admin > Advanced: the model Tess uses. The key is never read back; only whether one is stored.
async function loadTess(signal) {
  const [current, accountConnected] = await Promise.all([tessModelApi.read(signal), tessAccountStatus(signal)]), u = srState();
  const vendor = current.provider ? vendorOf(current.provider) : 'anthropic';
  u.tess = {current, accountConnected, on: statusOf(current) === 'ready' || statusOf(current) === 'nokey', changeKey: false,
    form: {vendor: TESS_VENDORS.includes(vendor) ? vendor : 'anthropic', model: current.model?.providerModelId ?? '', apiKey: ''}};
  const active = current.pinned === 'tess-account' ? accountConnected : ['ready', 'other'].includes(statusOf(current));
  tessStatus.set(active ? 'on' : 'off');
  // The list of company data Tess may not send to the cloud model. A failure here must not hide the model settings.
  const hosted = {policy: null, allow: true, blocked: [], kind: 'object-type', id: '', error: null};
  try { [hosted.policy] = await Promise.all([tessHostedDataApi.read(signal), loadPeople()]); hosted.blocked = [...hosted.policy.blocked]; hosted.allow = hosted.policy.allowHostedData; }
  catch (error) { if (signal?.aborted) throw error; hosted.error = hostedError(error); }
  u.tess.hosted = hosted;
  return current;
}
async function savePreference(patch, done) {
  const u = srState(); if (u.busy || (u.section !== 'preferences' && u.section !== 'notifications')) return;
  u.busy = true; u.error = null; render();
  try { u.data = await preferencesApi.save(u.data, patch); toast(done); }
  catch (error) { u.error = error.message; try { u.data = await preferencesApi.get(); } catch { /* keeps what is shown */ } }
  u.busy = false; render();
}
// Settings › Workspace admin (DAT-272): save only what has changed; the server keeps the rest and returns everything. In Appearance the
// workspace settings are u.data; in Advanced, in u.ws (u.data is Tess).
const wsKey = u => u.section === 'workspace-appearance' || u.section === 'workspace-development' ? 'data' : u.section === 'workspace-advanced' || u.section === 'workspace-security' || u.section === 'workspace-compute' || (u.section === 'workspace-notifications' && !u.view) ? 'ws' : null;
async function saveWorkspace(patch, done, after = () => {}) {
  const u = srState(), key = wsKey(u); if (!key || !u[key] || u.busy) return false;
  u.busy = true; u.error = null; render();
  let ok = false;
  try { u[key] = await workspaceSettingsApi.save(u[key], patch); ok = true; after(u); toast(done); }
  catch (error) {
    u.error = error.message;
    if (error?.status === 409 || error?.status === 412) { try { u[key] = await workspaceSettingsApi.get(); u.error += phrase(' The latest values were loaded.'); } catch { /* keeps what is shown */ } }
  }
  u.busy = false; render(); return ok;
}
// Swap language redesigns the entire app: save and reload the page already in the new language.
async function saveLanguage(value) {
  const before = locale();
  await savePreference({locale: value}, tr('settings.languageSaved'));
  if (!srState().error && locale() !== before) location.reload();
}
const routing = () => { const r = srState().tessRouting; return r?.form && !r.saving && sessionInfo.isAdmin() ? r : null; };
const dialog = () => S.ui.overlay?.type === 'srDialog' ? S.ui.overlay : null;
const blank = type => ({type, name: '', host: '', port: 465, username: '', password: '', from: '', recipients: '', url: '', auth: 'none', integrationKey: ''});
function open(kind, el, extra = {}) {
  closeOverlay(); openOverlay('srDialog', el);
  Object.assign(S.ui.overlay, {kind, error: null, saving: false, ...extra});
  renderOverlay();
}
const closeDialog = () => { closeOverlay(); renderOverlay(); };
const destination = id => srState().data?.find?.(item => item.id === id);
const reload = () => loadSettingsReal({quiet: true});
export const SRA = {
  srGitListEdit() { const u = srState(); u.editGitList = true; u.gitListDraft = undefined; render(); focus('[data-focus="sr-git-list"]'); },
  srGitListCancel() { const u = srState(); u.editGitList = false; u.gitListDraft = undefined; render(); focus('[data-focus="sr-git-list-edit"]'); },
  async srMapRemove(el){const u=srState(),r=u.data?.items.find(r=>r.id===el.dataset.id);if(!r||u.busy)return;u.busy=true;u.error=null;render();try{await mapRegionsApi.remove(r);await reload();}catch(e){await reload();u.error=e.message;}finally{u.busy=false;render();}},
  async srTessSwitch() {
    const u = srState(), t = u.tess; if (!t || u.busy) return;
    const on = !t.on, configured = !!t.current.provider && t.current.pinned === TESS_ID;
    if (!configured) { t.on = on; u.error = u.warning = null; render(); return; }
    u.busy = true; u.error = u.warning = null; render();
    try { await tessModelApi.setEnabled(on, t.current); toast(on ? phrase('Tess turned on') : phrase('Tess turned off')); await loadSettingsReal({quiet: true}); }
    catch (error) { u.error = tessError(error, t.form.vendor); }
    u.busy = false; render();
  },
  async srTessAccountConnect() {
    try { await connectTess('settings'); } catch (error) { toast(error.serverMessage || error.message); }
  },
  async srTessAccountDisconnect() {
    try { await disconnectTess(); await loadSettingsReal({quiet:true}); } catch (error) { toast(error.serverMessage || error.message); }
  },
  async srTessTest() {
    const u = srState(), t = u.tess; if (!t || u.busy || t.test?.state === 'running') return;
    t.test = {state: 'running'}; render();
    const result = await testConnection();
    if (srState().tess !== t) return;
    t.test = {state: result.ok ? 'ok' : 'failed', text: result.text}; render();
  },
  // Models (ADR-27): each click changes the form only; Save writes a new version of the policy "default".
  srTessTab(el) { const u = srState(); u.tessTab = el.dataset.value === 'models' ? 'models' : 'general'; render(); },
  srTessAllow(el) {
    const r = routing(); if (!r) return;
    const f = r.form, id = el.dataset.id;
    f.allowed = f.allowed.includes(id) ? f.allowed.filter(x => x !== id) : [...f.allowed, id];
    if (f.mode === 'fixed' && !f.allowed.includes(f.fixed)) { f.mode = 'auto'; f.fixed = f.allowed[0] ?? ''; }
    f.tiers = {...deriveTiers(r.models.filter(m => f.allowed.includes(m.id)), f.tiers)};
    f.fallback = fallbackList(f); r.error = null; render(); focus(`[data-id="${id}"][data-a="srTessAllow"]`);
  },
  srTessTier(el) { const r = routing(); if (!r) return; const id = el.dataset.id; r.form.tiers = {...r.form.tiers, [id]: r.form.tiers[id] === 'fast' ? 'strong' : 'fast'}; r.error = null; render(); focus(`[data-id="${id}"][data-a="srTessTier"]`); },
  srTessCost(el) { const r = routing(); if (!r) return; r.form.costTier = el.dataset.value; r.error = null; render(); focus(`[data-value="${el.dataset.value}"][data-a="srTessCost"]`); },
  srTessMove(el) {
    const r = routing(); if (!r) return;
    const list = fallbackList(r.form), i = list.indexOf(el.dataset.id), j = i + Number(el.dataset.dir);
    if (i < 0 || j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]]; r.form.fallback = list; r.error = null; render(); focus(`[data-id="${el.dataset.id}"][data-dir="${el.dataset.dir}"]`);
  },
  srTessPerson() { const r = routing(); if (!r) return; r.form.personChoice = !r.form.personChoice; r.error = null; render(); focus('[data-focus="sr-tess-person"]'); },
  srTessRoutingReset() { const r = routing(); if (!r) return; r.form = JSON.parse(r.saved); r.error = null; render(); },
  async srTessRoutingSave() {
    const u = srState(), r = routing(); if (!r || r.saving || !sessionInfo.isAdmin()) return;
    r.saving = true; r.error = null; render();
    try { await tessRoutingApi.save(r); toast(tr('tessAuto.saved')); const fresh = await tessRoutingApi.read(); u.tessRouting = {...fresh, saved: JSON.stringify(fresh.form), error: null, saving: false}; }
    catch (error) {
      r.saving = false; r.error = routingError(error);
      if (error?.status === 409 || error?.status === 412) { try { const fresh = await tessRoutingApi.read(); u.tessRouting = {...fresh, saved: JSON.stringify(fresh.form), error: r.error, saving: false}; } catch { /* the message stays */ } }
    }
    render(); focus('[data-focus="sr-tess-routing-save"]');
  },
  srTessChangeKey() { const t = srState().tess; if (t) { t.changeKey = true; render(); focus('[data-focus="sr-tess-key"]'); } },
  async srTessSave() {
    const u = srState(), t = u.tess; if (!t || u.busy) return;
    const form = {...t.form}; t.form.apiKey = '';
    u.busy = true; u.error = u.warning = null; render();
    try { await tessModelApi.save(form); toast(phrase('Tess model saved')); await loadSettingsReal({quiet: true}); }
    catch (error) {
      const text = error?.status ? tessError(error, form.vendor) : error.message;
      if (error?.status === 400 && /is not allowed in this installation/.test(text)) u.warning = text; else u.error = text;
    }
    u.busy = false; render();
  },
  srRetry() { return loadSettingsReal(); },
  async srAccessRequestsSwitch() {
    const u = srState(), a = u.accessRequests; if (a?.state !== 'ready' || a.busy) return;
    const on = !a.value.sendToOwners; a.busy = true; a.error = null; render();
    try { a.value = await accessRequestDefaultsApi.setSendToOwners(a.value, on); toast(tr(on ? 'settings.accessRequestsOn' : 'settings.accessRequestsOff')); }
    catch (error) {
      a.error = error?.status === 404 ? tr('settings.accessRequestsDenied') : error.message;
      if ([409, 412].includes(error?.status)) { try { a.value = await accessRequestDefaultsApi.get(); } catch { /* keeps what is shown */ } }
    }
    a.busy = false; render(); focus('[data-focus="sr-access-requests"]');
  },
  srLabelEdit() { const u = srState(); if (!u.data || u.busy) return; u.editLabel = true; u.labelDraft = {text: u.data.label?.text ?? '', color: u.data.label?.color ?? 'default'}; u.error = null; render(); focus('[data-focus="sr-label"]'); },
  srLabelCancel() { const u = srState(); u.editLabel = false; u.error = null; render(); focus('[data-focus="sr-label-edit"]'); },
  async srTokensSwitch() { const w = srState().ws; if (!w) return; const on = !w.tokensEnabled; await saveWorkspace({tokensEnabled: on}, tr(on ? 'settings.tokensOn' : 'settings.tokensOff')); focus('[data-focus="sr-tokens-switch"]'); },
  async srDashboardEmailsSwitch() { const w = srState().ws; if (!w) return; const on = !w.dashboardEmailSubscriptions; await saveWorkspace({dashboardEmailSubscriptions: on}, tr(on ? 'settings.dashboardEmailsOn' : 'settings.dashboardEmailsOff')); focus('[data-focus="sr-dashboard-emails"]'); },
  async srAutologgingSwitch() { const w=srState().ws; if(!w)return; await saveWorkspace({mlAutologging:!w.mlAutologging},tr(w.mlAutologging?'settings.autologgingOff':'settings.autologgingOn')); focus('[data-focus="sr-autologging"]'); },
  async srModelEmailsSwitch() { const w = srState().ws; if (!w) return; const on = !w.modelRegistryEmails; await saveWorkspace({modelRegistryEmails: on}, tr(on ? 'settings.modelEmailsOn' : 'settings.modelEmailsOff')); focus('[data-focus="sr-model-emails"]'); },
  // Settings › User › Notifications (SET-05): Each key only saves its category; the server returns the entire document.
  async srNotifySwitch(el) {
    const u = srState(), key = el.dataset.field; if (!u.data || !NOTIFICATION_CATEGORIES.includes(key)) return;
    const current = notificationsOf(u.data), on = !current[key];
    await savePreference({notifications: {...current, [key]: on}}, tr(on ? 'settings.notify.on' : 'settings.notify.off'));
    focus(`[data-focus="sr-notify-${key}"]`);
  },
  // Plotly (SET-07): Shows or hides the Plotly bar in the cartoon figures (out of notebook).
  async srPlotlySwitch() { const w = srState().data; if (!w) return; const on = w.plotlyToolbar === false; await saveWorkspace({plotlyToolbar: on}, tr(on ? 'settings.plotlyOn' : 'settings.plotlyOff')); focus('[data-focus="sr-plotly-switch"]'); },
  // Ideas Portal and Help Center (SET-19): the key opens confirmation; Confirm saves in workspace.
  srPortalAsk(el) { const u = srState(), field = el.dataset.field; if (!u.ws || u.busy || !['ideasPortal', 'helpCenter', 'enforceUnityGateway'].includes(field)) return; open('portal', el, {field, on: field === 'enforceUnityGateway' ? !u.ws[field] : u.ws[field] === false}); },
  async srPortalConfirm() {
    const o = dialog(); if (!o || o.saving || o.kind !== 'portal') return;
    o.saving = true; renderOverlay();
    const ok = await saveWorkspace({[o.field]: o.on}, tr(`settings.${o.field}${o.on ? 'On' : 'Off'}`));
    if (dialog() === o) { if (ok) closeDialog(); else { o.saving = false; o.error = srState().error; renderOverlay(); } }
    if (ok) focus(`[data-focus="sr-${o.field}-switch"]`);
  },
  // Workspace access for Datacube personnel (SET-12): turning it on asks who, for how long and at which level; turning it off asks to confirm.
  srSupportAsk(el) {
    const u = srState(); if (!u.support || u.busy) return;
    if (u.support.enabled) open('supportOff', el, {});
    else open('supportOn', el, {draft: {email: '', durationDays: '3', level: 'read'}});
  },
  async srSupportOnConfirm(form) {
    const o = dialog(), u = srState(); if (!o || o.saving || o.kind !== 'supportOn') return;
    const draft = {...o.draft, ...Object.fromEntries(new FormData(form))}; o.draft = draft; o.saving = true; o.error = null; renderOverlay();
    try {
      const grant = await supportAccessApi.enable({email: draft.email, durationDays: Number(draft.durationDays), level: draft.level});
      const {registrationUrl, ...state} = grant; u.support = state;
      // The link is a one-time credit: it lives only in this dialog and in no state that outlets it.
      open('supportLink', null, {email: state.email, expiresAt: state.expiresAt, link: registrationUrl});
      render();
    } catch (error) { if (dialog() === o) { o.saving = false; o.error = error.message; renderOverlay(); } }
  },
  async srSupportOffConfirm() {
    const o = dialog(), u = srState(); if (!o || o.saving || o.kind !== 'supportOff') return;
    o.saving = true; o.error = null; renderOverlay();
    try { u.support = await supportAccessApi.disable(); closeDialog(); render(); toast(tr('supportAccess.offDone')); focus('[data-focus="sr-support-switch"]'); }
    catch (error) { if (dialog() === o) { o.saving = false; o.error = error.message; renderOverlay(); } }
  },
  srSupportLinkDone() { closeDialog(); focus('[data-focus="sr-support-switch"]'); },
  async srVerboseSwitch() { const w = srState().ws; if (!w) return; const on = !w.verboseAudit; await saveWorkspace({verboseAudit: on}, tr(on ? 'settings.verboseOn' : 'settings.verboseOff')); focus('[data-focus="sr-verbose-switch"]'); },
  // Permission Settings: Which groups can create and use Personal Access Tokens (administrators always can).
  async srTokenPerms(el) {
    const u = srState(); if (!u.ws || u.busy) return;
    open('tokenPerms', el, {selected: [...u.ws.tokenUsers], groups: null});
    const o = dialog();
    try { const groups = await identityApi.groups(); if (dialog() === o) { o.groups = groups.filter(group => !['users', 'admin'].includes(group.id)); renderOverlay(); } }
    catch (error) { if (dialog() === o) { o.groups = []; o.error = error.message; renderOverlay(); } }
  },
  // Permanently purge workspace storage: asks for confirmation; the server erases all people's trash and registers in audit.
  // Datacube version (DAT-331): the app of this computer checks and updates; here only the request and the confirmation.
  async srUpdateCheck() { await askApp('check'); },
  srUpdateAsk(el) { const v = srState().update?.value; if (!v?.latest) return; open('update', el, {from: v.version, to: v.latest}); },
  async srUpdateConfirm() { const o = dialog(); if (!o || o.kind !== 'update') return; closeDialog(); await askApp('update'); },
  async srUpdateCopy() { try { await navigator.clipboard.writeText('datacube update'); toast(tr('update.copied')); } catch { toast(tr('update.copyFailed'), true); } },
  srPurgeAsk(el) { const u = srState(); if (!u.ws || u.busy) return; open('purge', el, {target: el.dataset.target, ...(el.dataset.target === 'revision_history' ? {timeframe: u.revisionTimeframe || '24h'} : {})}); },
  async srPurgeConfirm() {
    const o = dialog(); if (!o || o.saving || o.kind !== 'purge') return;
    o.saving = true; o.error = null; renderOverlay();
    const revisions = o.target === 'revision_history', logs = o.target === 'cluster_logs';
    try { const result = await workspaceSettingsApi.purge(o.target, o.timeframe); closeDialog(); toast(tr(revisions ? 'settings.revisionPurgeDone' : logs ? 'settings.clusterLogsDone' : 'settings.purgeDone', {count: result.purged})); focus(revisions ? '[data-focus="sr-purge-revisions"]' : logs ? '[data-focus="sr-purge-logs"]' : '[data-focus="sr-purge-storage"]'); }
    catch (error) { if (dialog() === o) { o.saving = false; o.error = error.message; renderOverlay(); } }
  },
  // Restrict sharing (SET-14): Choose groups; the rule is valid on the server, in any permission exchange.
  async srRestrictGroups(el) {
    const u = srState(); if (!u.ws || u.busy) return;
    open('restrictGroups', el, {selected: [...(u.ws.restrictSharingGroups || [])], groups: null});
    const o = dialog();
    try { const groups = await identityApi.groups(); if (dialog() === o) { o.groups = groups.filter(group => !['users', 'admin'].includes(group.id)); renderOverlay(); } }
    catch (error) { if (dialog() === o) { o.groups = []; o.error = error.message; renderOverlay(); } }
  },
  // Manage MFA (SET-06): the state comes from BFF at each opening; nothing is saved in the browser.
  async srMfaOpen(el) {
    open('mfa', el, {step: 'loading'});
    const o = dialog();
    try { const status = await mfaStatus(); if (dialog() === o) Object.assign(o, {step: 'status', status}); }
    catch (error) { if (dialog() === o) Object.assign(o, {step: 'status', status: null, error: mfaError(error)}); }
    if (dialog() === o) { renderOverlay(); focus('[data-focus="sr-mfa-action"]'); }
  },
  async srMfaEnroll() {
    const o = dialog(); if (o?.kind !== 'mfa' || o.saving) return;
    o.saving = true; o.error = null; renderOverlay();
    try { const enroll = await mfaMutation('/auth/mfa/enroll'); if (dialog() !== o) return; Object.assign(o, {step: 'enroll', enroll, saving: false}); renderOverlay(); focus('[data-focus="sr-mfa-code"]'); }
    catch (error) { if (dialog() === o) { o.saving = false; o.error = mfaError(error); renderOverlay(); } }
  },
  // Canceling the registration deletes the pending factor (which never protected the account); an error here does not hold the person in the dialogue.
  async srMfaCancel() {
    const o = dialog(); if (o?.kind !== 'mfa') return;
    delete o.enroll; closeDialog();
    try { await mfaMutation('/auth/mfa/cancel'); } catch { /* the next record replaces the pendant */ }
    focus('[data-focus="sr-mfa"]');
  },
  srMfaDownload() {
    const o = dialog(); if (o?.kind !== 'mfa' || !o.codes) return;
    const url = URL.createObjectURL(new Blob([recoveryFile(o.codes)], {type: 'text/plain'}));
    const link = document.createElement('a'); link.href = url; link.download = 'datacube-recovery-codes.txt'; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  },
  srMfaDone() { const o = dialog(); if (o?.kind !== 'mfa' || !o.saved) return; o.codes = null; closeDialog(); toast(tr('mfa.enabled')); focus('[data-focus="sr-mfa"]'); },
  srMfaDisableAsk() { const o = dialog(); if (o?.kind !== 'mfa') return; Object.assign(o, {step: 'disable', error: null}); renderOverlay(); focus('[data-focus="sr-mfa-code"]'); },
  // Workspace theme (SET-09): Add and Edit open the same form; Remove back to the default theme of dashboards.
  srThemeEdit(el) {
    const u = srState(); if (u.section !== 'workspace-appearance' || !u.data || u.busy) return;
    const theme = u.data.dashboardTheme;
    open('dashboardTheme', el, {mode: theme ? 'edit' : 'add', draft: {...Object.fromEntries(THEME_COLORS.map(field => [field, theme?.[field] ?? ''])), titleAlignment: theme?.titleAlignment ?? 'left', categoricalColors: (theme?.categoricalColors ?? []).join(', ')}});
    setTimeout(() => focus('[data-focus="sr-theme-first"]'), 0);
  },
  async srThemeRemove() {
    const u = srState(); if (u.section !== 'workspace-appearance' || !u.data?.dashboardTheme) return;
    if (await saveWorkspace({dashboardTheme: null}, tr('settings.themeRemoved'))) focus('[data-focus="sr-theme-edit"]');
  },
  srNameEdit() { const u = srState(); u.editName = true; u.nameDraft = u.data.name; render(); focus('[data-focus="sr-name"]'); },
  srNameCancel() { const u = srState(); u.editName = false; u.error = null; render(); focus('[data-focus="sr-name-edit"]'); },
  srDestAdd(el) { open('destination', el, {mode: 'add', draft: blank('email')}); setTimeout(() => focus('[data-focus="sr-dest-name"]'), 0); },
  srDestEdit(el) { const item = destination(el.dataset.id); if (item) open('destination', el, {mode: 'edit', id: item.id, draft: {...blank(item.type), name: item.name}}); },
  srDestDeleteAsk(el) { const item = destination(el.dataset.id); if (item) open('deleteDestination', el, {id: item.id, name: item.name}); },
  async srDestDelete() {
    const o = dialog(), u = srState(); if (!o || o.saving) return;
    const item = destination(o.id); if (!item) return closeDialog();
    o.saving = true; o.error = null; renderOverlay();
    try { await notificationsApi.remove(item); closeDialog(); toast(phrase('Destination deleted')); await reload(); }
    catch (error) { if (dialog() === o) { o.saving = false; o.error = error.message; renderOverlay(); } }
  },
  async srDestTest(el) {
    const u = srState(), item = destination(el.dataset.id); if (!item || u.busy) return;
    u.tests ||= {}; u.tests[item.id] = {state: 'queued'}; u.error = null; render();
    try {
      let delivery = await notificationsApi.test(item);
      u.tests[item.id] = {state: delivery.state};
      delivery = await notificationsApi.follow(delivery, step => { u.tests[item.id] = {state: step.state, code: lastError(step)}; render(); });
      u.tests[item.id] = {state: delivery.state, code: lastError(delivery)};
      toast(delivery.state === 'delivered' ? phrase('Test delivered') : phrase('The test was not delivered'), delivery.state !== 'delivered');
    } catch (error) { delete u.tests[item.id]; u.error = error.message; }
    render();
  },
  // Notifications › Operational emails (DAT-248, SET-28): clicks are on SRA (SRS only gets submission).
  srOpEmailStart() { const u = srState(); u.addOpEmail = true; u.opEmailDraft = ''; render(); focus('[data-focus="sr-op-email"]'); },
  srOpEmailCancel() { const u = srState(); u.addOpEmail = false; u.opEmailDraft = undefined; render(); focus('[data-focus="sr-op-email-add"]'); },
  async srOpEmailRemove(el) {
    const u = srState(); if (u.section !== 'workspace-notifications' || !u.ws) return;
    const email = el.dataset.email;
    await saveWorkspace({operationalEmails: (u.ws.operationalEmails || []).filter(item => item !== email)}, tr('settings.opEmailRemoved'));
    focus('[data-focus="sr-op-email-add"]');
  },
  srHostedAdd() {
    const u = srState(), h = u.tess?.hosted; if (!h || u.busy) return;
    try { h.blocked = addBlock(h.blocked, h.kind, h.id); h.id = ''; h.error = null; } catch (error) { h.error = error.message; }
    render(); focus('[data-focus="sr-hosted-id"]');
  },
  srHostedRemove(el) {
    const h = srState().tess?.hosted; if (!h || srState().busy) return;
    h.blocked = h.blocked.filter((_, i) => String(i) !== el.dataset.i); h.error = null; render(); focus('[data-focus="sr-hosted-add"]');
  },
  async srHostedSave() {
    const u = srState(), h = u.tess?.hosted; if (!h?.policy || u.busy) return;
    u.busy = true; h.error = null; render();
    try { h.policy = await tessHostedDataApi.save({allowHostedData: h.allow, blocked: h.blocked}, h.policy.version); h.blocked = [...h.policy.blocked]; h.allow = h.policy.allowHostedData; toast(phrase('Data sent to the cloud model saved')); }
    catch (error) {
      h.error = hostedError(error);
      if (error?.status === 409) { try { h.policy = await tessHostedDataApi.read(); h.blocked = [...h.policy.blocked]; h.allow = h.policy.allowHostedData; } catch { /* the message above stays */ } }
    }
    u.busy = false; render();
  },
};
export const SRI = {
  srOpEmailDraft(el) { srState().opEmailDraft = el.value; },
  srGitPermDraft(el) { srState().gitPermDraft = el.value; },
  srGitListDraft(el) { srState().gitListDraft = el.value; },
  srMapDraft(el){(srState().regionDraft||={})[el.dataset.field]=el.value;},
  srMapFile(el){srState().regionFile=el.files?.[0]||null;},
  srHostedField(el) {
    const h = srState().tess?.hosted; if (!h || !(el.dataset.field in {kind: 1, id: 1})) return;
    h[el.dataset.field] = el.value;
    if (el.dataset.field === 'kind') { h.error = null; render(); focus(el.value === 'memory' ? '[data-focus="sr-hosted-add"]' : '[data-focus="sr-hosted-id"]'); }
  },
  srHostedAllow() { const u = srState(), h = u.tess?.hosted; if (!h || u.busy) return; h.allow = !h.allow; h.error = null; render(); focus('[data-focus="sr-hosted-allow"]'); },
  srTessModelPick(el) {
    const r = routing(); if (!r) return;
    if (el.value === 'auto') r.form.mode = 'auto'; else { r.form.mode = 'fixed'; r.form.fixed = el.value; }
    r.error = null; render(); focus('[data-focus="sr-tess-model-pick"]');
  },
  srTessField(el) {
    const t = srState().tess; if (!t || !(el.dataset.field in t.form)) return;
    t.form[el.dataset.field] = el.value;
    if (el.dataset.field === 'vendor') { t.form.model = ''; t.form.apiKey = ''; t.changeKey = false; render(); }
  },
  srNameDraft(el) { srState().nameDraft = el.value; },
  srLabelDraft(el) { const u = srState(); if (u.labelDraft && el.dataset.field in u.labelDraft) u.labelDraft[el.dataset.field] = el.value; },
  srCatalogDraft(el) { srState().catalogDraft = el.value; },
  // In the Permission Settings window: mark a group save the choice; "All workspace users" leaves the other groups without effect.
  srRestrictPick(el) { const o = dialog(); if (o?.kind !== 'restrictGroups') return; o.selected = el.checked ? [...new Set([...o.selected, el.value])] : o.selected.filter(id => id !== el.value); },
  srRevisionTimeframe(el) { srState().revisionTimeframe = el.value; },
  srTokenPermsPick(el) { const o = dialog(); if (!o?.selected) return; o.selected = el.checked ? [...new Set([...o.selected, el.value])] : o.selected.filter(id => id !== el.value); if (el.value === 'users') renderOverlay(); },
  // Date format and Time format record instantly and are now valid for the dates of all screens.
  async srWsField(el) { const field = el.dataset.field; if (!['dateFormat', 'timeFormat'].includes(field)) return; await saveWorkspace({[field]: el.value}, tr('settings.formatSaved')); focus(`[data-focus="sr-ws-${field}"]`); },
  srFilter(el) { const u = srState(); u.filter = el.value; const caret = el.selectionStart; render(); const input = document.querySelector('[data-focus="sr-filter"]'); if (input) { input.focus(); input.setSelectionRange(caret, caret); } },
  srDestQuery(el) { const u = srState(); u.query = el.value; const caret = el.selectionStart; render(); const input = document.querySelector('[data-focus="sr-dest-filter"]'); if (input) { input.focus(); input.setSelectionRange(caret, caret); } },
  srDraft(el) { const o = dialog(); if (o?.draft && el.name in o.draft) o.draft[el.name] = el.value; },
  srMfaSaved(el) { const o = dialog(); if (o?.kind !== 'mfa') return; o.saved = el.checked; renderOverlay(); focus('[data-focus="sr-mfa-saved"]'); },
  srThemeDraft(el) { const o = dialog(); if (o?.kind === 'dashboardTheme' && el.dataset.field in o.draft) o.draft[el.dataset.field] = el.value; },
  // Authentication mode from webhook (SET-29): Basic Auth opens user and password; what has already been typed into the URL stays.
  srDraftAuth(el) { const o = dialog(); if (!o?.draft) return; o.draft = {...o.draft, auth: el.value === 'basic' ? 'basic' : 'none', username: '', password: ''}; renderOverlay(); if (o.draft.auth === 'basic') focus('[data-focus="sr-dest-username"]'); },
  srDraftType(el) { const o = dialog(); if (!o?.draft) return; const keep = {name: o.draft.name}; o.draft = {...blank(el.value), ...keep}; renderOverlay(); },
  srField(el) { const field = el.dataset.field; if (field === 'locale') return saveLanguage(el.value); return savePreference({[field]: el.value}, field === 'theme' ? phrase('Theme saved') : phrase('Preference saved')); },
  srShortcut(el) { const u = srState(); return savePreference({shortcuts: {...(u.data.shortcuts || {}), [el.dataset.field]: el.value}}, phrase('Shortcut saved')); },
};
// The two forms of MFA send only the code; the refusal (wrong code, lock) appears in the dialogue itself.
async function mfaSubmit(form, path, done) {
  const o = dialog(); if (o?.kind !== 'mfa' || o.saving) return;
  let code;
  try { code = mfaCode(new FormData(form).get('code')); } catch (error) { o.error = error.message; renderOverlay(); focus('[data-focus="sr-mfa-code"]'); return; }
  o.saving = true; o.error = null; renderOverlay();
  try { const result = await mfaMutation(path, {code}); if (dialog() === o) { o.saving = false; done(o, result); } }
  catch (error) { if (dialog() === o) { o.saving = false; o.error = mfaError(error); renderOverlay(); focus('[data-focus="sr-mfa-code"]'); } }
}
export const SRS = {
  srSupportOn(form) { return SRA.srSupportOnConfirm(form); },
  srMfaConfirm(form) { return mfaSubmit(form, '/auth/mfa/confirm', (o, result) => { Object.assign(o, {step: 'codes', codes: result.recoveryCodes, saved: false, enroll: null}); renderOverlay(); focus('[data-focus="sr-mfa-saved"]'); }); },
  srMfaDisable(form) { return mfaSubmit(form, '/auth/mfa/disable', () => { closeDialog(); toast(tr('mfa.disabled')); focus('[data-focus="sr-mfa"]'); }); },
  async srThemeSave(form) {
    const o = dialog(), u = srState(); if (!o || o.saving || o.kind !== 'dashboardTheme' || u.section !== 'workspace-appearance' || !u.data) return;
    const data = Object.fromEntries(new FormData(form));
    o.draft = {...o.draft, ...data};
    let theme;
    try { theme = dashboardThemeBody(o.draft); } catch (error) { o.error = error.message; renderOverlay(); return; }
    o.saving = true; o.error = null; renderOverlay();
    try { u.data = await workspaceSettingsApi.save(u.data, {dashboardTheme: theme}); closeDialog(); toast(tr('settings.themeSaved')); render(); focus('[data-focus="sr-theme-edit"]'); }
    catch (error) {
      if (dialog() !== o) return;
      o.saving = false; o.error = error.message; renderOverlay();
      if ([409, 412].includes(error?.status)) { try { u.data = await workspaceSettingsApi.get(); render(); } catch { /* keeps what is shown */ } }
    }
  },
  async srMapDownload(form){const u=srState();if(u.busy)return;u.busy=true;u.error=null;const id=new FormData(form).get('catalogId');render();try{await mapRegionsApi.download(id);await reload();}catch(e){u.error=e.message;}finally{u.busy=false;render();}},
  async srMapImport(form){
    const u=srState();if(u.busy)return;const data=Object.fromEntries(new FormData(form)),file=u.regionFile;
    if(!file){u.error=phrase('Choose a PMTiles file first.');render();return;}
    const sha256=String(data.sha256).toLowerCase(),name=String(data.name).trim();
    const current=u.data.items.find(r=>r.state==='uploading'&&r.name===name&&r.sha256===sha256&&r.bytes===file.size);
    u.busy=true;u.error=null;render();
    const showing=()=>active()&&wantedSection()==='workspace-maps'&&u.section==='workspace-maps';
    try{await mapRegionsApi.upload(file,name,sha256,current,r=>{if(!showing()||!u.data?.items)return;const found=u.data.items.findIndex(v=>v.id===r.id);if(found<0)u.data.items.push(r);else u.data.items[found]=r;render();});u.regionFile=null;u.regionDraft={};if(showing())await reload();}
    catch(e){if(showing()){await reload();u.error=e.message;}}finally{u.busy=false;render();}
  },
  async srDestSave(form) {
    const o = dialog(), u = srState(); if (!o || o.saving) return;
    const draft = {...o.draft, ...Object.fromEntries(new FormData(form))};
    o.draft = draft; o.saving = true; o.error = null; o.warning = false; renderOverlay();
    try {
      const item = o.mode === 'edit' ? destination(o.id) : null;
      if (o.mode === 'edit' && !item) throw new Error(phrase('This destination no longer exists.'));
      const saved = item ? await notificationsApi.update(item, draft) : await notificationsApi.create(draft);
      closeDialog(); toast(item ? phrase('Destination saved') : phrase('Destination created')); void saved; await reload();
    } catch (error) {
      if (dialog() !== o) return;
      o.saving = false; o.error = error.message;
      // The server answers 503 without a code when the gateway refuses the host (DATACUBE_NOTIFICATION_HOSTS).
      if (error?.status === 503) { o.error = errorText('destination_denied', hostOf(draft)); o.warning = true; }
      if ([409, 412].includes(error?.status)) o.error += phrase(' The list was reloaded; try again.');
      renderOverlay(); if ([409, 412].includes(error?.status)) void reload();
    }
  },
  async srLabelSave(form) {
    const u = srState(); if (u.section !== 'workspace-appearance') return;
    const data = Object.fromEntries(new FormData(form)), text = String(data.text ?? '').trim();
    u.labelDraft = {text: String(data.text ?? ''), color: String(data.color || 'default')};
    const ok = await saveWorkspace({label: text ? {text, color: u.labelDraft.color} : null}, tr(text ? 'settings.labelSaved' : 'settings.labelRemoved'), state => { state.editLabel = false; });
    if (ok) focus('[data-focus="sr-label-edit"]');
  },
  // Notifications › Operational emails (DAT-248, SET-28).
  async srOpEmailSave(form) {
    const u = srState(); if (u.section !== 'workspace-notifications' || !u.ws) return;
    const email = String(new FormData(form).get('email') ?? '').trim().toLowerCase();
    u.opEmailDraft = email;
    const list = [...(u.ws.operationalEmails || [])];
    if (list.includes(email)) { u.error = tr('settings.opEmailDuplicate'); render(); return; }
    const ok = await saveWorkspace({operationalEmails: [...list, email]}, tr('settings.opEmailSaved'), state => { state.addOpEmail = false; state.opEmailDraft = undefined; });
    if (ok) focus('[data-focus="sr-op-email-add"]');
  },
  // Development (DAT-272, SET-03): Git URL allow list permission e Git URL allow list.
  async srGitPermSave(form) {
    const u = srState(); if (u.section !== 'workspace-development') return;
    const value = String(new FormData(form).get('gitUrlAllowlistPermission') ?? '');
    await saveWorkspace({gitUrlAllowlistPermission: value}, tr('settings.gitPermissionSaved'), state => { state.gitPermDraft = undefined; });
    focus('[data-focus="sr-git-permission"]');
  },
  async srGitListSave(form) {
    const u = srState(); if (u.section !== 'workspace-development') return;
    const list = String(new FormData(form).get('gitUrlAllowlist') ?? '').split(',').map(value => value.trim()).filter(Boolean);
    const ok = await saveWorkspace({gitUrlAllowlist: list}, tr('settings.gitAllowlistSaved'), state => { state.editGitList = false; state.gitListDraft = undefined; });
    if (ok) focus('[data-focus="sr-git-list-edit"]');
  },
  // Workspace admin > Compute: the query limits (queryLimits of /v1/workspace-settings); the body is validated before it leaves.
  async srLimitsSave(form) {
    const u = srState(); if (u.section !== 'workspace-compute') return;
    const data = new FormData(form);
    await saveWorkspace({timeoutSeconds: Number(data.get('timeoutSeconds')), maxRows: Number(data.get('maxRows'))}, phrase('Query limits saved.'));
    focus('[data-focus="sr-limits"]');
  },
  async srCatalogSave(form) {
    const u = srState(); if (u.section !== 'workspace-advanced') return;
    const name = String(new FormData(form).get('defaultCatalog') ?? '').trim();
    await saveWorkspace({defaultCatalog: name}, tr('settings.catalogSaved'), state => { state.catalogDraft = undefined; });
    focus('[data-focus="sr-catalog"]');
  },
  async srRestrictSave() {
    const o = dialog(), u = srState(); if (!o || o.saving || o.kind !== 'restrictGroups' || !u.ws || !o.groups) return;
    const selected = o.selected.filter(id => o.groups.some(group => group.id === id));
    o.saving = true; o.error = null; renderOverlay();
    try { u.ws = await workspaceSettingsApi.save(u.ws, {restrictSharingGroups: selected}); closeDialog(); toast(tr('settings.restrictSaved')); render(); focus('[data-focus="sr-restrict-groups"]'); }
    catch (error) {
      if (dialog() !== o) return;
      o.saving = false; o.error = error.message; renderOverlay();
      if ([409, 412].includes(error?.status)) { try { u.ws = await workspaceSettingsApi.get(); render(); } catch { /* keeps what is shown */ } }
    }
  },
  async srTokenPermsSave(form) {
    const o = dialog(), u = srState(); if (!o || o.saving || o.kind !== 'tokenPerms' || !u.ws) return;
    if (!o.groups) return; void form;
    const known = id => id === 'users' || id === 'admin' || o.groups.some(group => group.id === id);
    const selected = o.selected.includes('users') ? ['users'] : o.selected.filter(known);
    o.saving = true; o.error = null; renderOverlay();
    try { u.ws = await workspaceSettingsApi.save(u.ws, {tokenUsers: selected}); closeDialog(); toast(tr('settings.tokenPermsSaved')); render(); }
    catch (error) {
      if (dialog() !== o) return;
      o.saving = false; o.error = error.message; renderOverlay();
      if ([409, 412].includes(error?.status)) { try { u.ws = await workspaceSettingsApi.get(); render(); } catch { /* keeps what is shown */ } }
    }
  },
  async srNameSave(form) {
    const u = srState(); if (u.busy || u.section !== 'workspace-appearance') return;
    const data = Object.fromEntries(new FormData(form));
    u.busy = true; u.error = null; render();
    try { u.data = await workspaceSettingsApi.save(u.data, {name: data.name}); u.editName = false; toast(phrase('Workspace name saved')); }
    catch (error) {
      u.error = error.message;
      if (error?.status === 409 || error?.status === 412) { try { u.data = await workspaceSettingsApi.get(); u.error += phrase(' The latest values were loaded.'); } catch { /* keeps what is shown */ } }
    }
    u.busy = false; render();
  },
};
