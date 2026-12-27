// Volumes through the real API (contract: Volume, VolumeRequest, VolumeEntry, DirectoryRequest, UploadRequest, UploadCompleteRequest).
// Every request and body of the volume screens lives here. Writes carry an Idempotency-Key and an If-Match: the volume revision
// for creating directories, deleting entries and opening an upload, and the upload revision for parts, completion and abort.
import {request, change, pagePath, segment, fetchFile} from '../real/api.js';
import {phrase, t} from '../core/i18n.js';
import {personLabel, loadPeople} from './people.js';

export const MAX_FILE_BYTES = 16 * 1024 * 1024;
export const MAX_VOLUME_BYTES = 256 * 1024 * 1024;
export const PART_BYTES = 1024 * 1024;
export const VOLUME_NAME = /^[a-z0-9][a-z0-9_]{0,62}$/;

const MAX_PAGES = 20;
const text = value => { const t = String(value ?? '').trim(); return t ? t : null; };

// External volume (CAT-26): the path is the external location URL plus an optional subpath, as in the reference product.
export const EXTERNAL_SUBPATH = /^([A-Za-z0-9_.-]+(\/[A-Za-z0-9_.-]+)*)?$/;
export function externalUrl(location, subpath) {
  const sub = String(subpath ?? '').trim().replace(/^\/+|\/+$/g, '');
  if (!EXTERNAL_SUBPATH.test(sub) || sub.split('/').some(part => part === '.' || part === '..')) throw new Error(t('externalStorage.badSubpath'));
  return String(location.url).replace(/\/+$/, '') + (sub ? '/' + sub : '');
}
export const volumeBody = ({name, comment, volumeType = 'MANAGED', location = null, subpath = ''}) => {
  if (!VOLUME_NAME.test(String(name ?? ''))) throw new Error(phrase('Use lowercase letters, numbers and underscores, starting with a letter or number (up to 63 characters).'));
  const note = text(comment);
  if (note && note.length > 1000) throw new Error(phrase('The comment can have up to 1000 characters.'));
  if (volumeType !== 'EXTERNAL') return {name, comment: note};
  if (!location) throw new Error(t('externalStorage.chooseLocation'));
  return {name, comment: note, volumeType: 'EXTERNAL', storageLocation: externalUrl(location, subpath)};
};
// Relative path of an entry: segments joined by "/", with no empty, dot, dot-dot, backslash, control or percentage segments.
export function entryPath(parent, name) {
  const leaf = String(name ?? '').trim();
  if (!leaf || leaf.length > 255 || /[\\/%\u0000-\u001f\u007f]/.test(leaf) || leaf === '.' || leaf === '..') throw new Error(phrase('Use a name without slashes, backslashes or percent signs (up to 255 characters).'));
  const full = parent ? `${parent}/${leaf}` : leaf;
  if (full.length > 1024) throw new Error(phrase('The path is too long (up to 1024 characters).'));
  return full;
}
export const directoryBody = path => ({path});
export const uploadBody = ({path, sizeBytes, contentType}) => {
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 0) throw new Error(phrase('The file size is not valid.'));
  if (sizeBytes > MAX_FILE_BYTES) throw new Error(phrase('Files can have up to 16 MiB in this installation.'));
  const type = typeof contentType === 'string' && /^[ -~]{1,255}$/.test(contentType) ? contentType : null;
  return {path, sizeBytes, contentType: type};
};
export const completeBody = parts => ({parts: parts.map(({partNumber, sha256}) => ({partNumber, sha256}))});
// All parts but the last are exactly 1 MiB; an empty file is one empty part.
export const partRanges = size => {
  const ranges = [];
  for (let start = 0; start < size; start += PART_BYTES) ranges.push([start, Math.min(size, start + PART_BYTES)]);
  return ranges.length ? ranges : [[0, 0]];
};
export async function sha256Hex(buffer) {
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}
export const volumeId = (catalog, schema, name) => `${catalog}.${schema}.${name}`;
export const volumePath = volume => `/Volumes/${volume.catalog}/${volume.schema}/${volume.name}`;
export const leafName = path => String(path).split('/').pop();
export const formatBytes = bytes => {
  if (!Number.isFinite(bytes)) return '—';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KiB', 'MiB', 'GiB'];
  let value = bytes / 1024, unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
  return `${value >= 10 ? Math.round(value) : Math.round(value * 10) / 10} ${units[unit]}`;
};
// External volume files (CAT-26): each list, download, upload and delete is an operation the server runs in the isolated machine, with the
// S3 function of Object storage, through the egress gateway and with the key of the external location's credential. The page asks for it
// and follows it until it ends. Upload up to 512 KiB per file (the input ceiling of one run); download up to 8 MiB.
export const EXTERNAL_MAX_WRITE = 512 * 1024;
export const EXTERNAL_MAX_READ = 8 * 1024 * 1024;
const OPERATION_WAIT_MS = 120000;
export function externalOperationBody(kind, {path = '', continuationToken = null, content, sha256} = {}) {
  const where = String(path ?? '');
  if (kind === 'list') return {kind, ...(where ? {path: where} : {}), ...(continuationToken ? {continuationToken} : {})};
  if (!where) throw new Error(t('externalStorage.choosePath'));
  if (kind === 'write') return {kind, path: where, content, sha256};
  if (['read', 'delete', 'create_directory', 'delete_directory'].includes(kind)) return {kind, path: where};
  throw new Error(t('externalStorage.choosePath'));
}
export function toBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let text = '';
  for (let start = 0; start < bytes.length; start += 0x8000) text += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
  return btoa(text);
}
// A finished operation that did not succeed: the outcome the S3 function reported, in words the screen can show.
export class ExternalOperationError extends Error {
  constructor(operation) { super(t(`externalStorage.outcome.${operation?.outcome || 'endpoint_unreachable'}`)); this.outcome = operation?.outcome ?? null; }
}
const externalBase = serverId => `/v1/volumes/${segment(serverId)}/external-operations`;
const operationOf = body => { if (!body?.ref?.id || !['queued', 'running', 'succeeded', 'failed'].includes(body.state)) throw new Error(t('externalStorage.badAnswer')); return body; };
const pause = (ms, signal) => new Promise((resolve, reject) => {
  const timer = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason ?? new Error('aborted')); }, {once: true});
});
// Asks for one operation (202) and follows it with GET until it ends; a failed operation becomes an ExternalOperationError.
export async function runExternal(serverId, body, {signal} = {}) {
  let operation = operationOf((await change(externalBase(serverId), {body, signal, timeout: 60000})).body);
  const until = Date.now() + OPERATION_WAIT_MS;
  for (let wait = 400; operation.state === 'queued' || operation.state === 'running'; wait = Math.min(2000, Math.round(wait * 1.5))) {
    if (Date.now() > until) throw new Error(t('externalStorage.slow'));
    await pause(wait, signal);
    operation = operationOf((await request(`${externalBase(serverId)}/${segment(operation.ref.id)}`, {signal})).body);
  }
  if (operation.state !== 'succeeded') throw new ExternalOperationError(operation);
  return operation;
}
const externalEntry = (path, kind, file = {}) => ({path, name: leafName(path), kind, sizeBytes: kind === 'file' ? file.size ?? null : null, contentType: null, updatedAt: file.lastModified ?? null, digest: null});

// What the server answers for a refusal, in words the screen can show.
export function volumeError(error) {
  const code = error?.code;
  if (error instanceof ExternalOperationError) return error.message;
  if (error?.status === 422 && code === 'capability_unsupported' && error?.details?.[0]?.field === 'credential') return t('externalStorage.noEndpoint');
  if (error?.status === 503 && code === 'dependency_unavailable') return t('externalStorage.unavailable');
  if (error?.status === 409 && error?.details?.[0]?.field === 'body.storageLocation') return t('externalStorage.overlap');
  if (error?.status === 400 && error?.details?.[0]?.field === 'body.storageLocation') return t('externalStorage.notCovered');
  if (code === 'revision_conflict' || error?.status === 409 || error?.status === 412) return phrase('The volume changed in the meantime. Refresh and try again.');
  if (error?.status === 413 || code === 'quota_exceeded' || code === 'volume_quota_exceeded') return phrase('The file or the volume is over the limit (16 MiB per file, 256 MiB per volume).');
  if (error?.status === 403) return phrase('You do not have permission to do this in this volume.');
  if (error?.status === 422 && code === 'capability_unsupported') return t('externalStorage.volumeFiles');
  return error?.message || phrase('The server did not confirm the action.');
}

const volumeRow = (item, catalog, schema) => ({
  id: volumeId(catalog, schema, item.name), name: item.name, type: 'Volume', catalog, schema, schemaName: schema, catalogName: catalog,
  fullName: volumeId(catalog, schema, item.name), volumeId: item.ref?.id ?? null, workspaceId:item.ref?.workspaceId??null, owner: personLabel(item.ownerSubjectId), ownerId: item.ownerSubjectId ?? null,
  createdAt: item.createdAt ?? null, updatedAt: item.updatedAt ?? null, comment: item.comment ?? '', description: item.comment ?? '', revision: item.revision ?? null,
  volumeType: item.volumeType === 'EXTERNAL' ? phrase('External volume') : phrase('Managed volume'), external: item.volumeType === 'EXTERNAL', storageLocation: item.storageLocation ?? null, readOnly: false,
});
const entryRow = item => ({path: item.path, name: leafName(item.path), kind: item.kind, sizeBytes: item.sizeBytes ?? null, contentType: item.contentType ?? null, updatedAt: item.updatedAt ?? null, digest:item.digest??null});
const pageOf = (body, what) => { if (!body || !Array.isArray(body.items)) throw new Error(phrase`The server returned an incompatible ${what} page.`); return body; };

export const volumesApi = {
  async selectionPage(catalog,schema,{cursor,signal}={}){
    const route=`/v1/catalogs/${segment(catalog)}/schemas/${segment(schema)}/volumes`;
    const body=pageOf((await request(pagePath(route,cursor,100),{signal})).body,'volume');
    return {items:body.items.map(item=>volumeRow(item,catalog,schema)),nextCursor:body.nextCursor||''};
  },
  async list(catalog, schema, signal) {
    await loadPeople(signal);
    const items = [];
    let cursor;
    for (let n = 0; n < MAX_PAGES; n++) {
      const body = pageOf((await request(pagePath(`/v1/catalogs/${segment(catalog)}/schemas/${segment(schema)}/volumes`, cursor, 100), {signal})).body, 'volume');
      items.push(...body.items);
      cursor = typeof body.nextCursor === 'string' ? body.nextCursor : null;
      if (!cursor) break;
    }
    return items.map(item => volumeRow(item, catalog, schema));
  },
  // A volume is shown by catalog.schema.name; its server id is found in the schema's list.
  async find(id, signal) {
    const [catalog, schema, name] = String(id).split('.');
    if (!catalog || !schema || !name) return null;
    return (await this.list(catalog, schema, signal)).find(row => row.name === name) ?? null;
  },
  async get(serverId, signal) {
    await loadPeople(signal);
    const found = await request(`/v1/volumes/${segment(serverId)}`, {signal});
    const body = found.body;
    return {...volumeRow(body, body.catalog, body.schema), etag: found.etag};
  },
  async create(catalog, schema, fields) {
    const done = await change(`/v1/catalogs/${segment(catalog)}/schemas/${segment(schema)}/volumes`, {body: volumeBody(fields)});
    return volumeRow(done.body, catalog, schema);
  },
  // Rename and Change owner (PATCH /v1/volumes/{id} with If-Match of the current revision): body {name} or {owner: {kind, id}}.
  async update(serverId, fields) {
    const body = {...(fields.name !== undefined ? {name: String(fields.name).trim()} : {}), ...(fields.owner ? {owner: {kind: fields.owner.kind, id: fields.owner.id}} : {})};
    if (body.name !== undefined && !VOLUME_NAME.test(body.name)) throw new Error(phrase('Use lowercase letters, digits and _, starting with a letter or digit (up to 63 characters).'));
    const current = await this.get(serverId);
    const done = await change(`/v1/volumes/${segment(serverId)}`, {method: 'PATCH', body, etag: current.etag});
    return volumeRow(done.body, done.body.catalog, done.body.schema);
  },
  async remove(serverId) {
    const current = await this.get(serverId);
    await change(`/v1/volumes/${segment(serverId)}`, {method: 'DELETE', etag: current.etag});
  },
  async entries(serverId, path = '', {cursor, limit = 200, signal} = {}) {
    const params = new URLSearchParams({limit: String(limit)});
    if (path) params.set('path', path);
    if (cursor) params.set('cursor', cursor);
    const body = pageOf((await request(`/v1/volumes/${segment(serverId)}/entries?${params}`, {signal})).body, 'file');
    return {items: body.items.map(entryRow), nextCursor: typeof body.nextCursor === 'string' ? body.nextCursor : null};
  },
  async makeDirectory(serverId, path) {
    const current = await this.get(serverId);
    const done = await change(`/v1/volumes/${segment(serverId)}/directories`, {body: directoryBody(path), etag: current.etag});
    return entryRow(done.body);
  },
  async removeEntry(serverId, path) {
    const current = await this.get(serverId);
    await change(`/v1/volumes/${segment(serverId)}/entries?${new URLSearchParams({path})}`, {method: 'DELETE', etag: current.etag});
  },
  fileUrl: (serverId, path) => `/v1/volumes/${segment(serverId)}/files?${new URLSearchParams({path})}`,
  // CAT-26: the same screens for an external volume, through its operations. A directory is kept in the bucket as its marker (an empty object
  // ending in /), so Create directory writes it and an empty directory can be deleted, as in the reference product (R4D).
  async externalEntries(serverId, path = '', {cursor, signal} = {}) {
    const done = await runExternal(serverId, externalOperationBody('list', {path, continuationToken: cursor}), {signal});
    const listing = done.listing ?? {folders: [], files: [], nextToken: null};
    return {items: [...listing.folders.map(folder => externalEntry(folder, 'directory')), ...listing.files.map(file => externalEntry(file.path, 'file', file))], nextCursor: typeof listing.nextToken === 'string' ? listing.nextToken : null};
  },
  async externalRead(serverId, path, {signal} = {}) {
    const done = await runExternal(serverId, externalOperationBody('read', {path}), {signal});
    const file = await fetchFile(`${externalBase(serverId)}/${segment(done.ref.id)}/content`, {signal});
    return {blob: file.blob, filename: file.filename || leafName(path)};
  },
  async externalUpload(serverId, {file, path, onProgress, signal}) {
    if (!Number.isSafeInteger(file.size) || file.size > EXTERNAL_MAX_WRITE) throw new Error(t('externalStorage.tooBig'));
    const buffer = await file.arrayBuffer();
    const done = await runExternal(serverId, externalOperationBody('write', {path, content: toBase64(buffer), sha256: await sha256Hex(buffer)}), {signal});
    onProgress?.(file.size, file.size);
    return externalEntry(done.path, 'file', {size: done.file?.size ?? file.size});
  },
  async externalRemove(serverId, path, {signal} = {}) {
    await runExternal(serverId, externalOperationBody('delete', {path}), {signal});
  },
  async externalMakeDirectory(serverId, path, {signal} = {}) {
    const done = await runExternal(serverId, externalOperationBody('create_directory', {path}), {signal});
    return externalEntry(done.path, 'directory');
  },
  async externalRemoveDirectory(serverId, path, {signal} = {}) {
    await runExternal(serverId, externalOperationBody('delete_directory', {path}), {signal});
  },
  // Sends one file in parts of up to 1 MiB and reports progress after each part. A refusal aborts the open upload.
  async upload(serverId, {file, path, onProgress, signal}) {
    const body = uploadBody({path, sizeBytes: file.size, contentType: file.type});
    const volume = await this.get(serverId, signal);
    const base = `/v1/volumes/${segment(serverId)}/uploads`;
    const opened = await change(base, {body, etag: volume.etag, signal});
    const uploadId = opened.body.ref.id, parts = [];
    let etag = opened.etag;
    try {
      for (const [index, [start, end]] of partRanges(file.size).entries()) {
        signal?.throwIfAborted();
        const chunk = await file.slice(start, end).arrayBuffer();
        const partNumber = index + 1;
        const done = await change(`${base}/${segment(uploadId)}/parts/${partNumber}`, {method: 'PUT', body: chunk, etag, signal});
        etag = done.etag ?? etag;
        parts.push({partNumber, sha256: await sha256Hex(chunk)});
        onProgress?.(end, file.size);
      }
      const finished = await change(`${base}/${segment(uploadId)}/complete`, {body: completeBody(parts), etag, signal});
      return entryRow(finished.body);
    } catch (error) {
      try { const latest = await request(`${base}/${segment(uploadId)}`); await change(`${base}/${segment(uploadId)}`, {method: 'DELETE', etag: latest.etag}); } catch { /* the server expires it in an hour */ }
      throw error;
    }
  },
};
