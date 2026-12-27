// Git folders and Git credentials through the real API (DAT-248, WSP-01/SQL-09; contract: GitFolder*, GitCredential*).
// The token of a credential is typed once in Settings › Linked accounts and sent once (fresh Idempotency-Key, never kept in a retry map);
// no answer of the server carriages it back. Everything else is plain request bodies, checked here before they leave the browser.
import {request, segment} from '../real/api.js';
import {t} from '../core/i18n.js';
import {GIT_PROVIDERS} from './job-bodies.js';

export {GIT_PROVIDERS};
export const providerLabel = id => (GIT_PROVIDERS.find(([value]) => value === id) || [, id || ''])[1];
const quoted = revision => `"${revision}"`;
const fail = key => { throw new Error(t(key)); };

// Git provider guessed from the repository URL, like the Create Git folder dialog of the reference product does (null: the person chooses).
export function providerFromUrl(url) {
  let host;
  try { host = new URL(String(url ?? '').trim()).hostname.toLowerCase(); } catch { return null; }
  if (host === 'github.com' || host.endsWith('.github.com')) return 'gitHub';
  if (host === 'gitlab.com') return 'gitLab';
  if (host === 'bitbucket.org') return 'bitbucketCloud';
  if (host === 'dev.azure.com' || host.endsWith('.visualstudio.com')) return 'azureDevOpsServices';
  if (/^git-codecommit\.[a-z0-9-]+\.amazonaws\.com$/.test(host)) return 'awsCodeCommit';
  return null;
}
// Git folder name taken from the URL: the last part of the path without .git.
export function folderNameFromUrl(url) {
  let path;
  try { path = new URL(String(url ?? '').trim()).pathname; } catch { return ''; }
  const last = path.split('/').filter(Boolean).pop() || '';
  try { return decodeURIComponent(last).replace(/\.git$/i, '').slice(0, 120); } catch { return last.replace(/\.git$/i, '').slice(0, 120); }
}
// Only https, no user name, password, port, query or fragment: the credited travel in Settings › Linked accounts, never in the URL.
export function repositoryUrl(value) {
  const text = String(value ?? '').trim();
  let url;
  try { url = new URL(text); } catch { fail('git.error.url'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash || text.length > 2048 || url.pathname.split('/').filter(Boolean).length < 2) fail('git.error.url');
  return text;
}
export function gitFolderBody({url, provider, name, parentId}) {
  const link = repositoryUrl(url);
  if (!GIT_PROVIDERS.some(([id]) => id === provider)) fail('git.error.provider');
  const title = String(name ?? '').trim();
  if (!title || title.length > 120 || /[/\\]/.test(title) || /[\u0000-\u001f\u007f]/.test(title)) fail('git.error.name');
  if (!parentId) fail('git.error.parent');
  return {url: link, provider, parentId, name: title};
}
export function credentialBody({provider, username, token, isDefault}, {editing = false} = {}) {
  const user = String(username ?? '').trim(), secret = String(token ?? '');
  if (!editing && !GIT_PROVIDERS.some(([id]) => id === provider)) fail('git.error.provider');
  if (!user || user.length > 256 || /[\u0000-\u001f\u007f]/.test(user)) fail('git.error.username');
  if (!editing || secret) { if (!secret || secret.length > 4096 || !/^[\x21-\x7e]+$/.test(secret)) fail('git.error.token'); }
  return editing ? {username: user, ...(secret ? {token: secret} : {}), ...(isDefault ? {isDefault: true} : {})} : {provider, username: user, token: secret, ...(isDefault ? {isDefault: true} : {})};
}
// Branch names follow git check-ref-format (the server checks the same rules).
export function branchName(value) {
  const name = String(value ?? '').trim();
  if (!name || name.length > 255 || /(^[-/.])|[\s~^:?*[\\\u0000-\u001f\u007f]|\.\.|@\{|\/\/|\.lock$|[/.]$/.test(name) || name === '@') fail('git.error.branch');
  return name;
}
export function commitBody({message, description}) {
  const title = String(message ?? '').trim(), more = String(description ?? '').trim();
  if (!title) fail('git.error.message');
  if (title.length > 4000 || more.length > 16000) fail('git.error.messageLength');
  return {message: title, ...(more ? {description: more} : {})};
}
// Short letter of a change, as the Git dialog lists it.
export const changeMark = change => ({added: 'A', modified: 'M', deleted: 'D'})[change] || '?';
// What the screen says when the server refused: the sentence of the server when there is one (it explains Linked accounts, limits and the operator setup).
export function gitError(error) {
  if (error?.serverMessage) return error.serverMessage;
  if (error?.status === 401) return t('git.error.session');
  if (error?.status === 403) return t('git.error.forbidden');
  if (error?.status === 404) return t('git.error.notFound');
  if (error?.status === 409) return t('git.error.changed');
  return error?.message || t('git.error.failed');
}

const key = () => crypto.randomUUID();
const action = (folder, name, body) => request(`/v1/git-folders/${segment(folder.id)}/${name}`, {method: 'POST', body, etag: quoted(folder.revision), key: key()}).then(r => r.body);
export const gitApi = {
  async credentials(signal) { const body = (await request('/v1/git-credentials', {signal})).body; if (!Array.isArray(body?.items)) throw new Error(t('git.error.incompatible')); return body.items; },
  async addCredential(input) { return (await request('/v1/git-credentials', {method: 'POST', body: credentialBody(input), key: key()})).body; },
  async updateCredential(credential, input) { return (await request(`/v1/git-credentials/${segment(credential.id)}`, {method: 'PATCH', body: credentialBody(input, {editing: true}), etag: quoted(credential.revision), key: key()})).body; },
  async setDefault(credential) { return (await request(`/v1/git-credentials/${segment(credential.id)}`, {method: 'PATCH', body: {isDefault: true}, etag: quoted(credential.revision), key: key()})).body; },
  async removeCredential(credential) { return (await request(`/v1/git-credentials/${segment(credential.id)}`, {method: 'DELETE', etag: quoted(credential.revision), key: key()})).body; },
  async create(input) { return (await request('/v1/git-folders', {method: 'POST', body: gitFolderBody(input), key: key(), timeout: 180000})).body; },
  async get(id, signal) { return (await request(`/v1/git-folders/${segment(id)}`, {signal, timeout: 120000})).body; },
  async containing(assetId, signal) { const body = (await request(`/v1/git-folders?containing=${encodeURIComponent(assetId)}`, {signal, timeout: 120000})).body; return Array.isArray(body?.items) ? body.items[0] ?? null : null; },
  async branches(folder, signal) { return (await request(`/v1/git-folders/${segment(folder.id)}/branches`, {signal, timeout: 120000})).body; },
  pull: (folder, strategy) => action(folder, 'pull', strategy ? {strategy} : {}),
  checkout: (folder, branch) => action(folder, 'checkout', {branch: branchName(branch)}),
  createBranch: (folder, name, base) => action(folder, 'branches', {name: branchName(name), base: branchName(base)}),
  commit: (folder, input) => action(folder, 'commit', commitBody(input)),
  reset: (folder, branch) => action(folder, 'reset', {branch: branchName(branch)}),
};
