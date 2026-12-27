import type { Volume, VolumeUpload } from '../generated/types.ts';
import type { ListOptions } from '../pagination.ts';
import { Service, seg } from './base.ts';

const FULL_NAME = /^[a-z0-9][a-z0-9_]*\.[a-z0-9][a-z0-9_]*\.[a-z0-9][a-z0-9_]*$/;

/** `w.volumes`: File volumes. `read` and `delete` accept the volume id or the name `catalogo.schema.volume`. */
export class VolumesService extends Service {
  list(catalogName: string, schemaName: string, options?: ListOptions): AsyncGenerator<Volume, void, undefined> {
    return this.paged<Volume>(`/v1/catalogs/${seg(catalogName)}/schemas/${seg(schemaName)}/volumes`, options);
  }

  async create(input: { catalogName: string; schemaName: string; name: string; comment?: string | null | undefined }): Promise<Volume> {
    const body: { name: string; comment?: string | null } = { name: input.name };
    if (input.comment !== undefined) body.comment = input.comment;
    return (await this.client.request<Volume>({ method: 'POST', path: `/v1/catalogs/${seg(input.catalogName)}/schemas/${seg(input.schemaName)}/volumes`, body })).data;
  }

  async read(idOrName: string): Promise<Volume> {
    const id = await this.#resolveId(idOrName);
    return (await this.client.request<Volume>({ method: 'GET', path: `/v1/volumes/${seg(id)}` })).data;
  }

  async delete(idOrName: string, options: { etag?: string | undefined } = {}): Promise<void> {
    const id = await this.#resolveId(idOrName);
    const path = `/v1/volumes/${seg(id)}`;
    const etag = await this.resolveEtag(options.etag, path);
    await this.client.request({ method: 'DELETE', path, etag });
  }

  async #resolveId(idOrName: string): Promise<string> {
    if (!FULL_NAME.test(idOrName)) return idOrName;
    const [catalog, schema, name] = idOrName.split('.') as [string, string, string];
    for await (const v of this.list(catalog, schema)) if (v.name === name) return v.ref.id;
    // Nonexistent id and nonexistent name respond equal: let the server decide (404).
    return idOrName;
  }

  /** Status of a shipment in parts (the shipment itself is `w.files.upload`). */
  async getUpload(idOrName: string, uploadId: string): Promise<VolumeUpload> {
    return this.call<VolumeUpload>('GET', `/v1/volumes/${seg(await this.#resolveId(idOrName))}/uploads/${seg(uploadId)}`);
  }
}
