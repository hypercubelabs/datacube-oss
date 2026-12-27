// DAT-207 / DAT-231: work connectors (Gmail, Calendar, Drive, GitHub, Slack, Microsoft 365, Atlassian) for Customizations > Connectors. Everything here reads and writes the server; nothing is kept in the browser.
// The OAuth token never reaches the browser: "Connect" only asks the server for the provider URL and navigates to it. The client secret is write-only.
import {phrase} from '../core/i18n.js';
import {request, segment} from '../real/api.js';

export const STATUS_LABEL = Object.freeze({connected: phrase('Connected'), expired: phrase('Reconnect'), available: phrase('Connect'), off: phrase('Not turned on'), blocked: phrase('Blocked by admin')});
// One card per connector; Gmail, Calendar and Drive each have their own Connect and their own admin switch (they only share the Google OAuth app).
export const PROVIDER_OF = Object.freeze({Gmail: 'gmail', 'Google Calendar': 'calendar', 'Google Drive': 'drive', GitHub: 'github', Slack: 'slack', 'Microsoft 365': 'microsoft', Atlassian: 'atlassian'});
export const TITLE_OF = Object.freeze(Object.fromEntries(Object.entries(PROVIDER_OF).map(([title, id]) => [id, title])));

// request() answers {body, etag, status}; the screen wants the body.
const call = async (path, options) => (await request(path, options)).body;
const listOf = body => { if (!body || !Array.isArray(body.items)) throw new Error(phrase('The server returned an incompatible answer.')); return body.items; };

export const connectorsApi = {
  list: async () => ({items: listOf(await call('/v1/tess/connectors'))}),
  async settings() {
    try { return {admin: true, items: listOf(await call('/v1/tess/connector-settings'))}; }
    catch (error) { if (error?.status === 403) return {admin: false, items: []}; throw error; }
  },
  start: provider => call(`/v1/work-connections/${segment(provider)}/start`),
  disconnect: provider => call(`/v1/work-connections/${segment(provider)}`, {method: 'DELETE'}),
  saveApp: (provider, body) => call(`/v1/tess/connector-settings/${segment(provider)}/app`, {method: 'PUT', body}),
  setEnabled: (provider, enabled) => call(`/v1/tess/connector-settings/${segment(provider)}/enabled`, {method: 'PUT', body: {enabled}}),
};

export function appBody(form) {
  const clientId = String(form.clientId ?? '').trim(), clientSecret = String(form.clientSecret ?? '').trim(), redirectUri = String(form.redirectUri ?? '').trim();
  if (!clientId) throw new Error(phrase('Type the client ID of the OAuth app.'));
  if (!clientSecret) throw new Error(phrase('Paste the client secret. It goes straight to the vault and is never shown again.'));
  if (!/^https?:\/\//i.test(redirectUri)) throw new Error(phrase('Type the redirect URL registered in the OAuth app.'));
  return {clientId, clientSecret, redirectUri};
}
export const connectorError = error => error?.status === 403 ? phrase('This connector is not turned on, is blocked by your admin, or you are not allowed to do this.')
  : error?.status === 422 ? phrase('Save the OAuth app first (client ID, secret and redirect URL), then turn the connector on.')
  : error?.status === 503 ? phrase('The vault or the provider is not available right now. Try again later.')
  : error?.message || phrase('The action did not complete.');
export const returnMessage = (connector, result) => result === 'connected' ? phrase`${TITLE_OF[connector] ?? phrase('The connector')} connected.` : result === 'denied' ? phrase('The connection was cancelled at the provider. Nothing was connected.') : '';
