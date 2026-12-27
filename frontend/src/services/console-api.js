// Access tokens and service principals through the real API:
// GET/POST /v1/access-tokens, DELETE /v1/access-tokens/{id} (If-Match with the etag of the token);
// GET/POST /v1/service-principals, GET/DELETE /v1/service-principals/{id}, GET/POST .../tokens, DELETE .../tokens/{tokenId};
// GET /v1/workspace-tokens and DELETE /v1/workspace-tokens/{id}: tokens from all workspace, for the administrator.
// The secret (dcpat.*) comes once, in the answer of the POST; it is never stored here.
import {phrase} from '../core/i18n.js';
import {request, change, segment} from '../real/api.js';
import {tokenBody, principalBody} from './console-bodies.js';

const MAX_PAGES = 20;
const checkToken = token => {
  if (!token || typeof token.id !== 'string' || typeof token.name !== 'string' || !Array.isArray(token.scopes) || typeof token.etag !== 'string') throw new Error(phrase('The server returned an incompatible token.'));
  return token;
};
const checkPrincipal = item => {
  if (!item || typeof item.id !== 'string' || typeof item.name !== 'string' || typeof item.etag !== 'string') throw new Error(phrase('The server returned an incompatible service principal.'));
  return item;
};
async function all(path, check, signal) {
  const items = []; let cursor = null;
  for (let n = 0; n < MAX_PAGES; n++) {
    const body = (await request(cursor ? `${path}?cursor=${encodeURIComponent(cursor)}` : path, {signal})).body;
    if (!body || !Array.isArray(body.items)) throw new Error(phrase('The server returned an incompatible page.'));
    items.push(...body.items.map(check));
    cursor = typeof body.nextCursor === 'string' && body.nextCursor ? body.nextCursor : null;
    if (!cursor) break;
  }
  return items;
}
const created = body => {
  if (!body?.token) throw new Error(phrase('The server returned an incompatible token.'));
  return {token: checkToken(body.token), secret: body.replayed === false && typeof body.secret === 'string' ? body.secret : null, replayed: body.replayed === true};
};
export const consoleApi = {
  tokens: ({signal} = {}) => all('/v1/access-tokens', checkToken, signal),
  async createToken(fields, {signal} = {}) { return created((await change('/v1/access-tokens', {method: 'POST', body: tokenBody(fields), signal})).body); },
  async revokeToken(token, {signal} = {}) { await change('/v1/access-tokens/' + segment(token.id), {method: 'DELETE', etag: token.etag, signal}); },
  principals: ({signal} = {}) => all('/v1/service-principals', checkPrincipal, signal),
  async principal(id, {signal} = {}) { return checkPrincipal((await request('/v1/service-principals/' + segment(id), {signal})).body); },
  async createPrincipal(name, {signal} = {}) { return checkPrincipal((await change('/v1/service-principals', {method: 'POST', body: principalBody(name), signal})).body); },
  async deletePrincipal(item, {signal} = {}) { await change('/v1/service-principals/' + segment(item.id), {method: 'DELETE', etag: item.etag, signal}); },
  principalTokens: (id, {signal} = {}) => all(`/v1/service-principals/${segment(id)}/tokens`, checkToken, signal),
  async createPrincipalToken(item, fields, {signal} = {}) { return created((await change(`/v1/service-principals/${segment(item.id)}/tokens`, {method: 'POST', body: tokenBody(fields), etag: item.etag, signal})).body); },
  async revokePrincipalToken(item, token, {signal} = {}) { await change(`/v1/service-principals/${segment(item.id)}/tokens/${segment(token.id)}`, {method: 'DELETE', etag: token.etag, signal}); },
  // Settings › Workspace admin › Identity and access › Personal access tokens (only the administrator): tokens from all workspace.
  workspaceTokens: ({signal} = {}) => all('/v1/workspace-tokens', checkToken, signal),
  async revokeWorkspaceToken(token, {signal} = {}) { await change('/v1/workspace-tokens/' + segment(token.id), {method: 'DELETE', etag: token.etag, signal}); },
};
