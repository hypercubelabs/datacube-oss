// Text files of the Workspace through the real API (POST /v1/files, GET/PUT /v1/files/{id}; PUT needs If-Match, 412 = changed in the meantime).
// The editor keeps a working copy as a resource of type File or Markdown with id "file-<server id>"; the saved text and its revision live on the server.
import {phrase} from '../core/i18n.js';
import {request, change, segment} from '../real/api.js';
import {resources} from './resources.js';
import {workspaceApi} from './workspace-api.js';
import {personLabel} from './people.js';

export const FILE_PREFIX = 'file-';
export const fileResourceId = serverId => FILE_PREFIX + serverId;
export const fileServerId = id => String(id).startsWith(FILE_PREFIX) ? String(id).slice(FILE_PREFIX.length) : null;
const LABEL = {python: 'Python', sql: 'SQL', scala: 'Scala', r: 'R', markdown: 'Markdown', md: 'Markdown'};
const two = n => String(n).padStart(2, '0');
// "2026-10-26 14:03:09", the stamp the reference product puts in the name of a new file.
export const fileStamp = (date = new Date()) => `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`;

function rowFrom(doc, etag, previous = {}) {
  if (!doc?.ref?.id || typeof doc.content !== 'string') throw new Error(phrase('The server returned an incompatible file.'));
  const name = doc.name || doc.asset?.name || doc.ref.id, markdown = /\.(md|markdown)$/i.test(name) || String(doc.language).toLowerCase() === 'markdown';
  const language = markdown ? 'Markdown' : LABEL[String(doc.language).toLowerCase()] ?? 'Plaintext', now = new Date().toISOString();
  return {
    id: fileResourceId(doc.ref.id), type: markdown ? 'Markdown' : 'File', name, folder: 'Home', owner: personLabel(doc.asset?.ownerSubjectId), language, content: doc.content,
    primaryCellId: 'primary', cells: [], parameters: [], comments: [], versions: [], createdAt: previous.createdAt ?? now, updatedAt: now,
    remote: {fileId: doc.ref.id, ref: doc.ref, etag, revision: doc.revision ?? null, parent: doc.asset?.parent?.id ?? null, sizeBytes: doc.sizeBytes ?? null},
  };
}
export const filesApi = {
  async create({name, parentId, content}) {
    const done = await change('/v1/files', {body: {name, parentId, ...(content ? {content} : {})}, fresh: true});
    return {doc: done.body, etag: done.etag};
  },
  async get(id, signal) { const found = await request(`/v1/files/${segment(id)}`, {signal}); return {doc: found.body, etag: found.etag}; },
  async versions(id, before) {
    const cursor = before == null ? '' : '&before=' + segment(String(before));
    return (await request(`/v1/files/${segment(id)}/versions?limit=100${cursor}`)).body;
  },
  async version(id, revision) {
    const item = (await request(`/v1/files/${segment(id)}/versions/${segment(String(revision))}`)).body;
    if (item?.revision !== revision || typeof item.content !== 'string') throw new Error(phrase('The server returned an incompatible file.'));
    return item;
  },
  async save(id, content, etag) {
    const done = await change(`/v1/files/${segment(id)}`, {method: 'PUT', body: {content}, etag, fresh: true});
    return {doc: done.body, etag: done.etag};
  },
};
export const fileRemote = {
  isRemote: id => !!resources.get(id)?.remote?.fileId,
  async open(id) {
    if (this.isRemote(id)) return id;
    const sid = fileServerId(id);
    if (!sid) throw new Error(phrase('This file is unavailable.'));
    const {doc, etag} = await filesApi.get(sid);
    resources.adoptRemote(rowFrom(doc, etag));
    return id;
  },
  // Create > File / Create > Markdown: exists on the server from the start, in the folder the person is looking at (Home when none).
  async create(kind, parentId, language = 'Python') {
    if (kind !== 'Markdown' && !['Python', 'SQL'].includes(language)) throw new Error(phrase('Choose Python or SQL.'));
    let parent = parentId;
    if (!parent) parent = (await workspaceApi.roots()).home?.id;
    if (!parent) throw new Error(phrase('Your Home folder is unavailable.'));
    const name = kind === 'Markdown' ? phrase`New Markdown ${fileStamp()}.md` : phrase`New File ${fileStamp()}.${language === 'SQL' ? 'sql' : 'py'}`;
    const {doc, etag} = await filesApi.create({name, parentId: parent});
    const row = rowFrom(doc, etag);
    resources.adoptRemote(row);
    return row.id;
  },
  // Rename… of the editor: the name is the one of the workspace asset (PATCH /v1/assets/{id}). The language follows the extension,
  // and the new revision of the asset becomes the If-Match of the next save.
  async rename(id, name) {
    const meta = resources.get(id)?.remote;
    if (!meta?.fileId) throw new Error(phrase('This file is unavailable.'));
    const next = String(name ?? '').trim();
    if (!next) throw new Error(phrase('Enter a name.'));
    if (next.length > 128 || /[\\/\0-\x1f]/.test(next)) throw new Error(phrase('Use at most 128 characters, without slashes.'));
    await workspaceApi.renameAsset(meta.fileId, next);
    const {doc, etag} = await filesApi.get(meta.fileId), row = rowFrom(doc, etag);
    resources.update(id, {name: row.name, type: row.type, language: row.language});
    resources.adoptRemote({id, remote: {...meta, etag, revision: doc.revision ?? meta.revision}});
    return row.name;
  },
  async setLanguage(id, language) {
    const {name, remote} = resources.get(id) ?? {};
    if (!remote?.fileId || !remote.etag || !/\.(py|sql)$/i.test(name) || !['Python', 'SQL'].includes(language)) {
      throw new Error(phrase('Choose Python or SQL for a code file.'));
    }
    const extension = language === 'SQL' ? '.sql' : '.py';
    await workspaceApi.rename({id: remote.fileId, kind: 'file', revision: remote.revision}, name.replace(/\.(py|sql)$/i, extension), {fileLanguage: language});
  },
  // Saves the text (If-Match: the revision read last). A 412 means someone else saved first; the draft stays in the editor.
  async save(id, content) {
    const meta = resources.get(id)?.remote;
    if (!meta?.fileId) throw new Error(phrase('This file is unavailable.'));
    if (!meta.etag) throw new Error(phrase('Reopen the file to obtain its revision.'));
    const {doc, etag} = await filesApi.save(meta.fileId, content, meta.etag);
    resources.adoptRemote({id, name: doc.name || doc.asset?.name || resources.get(id).name, remote: {...meta, etag, revision: doc.revision ?? meta.revision, sizeBytes: doc.sizeBytes ?? meta.sizeBytes}});
    return doc;
  },
};
