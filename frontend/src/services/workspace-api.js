import {phrase} from '../core/i18n.js';
import {personLabel,UNKNOWN_USER} from './people.js';
// Workspace through the real API: the three reserved folders, folder contents, new folders, rename, move and delete.
// Rows here are WorkspaceEntry resources turned into the shape the Workspace screen draws. Nothing is simulated.
import {request, mutate, change, upload, fetchFile, pagePath, segment} from '../real/api.js';
import {sessionInfo} from '../core/session-info.js';

const MAX_PAGES = 20;
export const RESERVED_ROLES = Object.freeze(['root', 'users', 'shared']);
// A subject that cannot be named shows as "Unknown" in the Workspace lists.
const ownerLabel = id => { const name = personLabel(id); return name === UNKNOWN_USER ? phrase('Unknown') : name; };
const quoted = revision => `"${revision}"`;

// appKind of GET /v1/folders/{id}/items: dashboard | operational | analysis. Only dashboards have a screen today.
const appType = appKind => appKind === 'operational' ? 'Application' : appKind === 'analysis' ? 'Analysis' : 'Dashboard';

// Types that Workspace lists (DAT-100): server kind → type shown on screen (the skin changes Tess by Tess).
// DAT-248 (ACT-05): Action stored in a folder appears as "Action type"; the location changes by the Action editor (PUT /v1/action-definitions/{id}/location).
const KIND_TYPES = {'ml-experiment':'Experiment', 'migration-project':'Migration Project', folder: 'Folder', query: 'Query', app: null, notebook: 'Notebook', file: 'File', alert: 'Alert', tess_agent: 'Tess Agent', pipeline: 'ETL Pipeline', action: 'Action type'};
export function entryRow(entry) {
  if (!entry?.ref?.id || !Object.hasOwn(KIND_TYPES, entry.kind)) throw new Error(phrase('The server returned an incompatible workspace entry.'));
  // Home, Users, Shared and the root stay protected; the person's Drafts folder can be renamed, moved and processed (part 12).
  const folder = entry.kind === 'folder', reserved = !!entry.role && entry.role !== 'drafts', action = entry.kind === 'action';
  return {
    // DAT-248 (WSP-01/WSP-07): Git folder is a folder with gitFolder (provider, URL, branch); the type shown and Type › Git folders filter come from there.
    id: entry.kind === 'ml-experiment' ? 'experiment/'+entry.ref.id : entry.kind === 'migration-project' ? 'migration/'+entry.ref.id : entry.ref.id, ref: entry.ref, kind: entry.kind, type: entry.kind === 'app' ? appType(entry.appKind) : entry.kind === 'pipeline' && entry.pipelineKind === 'visual_preparation' ? 'Visual data prep' : entry.gitFolder ? 'Git folder' : KIND_TYPES[entry.kind], gitFolder: entry.gitFolder ?? null, appKind: entry.appKind ?? null, ...(entry.pipelineKind ? {pipelineKind: entry.pipelineKind} : {}), name: entry.name, parent: entry.parent?.id ?? null, parentRef: entry.parent ?? null,
    owner: ownerLabel(entry.ownerSubjectId), ownerId: entry.ownerSubjectId, createdAt: entry.createdAt ?? null, updatedAt: entry.updatedAt ?? null,
    path: entry.path ?? '', role: entry.role ?? null, revision: entry.revision, classification: entry.classification,
    deletedAt: entry.deletedAt ?? null, description: entry.description ?? null, createdBy: entry.createdBy ?? null, language: entry.language ?? null, sizeBytes: entry.sizeBytes ?? null, sharedAt: entry.sharedAt ?? null, location: entry.location ?? '',
    protected: reserved, canEdit: !reserved && !action && !['ml-experiment','migration-project'].includes(entry.kind), canCreate: folder && !['users', 'groups', 'repos'].includes(entry.role),
  };
}

export const workspaceApi = {
  // {root, home|null, shared|null}
  async roots(signal) {
    const body = (await request('/v1/workspace', {signal})).body;
    if (!body?.root) throw new Error(phrase('The server returned an incompatible workspace.'));
    const optional = value => value ? entryRow(value) : null;
    return {root: entryRow(body.root), home: optional(body.home), shared: optional(body.shared), users: optional(body.users), drafts: optional(body.drafts), groups: optional(body.groups)};
  },
  // One entry by id (a shared folder that is not reatable through the tree).
  async get(id, signal) {
    const a = (await request(`/v1/assets/${segment(id)}`, {signal})).body;
    if (!a?.ref?.id || a.kind !== 'folder') throw new Error(phrase('The server returned an incompatible workspace entry.'));
    return entryRow({...a, path: '', createdAt: null, updatedAt: null});
  },
  // Any entry by id (a query, notebook or file open in the editor): GET /v1/assets/{id} answers with its path and dates.
  async entry(id, signal) { return entryRow((await request(`/v1/assets/${segment(id)}`, {signal})).body); },
  async list(folderId, signal) {
    const items = [];
    let cursor;
    for (let n = 0; n < MAX_PAGES; n++) {
      const body = (await request(pagePath(`/v1/folders/${segment(folderId)}/items`, cursor, 200), {signal})).body;
      if (!body || !Array.isArray(body.items)) throw new Error(phrase('The server returned an incompatible folder page.'));
      items.push(...body.items.map(entryRow));
      cursor = typeof body.nextCursor === 'string' ? body.nextCursor : null;
      if (!cursor) break;
    }
    return items;
  },
  // Shared with me and Trash are their own lists. The routes below are the ones the server announces; if the contract
  // names them differently, this is the only place to change.
  async sharedWithMe(signal) { return pageOf(await request(pagePath('/v1/shared-with-me', undefined, 200), {signal})); },
  async trash(signal) { const result = await request(pagePath('/v1/trash', undefined, 200), {signal}); rememberRetention(result.body); return pageOf(result); },
  // Reads the retention period once (the Trash dialogs mention it before the Trash is opened).
  async trashRetention(signal) { if (retention.days !== null) return retention.days; rememberRetention((await request(pagePath('/v1/trash', undefined, 1), {signal})).body); return retention.days; },
  // Back to the original parent, or Home; a taken name gets " (1)". Returns the restored entry.
  async restore(row) { return entryRow((await request(`/v1/trash/${segment(row.id)}/restore`, {method: 'POST', body: {}, key: crypto.randomUUID()})).body); },
  // Permanently delete one Trash item, or empty the whole Trash. Both are final (the server writes them to the deletion ledger).
  async purge(row) { await request(`/v1/trash/${segment(row.id)}`, {method: 'DELETE'}); },
  async emptyTrash() { await request('/v1/trash', {method: 'DELETE'}); },
  async createFolder(parent, name) {
    if (!parent?.ref) throw new Error(phrase('Choose a destination folder.'));
    return entryRow((await mutate('/v1/folders', {parent: parent.ref, name: name.trim()})).body);
  },
  async patch(row, changes, {fileLanguage} = {}) {
    const result = await request(`/v1/assets/${segment(row.id)}`, {method: 'PATCH', body: changes, etag: quoted(row.revision), key: crypto.randomUUID()});
    const updated = entryRow(result.body);
    // PATCH changes the revision used in File/Notebook Save. Only one copy that already knew the previous revision advances;
    // never confirms text from another session or replaces the open draft. Query has own document ETag.
    if (['file', 'notebook'].includes(row.kind)) {
      const {store} = await import('../core/store.js');
      store.update(data => {
        for (const cached of data.resources) {
          const meta = cached.remote, file = row.kind === 'file' && ['File', 'Markdown'].includes(cached.type) && meta?.fileId === row.id;
          const notebook = row.kind === 'notebook' && cached.type === 'Notebook' && meta?.notebookId === row.id;
          if (!(file || notebook) || meta.etag !== quoted(row.revision)) continue;
          cached.name = updated.name;
          if (file && fileLanguage) cached.language = fileLanguage;
          cached.remote = {...meta, etag: quoted(updated.revision), parent: updated.parent, ...(file ? {revision: updated.revision, ref: updated.ref} : {})};
        }
      }, {fresh: true});
    }
    return updated;
  },
  rename(row, name, options) { return this.patch(row, {name: name.trim()}, options); },
  // DAT-143: renames an asset known only by its id (a saved query or a notebook open in the editor): reads its revision, then PATCH /v1/assets/{id}.
  async renameAsset(assetId, name) { const found = await request(`/v1/assets/${segment(assetId)}`); return this.rename(entryRow(found.body), name); },
  move(row, destination) { return this.patch(row, {parent: destination.ref}); },
  // Move to Trash of a query, a notebook or a dashboard (a folder uses deleteFolder). Restore, Permanently delete and Empty Trash are the Trash routes above.
  // Takes the row (its revision becomes the If-Match) or, for callers that only hold the id, the id alone.
  async trashItem(target) { const row = typeof target === 'object' ? target : {id: target}; await request(`/v1/assets/${segment(row.id)}/trash`, {method: 'POST', body: {}, etag: row.revision ? quoted(row.revision) : undefined, key: crypto.randomUUID()}); },
  // Clone (part 6): POST /v1/assets/{id}/clone → the new item. 409: the name is taken in the destination.
  async clone(source, {name, parentId, includeOutputs}) {
    const body = {name: name.trim(), parentId, ...(typeof includeOutputs === 'boolean' ? {includeOutputs} : {})};
    return entryRow((await change(`/v1/assets/${segment(source.ref?.id || source.id)}/clone`, {body, fresh: true})).body);
  },
  // Import (ask 7): a file (multipart, field "file") or a URL ({url}); both with an Idempotency-Key keep while the same attempt is repiled.
  async importFile(folderId, file, key) { const form = new FormData(); form.append('file', file, file.name); return imported(await upload(`/v1/folders/${segment(folderId)}/import`, form, {key})); },
  async importUrl(folderId, url) { return imported(await change(`/v1/folders/${segment(folderId)}/import`, {body: {url: url.trim()}, fresh: true})); },
  // Download as of a folder: dbc | source-zip | html-zip. Returns {blob, filename}.
  exportFolder(row, format) {
    if (!['dbc', 'source-zip', 'html-zip'].includes(format)) throw new Error(phrase('Unknown export format.'));
    return fetchFile(`/v1/folders/${segment(row.ref?.id || row.id)}/export?format=${format}`);
  },
  // Description of any Workspace asset (requires 11: PATCH /v1/assets/{id} {description} with the revision as If-Match. Empty text clears it.
  setDescription(row, text) { const value = String(text ?? '').trim(); return this.patch(row, {description: value || null}); },
  async deleteFolder(row) { await request(`/v1/folders/${segment(row.id)}`, {method: 'DELETE', etag: quoted(row.revision), key: crypto.randomUUID()}); },
};
const imported = result => { if (!Array.isArray(result.body?.items)) throw new Error(phrase('The server returned an incompatible import answer.')); return result.body.items.map(entryRow); };
// Trash and Shared with me items: {resource, kind, name, path, ownerSubjectId, deletedAt | sharedAt, contains}.
const listRow = item => {
  if (!item?.resource?.id || !Object.hasOwn(KIND_TYPES, item.kind)) throw new Error(phrase('The server returned an incompatible list item.'));
  return {id: item.resource.id, ref: item.resource, kind: item.kind, type: item.kind === 'app' ? appType(item.appKind) : KIND_TYPES[item.kind], appKind: item.appKind ?? null, name: item.name, path: item.path ?? '', location: item.path ?? '', owner: ownerLabel(item.ownerSubjectId), ownerId: item.ownerSubjectId, createdAt: item.createdAt ?? null, deletedAt: item.deletedAt ?? null, sharedAt: item.sharedAt ?? null, contains: item.contains ?? null, role: null, protected: false, canEdit: false, canCreate: false};
};
const retention = {days: null};
const rememberRetention = body => { const days = body?.trashRetentionDays; if (Number.isInteger(days) && days > 0) retention.days = days; };
// Days the Trash keeps items before deleting them for good; null while the server has not said (the texts then stay as they were).
export const trashRetentionDays = () => retention.days;
const pageOf = result => { if (!result.body || !Array.isArray(result.body.items)) throw new Error(phrase('The server returned an incompatible page.')); return result.body.items.map(listRow); };
// Home shows the person's e-mail as its title (the path is /Users/<e-mail>).
export const homeLabel = row => decodeURIComponent((row.path || '').split('/').filter(Boolean).pop() || '') || sessionInfo.get().email || row.name;
export const titleName = row => row.role === 'home' ? homeLabel(row) : displayName(row);
export const displayName = row => ({home: phrase('Home'), root: 'Workspace', shared: phrase('Shared'), users: phrase('Users'), repos: 'Repos'})[row.role] || row.name;
