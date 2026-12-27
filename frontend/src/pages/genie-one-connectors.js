// DAT-207: "Connectors" area of Customizations, reading the server. Per service: available, connected with the account, expired, off or blocked by the admin.
// Same visual as before; the old local simulation is gone. Admins also see the OAuth app and the on/off switch (read only for the model, never a secret on screen).
import {phrase} from '../core/i18n.js';
import {esc} from '../core/utils.js';
import {oi,skeleton} from '../components/genie-one-ui.js';
import {toast} from '../ui/toast.js';
import {render} from '../shell/render.js';
import {oneConnectors} from '../services/genie-one.js';
import {connectorsApi, appBody, connectorError, returnMessage, STATUS_LABEL, PROVIDER_OF, TITLE_OF} from '../services/tess-connectors-api.js';

export const connState = {status: 'idle', items: [], admin: false, settings: [], forms: {}, busy: null, error: null, returned: false};

export const connectorStatus = name => connState.items.find(item => item.service === name)?.status ?? null;
export const isConnected = name => connectorStatus(name) === 'connected';

function consumeReturn() {
  const s = connState;
  if (s.returned) return;
  s.returned = true;
  try {
    const params = new URLSearchParams(location.search), connector = params.get('connector'), result = params.get('result');
    if (!connector) return;
    const text = returnMessage(connector, result);
    if (text) toast(text, result !== 'connected');
    history.replaceState(null, '', location.pathname + location.hash);
  } catch { /* without query: nothing to show */ }
}

export async function connectorsLoad() {
  const s = connState;
  s.status = 'loading'; s.error = null; render();
  try {
    const [list, settings] = await Promise.all([connectorsApi.list(), connectorsApi.settings()]);
    s.items = list.items; s.admin = settings.admin; s.settings = settings.items; s.status = 'ready';
    for (const item of s.settings) s.forms[item.connectorId] ||= {clientId: item.clientId ?? '', clientSecret: '', redirectUri: item.redirectUri ?? item.suggestedRedirectUri};
  } catch (error) { s.status = 'error'; s.error = connectorError(error); }
  render();
  consumeReturn();
}
async function act(label, fn, done) {
  const s = connState;
  if (s.busy) return;
  s.busy = label; render();
  try { await fn(); if (done) toast(done); await connectorsLoad(); }
  catch (error) { toast(connectorError(error), true); await connectorsLoad().catch(() => {}); }
  finally { s.busy = null; render(); }
}

function button(item, meta) {
  const status = connectorStatus(item.name) ?? 'off', label = STATUS_LABEL[status] ?? phrase('Connect');
  const busy = connState.busy === 'c:' + item.name;
  if (status === 'connected') return `<button class="one-pill small" data-a="oneConnect" data-name="${esc(item.name)}"${connState.busy ? ' disabled' : ''}>${busy ? phrase('Disconnecting…') : phrase('Disconnect')}</button>`;
  if (status === 'available' || status === 'expired') return `<button class="one-pill small${status === 'expired' ? ' dark' : ''}" data-a="oneConnect" data-name="${esc(item.name)}"${connState.busy ? ' disabled' : ''}>${busy ? phrase('Opening…') : label}</button>`;
  return `<button class="one-pill small" disabled title="${esc(meta)}">${esc(label)}</button>`;
}
const note = item => {
  const found = connState.items.find(entry => entry.service === item.name);
  if (!found) return '';
  if (found.status === 'connected') return `<p class="one-mcp-note">${phrase`Connected as ${esc(found.account || phrase('your account'))}. Tess reads with your own permissions.`}</p>`;
  if (found.status === 'expired') return `<p class="one-mcp-note">${phrase`The connection expired. Reconnect to let Tess read again.`}</p>`;
  if (found.status === 'off') return `<p class="one-mcp-note">${connState.admin ? phrase('Turn it on below.') : phrase('Ask your workspace admin to turn it on.')}</p>`;
  if (found.status === 'blocked') return `<p class="one-mcp-note">${phrase`Your admin blocked this connector for Tess.`}</p>`;
  return '';
};

const APP_TITLE = {google: 'Google', github: 'GitHub', slack: 'Slack', microsoft: 'Microsoft 365', atlassian: 'Atlassian'};
function adminCard(setting) {
  const first = connState.settings.find(item => item.appId === setting.appId) ?? setting, ownsApp = first.connectorId === setting.connectorId;
  const sharedWith = connState.settings.filter(item => item.appId === setting.appId).map(item => item.title);
  const f = connState.forms[setting.connectorId] ?? {clientId: '', clientSecret: '', redirectUri: setting.suggestedRedirectUri};
  const id = esc(setting.connectorId);
  return `<div class="one-mcp-server"><div class="one-mcp-head"><strong>${esc(setting.title)}</strong><span class="one-mcp-tag${setting.enabled ? ' ok' : ''}">${setting.enabled ? phrase('On (read only)') : phrase('Off')}</span><span class="one-spacer"></span><span class="one-mcp-note">${esc(APP_TITLE[setting.appId] ?? '')} ${phrase`OAuth app ${setting.appConfigured ? phrase('saved') : phrase('not saved yet')}`}</span></div>
  <p class="one-mcp-note">${phrase`Allowed domains: ${esc(setting.domains.join(', '))}`}<br>${phrase`Read scopes: ${esc(setting.scopes.map(scope => scope.replace('https://www.googleapis.com/auth/', '')).join(', '))}`}</p>
  <div class="one-mcp-form">${ownsApp ? `<label>${phrase`Client ID`}<input data-in="connField" data-provider="${id}" data-field="clientId" value="${esc(f.clientId)}" maxlength="512" autocomplete="off"></label>
  <label>${phrase`Client secret (goes to the vault, never shown again)`}<input type="password" autocomplete="off" data-in="connField" data-provider="${id}" data-field="clientSecret" value="${esc(f.clientSecret)}" placeholder="${setting.appConfigured ? phrase('Saved. Type a new one to replace it.') : ''}"></label>
  <label>${phrase`Redirect URL registered in the OAuth app`}<input data-in="connField" data-provider="${id}" data-field="redirectUri" value="${esc(f.redirectUri)}"></label>` : `<p class="one-mcp-note">${phrase`Uses the ${esc(APP_TITLE[setting.appId] ?? '')} OAuth app saved on the ${esc(first.title)} card.`}</p>`}
  <div class="one-mcp-actions">${ownsApp ? `<button class="one-pill small dark" data-a="connAppSave" data-provider="${id}"${connState.busy ? ' disabled' : ''}>${phrase`Save OAuth app`}</button>${sharedWith.length > 1 ? `<span class="one-mcp-note">${phrase`One app for ${esc(sharedWith.join(', '))}.`}</span>` : ''}` : ''}<button class="one-pill small" data-a="connToggle" data-provider="${id}" data-on="${setting.enabled ? '0' : '1'}"${connState.busy || (!setting.appConfigured && !setting.enabled) ? ' disabled' : ''}>${setting.enabled ? phrase('Turn off') : phrase('Turn on')}</button></div></div></div>`;
}

export function connectorsPage(subnav, u) {
  const s = connState, head = `<h1 class="one-title">${phrase`Connectors`}</h1>`;
  if (s.status === 'error') return `<div class="one-split-page">${subnav}<div class="one-page">${head}<p class="one-empty-line">${esc(s.error || phrase('Unable to load connectors.'))}</p><button class="one-pill small" data-a="connReload">${phrase`Try again`}</button></div></div>`;
  const needle = (u.pages.connectors?.query || '').toLowerCase(), list = oneConnectors.list().filter(item => !needle || (item.name + item.description).toLowerCase().includes(needle));
  const cards = s.status !== 'ready' ? skeleton('cards', 6) : list.length ? `<div class="one-connectors">${list.map(item => `<div class="one-connector"><strong>${item.icon ? `<img class="one-brand" src="${esc(item.icon)}" alt="" width="18" height="18">` : '<i class="one-brand" aria-hidden="true"></i>'}${esc(item.name)}</strong><p>${esc(item.description)}</p>${note(item)}${button(item, phrase('Not available yet'))}</div>`).join('')}</div>` : `<p class="one-empty-line">${phrase`No connectors match your search.`}</p>`;
  const admin = s.status === 'ready' && s.admin ? `<div class="one-page-head"><h2 class="one-h4">${phrase`Workspace admin`}</h2></div><p class="one-mcp-note">${phrase`Connectors start off and read only. Each person connects their own account; Tess reads with that person's permissions. Each connector has its own switch; Gmail, Calendar and Drive only share the Google OAuth app.`}</p>${s.settings.map(adminCard).join('')}` : '';
  return `<div class="one-split-page">${subnav}<div class="one-page">${head}<label class="one-search">${oi('search', 18)}<input data-in="oneConnectorSearch" data-focus="oneConnectorSearch" value="${esc(u.pages.connectors?.query || '')}" placeholder="${phrase`Search connectors`}" aria-label="${phrase`Search connectors`}"></label>${cards}${admin}</div></div>`;
}

export const CONNECTOR_ACTIONS = {
  connReload() { void connectorsLoad(); },
  oneConnect(el) {
    const name = el.dataset.name, provider = PROVIDER_OF[name], status = connectorStatus(name);
    if (!provider) return;
    if (status === 'connected') {
      if (!window.confirm(phrase`Disconnect ${TITLE_OF[provider] ?? phrase('this connector')}? Access is revoked at the provider where the provider allows it and Tess stops reading right away.`)) return;
      void act('c:' + name, () => connectorsApi.disconnect(provider), phrase('Disconnected. Access was revoked.'));
      return;
    }
    void act('c:' + name, async () => { const {authorizationUrl} = await connectorsApi.start(provider); window.location.assign(authorizationUrl); }, null);
  },
  connField(el) { const f = connState.forms[el.dataset.provider]; if (f) f[el.dataset.field] = el.value; },
  connAppSave(el) {
    const provider = el.dataset.provider;
    try { const body = appBody(connState.forms[provider]); void act('app:' + provider, async () => { await connectorsApi.saveApp(provider, body); connState.forms[provider].clientSecret = ''; }, phrase('OAuth app saved. The secret is in the vault.')); }
    catch (error) { toast(error.message, true); }
  },
  connToggle(el) { const {provider, on} = el.dataset; void act('toggle:' + provider, () => connectorsApi.setEnabled(provider, on === '1'), on === '1' ? phrase('Connector turned on (read only).') : phrase('Connector turned off: Tess stops reading right away.')); },
};
