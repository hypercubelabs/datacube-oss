import {sdkText} from '../strings.ts';
import { createHash } from 'node:crypto';
import type { Volume, VolumeEntry, VolumeUpload } from '../generated/types.ts';
import { ConfigError } from '../errors.ts';
import type { HttpClient } from '../http.ts';
import { MAX_PAGE_SIZE, paginate } from '../pagination.ts';
import type { Page } from '../pagination.ts';
import { Service, seg } from './base.ts';

/** Server limits (platform/volumes/src/paths.ts): file up to 16 MiB, part up to 1 MiB, up to 16 parts. */
export const MAX_FILE_BYTES = 16 * 1024 * 1024;
export const MAX_PART_BYTES = 1024 * 1024;

export interface VolumePath {
  catalog?: string;
  schema?: string;
  volume?: string;
  /** Path inside the volume, without bar at the beginning or end ('' = root of volume). */
  path: string;
}

/** `dc:/Volumes/<catalogo>/<schema>/<volume>/<caminho>`. Also accept `/Volumes/...` and `dbfs:/Volumes/...` (as in Databricks). */
export function parseVolumePath(uri: string): VolumePath {
  const m = /^(?:dc:|dbfs:)?\/Volumes(?:\/(.*))?$/.exec(uri.trim());
  if (!m) throw new ConfigError(`${sdkText.invalidPath}${uri}${sdkText.useDcVolumesCatalogSchemaVolumePath}`);
  const parts = (m[1] ?? '').split('/').filter(Boolean);
  const [catalog, schema, volume, ...rest] = parts;
  return { ...(catalog ? { catalog } : {}), ...(schema ? { schema } : {}), ...(volume ? { volume } : {}), path: rest.join('/') };
}

export const isVolumeUri = (value: string): boolean => /^(?:dc:|dbfs:)?\/Volumes(?:\/|$)/.test(value);

export interface FsEntry {
  /** Full path `dc:/Volumes/...`. */
  uri: string;
  name: string;
  kind: 'file' | 'directory' | 'volume' | 'schema' | 'catalog';
  sizeBytes: number | null;
  updatedAt: string | null;
}

/** `w.files`: Volume files (such as `fs`/Databricks Files). All writing reads the current volume revision and sends it to If-Match. */
export class FilesService extends Service {
  readonly #http: HttpClient;
  constructor(client: HttpClient) {
    super(client);
    this.#http = client;
  }

  async #volume(p: VolumePath): Promise<Volume> {
    if (!p.catalog || !p.schema || !p.volume) throw new ConfigError(sdkText.thePathMustReachAVolumeDc);
    for await (const v of this.paged<Volume>(`/v1/catalogs/${seg(p.catalog)}/schemas/${seg(p.schema)}/volumes`, {})) if (v.name === p.volume) return v;
    throw new ConfigError(`${sdkText.volumeNotFound}${p.catalog}.${p.schema}.${p.volume}`);
  }

  async #revisionEtag(volumeId: string): Promise<string> {
    return this.#http.readEtag(`/v1/volumes/${seg(volumeId)}`);
  }

  #entries(volumeId: string, path: string): AsyncGenerator<VolumeEntry, void, undefined> {
    return paginate<VolumeEntry>(async (cursor, limit) => (await this.#http.request<Page<VolumeEntry>>({ method: 'GET', path: `/v1/volumes/${seg(volumeId)}/entries`, query: { path: path || undefined, cursor, limit } })).data, {});
  }

  /** List: root (catalogues), catalog (schemes), schema (volumes) or the contents of a volume/pasta. */
  async ls(uri: string): Promise<FsEntry[]> {
    const p = parseVolumePath(uri);
    const base = `dc:/Volumes${[p.catalog, p.schema, p.volume].filter(Boolean).map(s => `/${s}`).join('')}${p.path ? `/${p.path}` : ''}`;
    const out: FsEntry[] = [];
    if (!p.catalog) {
      for await (const c of this.paged<{ name: string }>('/v1/catalogs', {})) out.push({ uri: `dc:/Volumes/${c.name}`, name: c.name, kind: 'catalog', sizeBytes: null, updatedAt: null });
    } else if (!p.schema) {
      for await (const s of this.paged<{ name: string }>(`/v1/catalogs/${seg(p.catalog)}/schemas`, {})) out.push({ uri: `${base}/${s.name}`, name: s.name, kind: 'schema', sizeBytes: null, updatedAt: null });
    } else if (!p.volume) {
      for await (const v of this.paged<Volume>(`/v1/catalogs/${seg(p.catalog)}/schemas/${seg(p.schema)}/volumes`, {})) out.push({ uri: `${base}/${v.name}`, name: v.name, kind: 'volume', sizeBytes: null, updatedAt: v.updatedAt });
    } else {
      const volume = await this.#volume(p);
      for await (const e of this.#entries(volume.ref.id, p.path)) {
        out.push({ uri: `dc:/Volumes/${p.catalog}/${p.schema}/${p.volume}/${e.path}`, name: e.path.split('/').at(-1)!, kind: e.kind, sizeBytes: e.sizeBytes, updatedAt: e.updatedAt });
      }
    }
    return out;
  }

  /** Contents of a file (GET /v1/volumes/{id}/files). */
  async download(uri: string): Promise<Uint8Array> {
    const p = parseVolumePath(uri);
    if (!p.path) throw new ConfigError(sdkText.provideAFilePathWithinTheVolume);
    const volume = await this.#volume(p);
    return (await this.#http.request<Uint8Array>({ method: 'GET', path: `/v1/volumes/${seg(volume.ref.id)}/files`, query: { path: p.path }, binary: true })).data;
  }

  /** Creates the folder and missing ones (`mkdir -p`). */
  async mkdir(uri: string): Promise<void> {
    const p = parseVolumePath(uri);
    if (!p.path) throw new ConfigError(sdkText.provideAFolderWithinTheVolume);
    const volume = await this.#volume(p);
    const names = p.path.split('/');
    for (let i = 0; i < names.length; i++) {
      const path = names.slice(0, i + 1).join('/');
      const parent = names.slice(0, i).join('/');
      let exists = false;
      for await (const e of this.#entries(volume.ref.id, parent)) if (e.path === path) { exists = true; break; }
      if (exists) continue;
      await this.#http.request({ method: 'POST', path: `/v1/volumes/${seg(volume.ref.id)}/directories`, body: { path }, etag: await this.#revisionEtag(volume.ref.id) });
    }
  }

  /** Remove an empty file or folder; with `recursive`, drop down by removing the contents before. */
  async rm(uri: string, options: { recursive?: boolean } = {}): Promise<void> {
    const p = parseVolumePath(uri);
    if (!p.path) throw new ConfigError(sdkText.provideAFileOrFolderWithinThe);
    const volume = await this.#volume(p);
    const remove = async (path: string): Promise<void> => {
      await this.#http.request({ method: 'DELETE', path: `/v1/volumes/${seg(volume.ref.id)}/entries`, query: { path }, etag: await this.#revisionEtag(volume.ref.id) });
    };
    const walk = async (path: string): Promise<void> => {
      for await (const e of this.#entries(volume.ref.id, path)) {
        if (e.kind === 'directory') await walk(e.path);
        await remove(e.path);
      }
    };
    if (options.recursive) await walk(p.path);
    await remove(p.path);
  }

  /**
   * * Send bytes to `uri` in parts (POST uploads, PUT parts/{n}, POST complete). Each step takes the If-Match that the server
   * requires: volume review to open upload and revision of the shipment to the parts and closing. In the middle aborts the upload.
   */
  async upload(uri: string, bytes: Uint8Array, options: { contentType?: string | undefined } = {}): Promise<VolumeEntry> {
    const p = parseVolumePath(uri);
    if (!p.path) throw new ConfigError(sdkText.provideTheDestinationFilePathWithinThe);
    if (bytes.length === 0) throw new ConfigError(sdkText.theServerDoesNotAcceptEmptyFiles);
    if (bytes.length > MAX_FILE_BYTES) throw new ConfigError(`${sdkText.fileOf}${bytes.length}${sdkText.bytesExceedsTheLimitOf}${MAX_FILE_BYTES}${sdkText.bytesPerFile}`);
    const volume = await this.#volume(p);
    const base = `/v1/volumes/${seg(volume.ref.id)}`;
    let upload = (await this.#http.request<VolumeUpload>({
      method: 'POST', path: `${base}/uploads`, body: { path: p.path, sizeBytes: bytes.length, ...(options.contentType ? { contentType: options.contentType } : {}) }, etag: await this.#revisionEtag(volume.ref.id),
    })).data;
    const uploadPath = `${base}/uploads/${seg(upload.ref.id)}`;
    try {
      const parts: { partNumber: number; sha256: string }[] = [];
      for (let offset = 0, n = 1; offset < bytes.length; offset += MAX_PART_BYTES, n++) {
        const chunk = bytes.subarray(offset, offset + MAX_PART_BYTES);
        upload = (await this.#http.request<VolumeUpload>({ method: 'PUT', path: `${uploadPath}/parts/${n}`, rawBody: chunk, etag: `"${upload.revision}"` })).data;
        parts.push({ partNumber: n, sha256: createHash('sha256').update(chunk).digest('hex') });
      }
      return (await this.#http.request<VolumeEntry>({ method: 'POST', path: `${uploadPath}/complete`, body: { parts }, etag: `"${upload.revision}"` })).data;
    } catch (error) {
      try {
        await this.#http.request({ method: 'DELETE', path: uploadPath, etag: `"${upload.revision}"` });
      } catch { /* upload expires alone */ }
      throw error;
    }
  }
}
