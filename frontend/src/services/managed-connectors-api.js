import {phrase} from '../core/i18n.js';
import { change, mutate, request, segment } from '../real/api.js';

// Text of the card that has spec but is off in this installation (module of connectors off).
export const MANAGED_OFF_TEXT = phrase('Custom connectors are turned off in this installation. An administrator can enable them.');
const registry = '/v1/managed-connectors';
const connections = '/v1/custom-connections';
export const managedConnectorsApi = {
  // {enabled, items:[{spec, enabled, reason }] }: the screen does not maintain its own list of connectors.
  registry: async signal => (await request(registry, { signal })).body,
  // Slice 3: records (once) the internal definition of generic runtime and returns it as CustomConnector.
  prepare: async id => (await mutate(`${registry}/${segment(id)}/prepare`, {})).body,
  // Slice 4 (OAuth U2M): admin status, app (client secret write-only), start of consent and disconnection. No response brings token.
  oauthStatus: async (id, signal) => (await request(`${connections}/${segment(id)}/oauth`, { signal })).body,
  oauthApp: async (id, body) => (await change(`${connections}/${segment(id)}/oauth/app`, { method: 'PUT', body, fresh: true })).body,
  oauthStart: async id => (await request(`${connections}/${segment(id)}/oauth/start`)).body,
  oauthDisconnect: async id => (await change(`${connections}/${segment(id)}/oauth`, { method: 'DELETE', fresh: true })).body,
};
// Specs executed by generic runtime (rest) or by it with OAuth (oauth-rest) token: the card opens the connection flow of the connector screen.
export const isRestSpec = spec => spec?.runtime === 'rest' || spec?.runtime === 'oauth-rest';
export const isOAuthSpec = spec => spec?.auth?.kind === 'oauth_u2m';
// Status that the screen guard: module is turned on, which card ids have spec and the specs of runtime rest per id.
// Spec unavailable (slice 8): runtime does not execute it; the card is turned off and shows the reason that comes from spec itself.
export const UNAVAILABLE_PREFIX = phrase('Not available in this installation: ');
const isUnavailable = item => item.reason === 'runtime_unavailable';
export const managedState = body => ({ enabled: body.enabled === true, ids: (body.items || []).filter(item => !isUnavailable(item)).map(item => item.spec.id), unavailable: Object.fromEntries((body.items || []).filter(isUnavailable).map(item => [item.spec.id, UNAVAILABLE_PREFIX + item.spec.unavailable])), specs: Object.fromEntries((body.items || []).filter(item => isRestSpec(item.spec)).map(item => [item.spec.id, item.spec])) });
// What is missing to the point of credential, in words (the state comes from GET .../oauth). No secret, no code.
export const OAUTH_MISSING_TEXT = Object.freeze({
  installation_origin: phrase('The installation has no public address (DATACUBE_BROWSER_ORIGIN), so the provider cannot send people back here.'),
  client_id: phrase('Enter the OAuth client ID of the app registered at the provider.'),
  client_secret: phrase('Enter the OAuth client secret; it is stored encrypted and never shown again.'),
  consent: phrase('Connect: an administrator signs in at the provider and grants the scopes below.'),
});
export const oauthMissingText = status => (status?.missing || []).map(key => OAUTH_MISSING_TEXT[key] || key);
export const OAUTH_STATE_LABEL = Object.freeze({ unconfigured: phrase('Not configured'), configured: phrase('App saved, waiting for consent'), connected: phrase('Connected'), expired: phrase('Expired: connect again'), revoked: phrase('Disconnected') });
// Return message from the provider (query oauth= and reason=, closed code): the screen shows it and clears it; never echoes code, token or order parameter.
export const OAUTH_REASON_TEXT = Object.freeze({
  oauth_exchange_failed: phrase('The provider refused the code exchange. Check the OAuth app (client ID and secret) and try again.'),
  invalid_schema: phrase('The return link was not accepted: it expired, was already used or did not come from this session. Start the connection again.'),
  dependency_unavailable: phrase('The provider could not be reached. Try again in a moment.'),
  forbidden: phrase('Only a workspace administrator can connect.'),
  not_found: phrase('The connection no longer exists.'),
});
export const oauthReturnText = (result, reason) => {
  if (result === 'connected') return phrase('Connected. The access token is stored in the vault.');
  if (result === 'denied') return phrase('The consent was cancelled at the provider. Nothing was stored.');
  if (result === 'failed') return OAUTH_REASON_TEXT[reason] || phrase('The connection could not be completed. Try again.');
  return '';
};
// Revocation that the provider did not confirm (revocation=failed): access here is over, but the concession may continue alive there.
export const OAUTH_REVOCATION_TEXT = Object.freeze({
  failed: phrase('We could not revoke access at the provider. Revoke it there or try again.'),
  unsupported: phrase('This provider has no revocation API: the access here is gone; remove the app in the provider account.'),
});
export const oauthRevocationText = status => OAUTH_REVOCATION_TEXT[status?.revocation] || '';
// Takes oauth= and reason= from the route (the message has already been shown); the rest of the Query stays as it is.
export function stripOAuthParams(hash) {
  const text = String(hash || '');
  const at = text.indexOf('?');
  if (at < 0) return text;
  const params = new URLSearchParams(text.slice(at + 1));
  params.delete('oauth'); params.delete('reason');
  const rest = params.toString();
  return text.slice(0, at) + (rest ? '?' + rest : '');
}
// App body: Trimmed values, both mandatory.
export function oauthAppBody({ clientId, clientSecret }) {
  const body = { clientId: String(clientId || '').trim(), clientSecret: String(clientSecret || '').trim() };
  if (!body.clientId || !body.clientSecret) throw new Error(phrase('Enter the client ID and the client secret.'));
  return body;
}
