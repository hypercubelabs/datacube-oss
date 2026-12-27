// User preferences (GET/PUT /v1/preferences) and workspace settings (GET/PUT /v1/workspace-settings, admins only).
// Pure body builders are exported so the tests can validate them against the v1 schemas.
import {request, change} from '../real/api.js';
import {setUserPrefs} from '../core/theme.js';
import {sessionInfo} from '../core/session-info.js';
import {phrase, locale, resolveLocale, setLocale} from '../core/i18n.js';
import {rememberLocale} from '../core/start-locale.js';

import {THEMES, DATE_FORMATS, LOCALES, SHORTCUTS, zones, preferencesBody, workspaceSettingsBody, purgeBody} from './preferences-bodies.js';
export {THEMES, DATE_FORMATS, LOCALES, SHORTCUTS, zones, preferencesBody, workspaceSettingsBody};
const etagOf = result => result.etag || `"${result.body.revision}"`;
const wrap = result => ({...result.body, etag: etagOf(result)});
// Interface language: the person's choice wins; no choice (standard server document, revision 1 in English) is the browser.
// Workspace pattern enters here when the server starts saving it.
const hasDefaultLocale = value => value.revision === 1 && value.locale === 'en';
export const applyLocale = value => setLocale(resolveLocale({preference: hasDefaultLocale(value) ? null : value.locale, browser: typeof navigator === 'undefined' ? [] : [...(navigator.languages ?? []), navigator.language]}));
export const preferencesApi = {
  async get(signal) {
    const result = await request('/v1/preferences', {signal});
    if (!result.body || typeof result.body.theme !== 'string') throw new Error(phrase('The server returned incompatible preferences.'));
    const value = wrap(result); setUserPrefs(value); applyLocale(value); return value;
  },
  // Applied at once: the theme changes before the answer comes back and returns to the old one if the server refuses.
  async save(current, patch) {
    // PUT loads the entire document. In the first save, preserve the language used on the
    // screen even if the person has changed only another preference.
    const body = preferencesBody(hasDefaultLocale(current) ? {...current, locale: locale()} : current, patch), before = current;
    setUserPrefs({...current, ...body});
    try {
      const result = await change('/v1/preferences', {method: 'PUT', body, etag: current.etag});
      const value = wrap(result); setUserPrefs(value); rememberLocale(applyLocale(value)); return value;
    } catch (error) { setUserPrefs(before); throw error; }
  },
};

export const workspaceSettingsApi = {
  async get(signal) {
    const result = await request('/v1/workspace-settings', {signal});
    if (!result.body || typeof result.body.name !== 'string') throw new Error(phrase('The server returned incompatible workspace settings.'));
    sessionInfo.setWorkspaceName(result.body.name); return wrap(result);
  },
  // Each page changes its own fields (name, label, formats, Advanced options); everything else the server keeps is sent back as it is.
  async save(current, patch) {
    const base = {name: current.name, defaultTimezone: current.defaultTimezone, timeoutSeconds: current.queryLimits.timeoutSeconds, maxRows: current.queryLimits.maxRows, trashRetentionDays: current.trashRetentionDays, creationPermissions: current.creationPermissions};
    const result = await change('/v1/workspace-settings', {method: 'PUT', body: workspaceSettingsBody({...base, ...patch}), etag: current.etag});
    // The top, Account Console and dates show what changed without reloading.
    sessionInfo.setWorkspaceName(result.body.name); sessionInfo.setWorkspaceDefaults(result.body); return wrap(result);
  },
  // Settings › Workspace admin › Advanced › Storage: definitive deletion (screen has already requested confirmation).
  async purge(target, timeframe) {
    const result = await change('/v1/workspace-settings/purge', {method: 'POST', body: purgeBody(target, timeframe), fresh: true});
    if (!result.body || typeof result.body.purged !== 'number') throw new Error(phrase('The server returned an unexpected response.'));
    return result.body;
  },
};
// Settings › Workspace admin › Notifications › "Enable default email destinations for access requests in UC" (DAT-272): is the sendToOwners
// of the metastore in GET/PUT /v1/access-request-destinations/metastore/default. Connected, the request for access to an object without
// own destination goes to the e-mail of the owner; off, goes to the default destination of the metastore. Only the administrator of the metastore reads (404).
const METASTORE_DESTINATIONS = '/v1/access-request-destinations/metastore/default';
export const accessRequestDefaultsApi = {
  async get(signal) {
    const result = await request(METASTORE_DESTINATIONS, {signal}), body = result.body;
    if (!body || !Array.isArray(body.destinations) || typeof body.sendToOwners !== 'boolean') throw new Error(phrase('The server returned incompatible access request settings.'));
    return {destinations: body.destinations, sendToOwners: body.sendToOwners, etag: etagOf(result)};
  },
  // The fates of the metastore return as they are; only the key changes.
  async setSendToOwners(current, on) {
    const result = await change(METASTORE_DESTINATIONS, {method: 'PUT', body: {destinations: current.destinations, sendToOwners: on === true}, etag: current.etag});
    return {destinations: result.body.destinations, sendToOwners: result.body.sendToOwners, etag: etagOf(result)};
  },
};
