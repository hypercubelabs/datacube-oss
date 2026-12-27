// DAT-206: MCP servers governed by the workspace admin (Customizations > MCP servers). Everything here reads and writes the server; nothing is kept in the browser.
// Admin routes answer 403 to other people; the screen then shows only the person's own requests. The credential is write-only: it is sent once and never shown again.
import {phrase} from '../core/i18n.js';
import {request, segment} from '../real/api.js';

const key = () => crypto.randomUUID();
// request() answers {body, etag, status}; the screen wants the body. Reading the answer itself (not .body) left the lists undefined and the page stuck on its loading squares.
const call = async (path, options) => (await request(path, options)).body;
const listOf = body => { if (!body || !Array.isArray(body.items)) throw new Error(phrase('The server returned an incompatible answer.')); return body.items; };
export const RISKS = Object.freeze(['low', 'medium', 'high']);
export const CLASSES = Object.freeze(['public', 'internal', 'restricted']);
export const AUTH_KINDS = Object.freeze({none: phrase('No authentication'), service_credential: phrase('Service credential (vault)'), person_oauth: phrase('Per-person token')});
export const CALL_STATES = Object.freeze({proposed: phrase('Waiting for your approval'), executing: phrase('Running'), succeeded: phrase('Done'), failed: phrase('Failed'), cancelled: phrase('Cancelled'), rejected: phrase('Rejected'), effect_uncertain: phrase('Result unknown'), reconciled_applied: phrase('Confirmed: applied'), reconciled_not_applied: phrase('Confirmed: not applied')});

export const mcpApi = {
  async servers() {
    // The list answers every person with the servers they may see (those registered in a schema); canRegister tells the admin controls apart.
    try { const body = await call('/v1/tess/mcp-servers'); return {admin: body?.canRegister === true, items: listOf(body)}; }
    catch (error) { if (error?.status === 403) return {admin: false, items: []}; throw error; }
  },
  detail: id => call(`/v1/tess/mcp-servers/${segment(id)}`),
  create: body => call('/v1/tess/mcp-servers', {method: 'POST', body, key: key()}),
  sync: id => call(`/v1/tess/mcp-servers/${segment(id)}/sync`, {method: 'POST', body: {}, key: key(), timeout: 120000}),
  setState: (id, state) => call(`/v1/tess/mcp-servers/${segment(id)}/state`, {method: 'PUT', body: {state}}),
  connect: (id, credential) => call(`/v1/tess/mcp-servers/${segment(id)}/connection`, {method: 'PUT', body: {credential}}),
  review: (id, tool, body) => call(`/v1/tess/mcp-servers/${segment(id)}/tools/${encodeURIComponent(tool)}/review`, {method: 'PUT', body}),
  enable: (id, tool, enabled) => call(`/v1/tess/mcp-servers/${segment(id)}/tools/${encodeURIComponent(tool)}/enabled`, {method: 'PUT', body: {enabled}}),
  calls: async () => ({items: listOf(await call('/v1/tess/mcp-calls'))}),
  decide: (id, op, body = {}) => call(`/v1/tess/mcp-calls/${segment(id)}/${op}`, {method: 'POST', body, key: key(), timeout: 120000}),
};

// What the form sends. The server validates again; this only keeps obvious mistakes from leaving the screen.
export function serverBody(form) {
  const name = String(form.name ?? '').trim(), url = String(form.url ?? '').trim();
  const egressDomains = String(form.domains ?? '').split(/[\s,]+/).map(item => item.trim().toLowerCase()).filter(Boolean);
  if (!name) throw new Error(phrase('Type a name for the server.'));
  if (!/^https?:\/\//i.test(url)) throw new Error('Type the server address, starting with https://');
  if (!egressDomains.length) throw new Error(phrase('List at least one allowed domain (the server host must be in it).'));
  const authKind = form.authKind in AUTH_KINDS ? form.authKind : 'none';
  const body = {name, url, authKind, egressDomains};
  // Optional location: with both, the server is registered in that schema (catalog.schema.name) and the admin becomes its owner.
  const catalog = String(form.catalog ?? '').trim(), schema = String(form.schema ?? '').trim();
  if (catalog || schema) {
    if (!catalog || !schema) throw new Error(phrase('Type both the catalog and the schema, or leave both empty.'));
    if (!/^[a-z0-9][a-z0-9_-]{0,62}$/.test(name)) throw new Error(phrase('A server in a schema needs a name in lowercase letters, numbers, underscores and hyphens (up to 63 characters).'));
    body.catalog = catalog; body.schema = schema;
  }
  if (authKind === 'service_credential') {
    if (!String(form.credential ?? '').trim()) throw new Error(phrase('Paste the service credential. It goes straight to the vault and is never shown again.'));
    body.credential = String(form.credential).trim();
  }
  return body;
}
export function reviewBody(tool, form) {
  const description = String(form.description ?? '').trim();
  if (!description) throw new Error(phrase('Write what this tool does, in your own words. This is the only description the model sees.'));
  const mode = form.mode === 'write' ? 'write' : 'read';
  return {digest: tool.schemaDigest, description: description.slice(0, 300), risk: RISKS.includes(form.risk) ? form.risk : 'low', mode, approvalRequired: mode === 'write' ? true : form.approvalRequired === true, classification: CLASSES.includes(form.classification) ? form.classification : 'internal', enabled: form.enabled !== false};
}
export const mcpError = error => error?.status === 409 ? phrase('The server changed since you looked. It was reloaded; review again.')
  : error?.status === 403 ? phrase('Only a workspace admin can do this.')
  : error?.status === 422 ? phrase('The address is not allowed: use https and list the server host among the allowed domains.')
  : error?.message || phrase('The action did not complete.');
