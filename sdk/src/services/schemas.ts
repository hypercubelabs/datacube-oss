import {sdkText} from '../strings.ts';
import type { CatalogSchema } from '../generated/types.ts';
import type { ListOptions } from '../pagination.ts';
import type { UpdateOptions } from './catalogs.ts';
import { Service, seg, splitName } from './base.ts';

/** `w.schemas`: schematics. Full name is `catalogo.schema`. */
export class SchemasService extends Service {
  list(catalogName: string, options?: ListOptions): AsyncGenerator<CatalogSchema, void, undefined> {
    return this.paged<CatalogSchema>(`/v1/catalogs/${seg(catalogName)}/schemas`, options);
  }

  async get(fullName: string): Promise<CatalogSchema> {
    const [catalog, schema] = splitName(fullName, 2, sdkText.catalogSchema);
    return (await this.client.request<CatalogSchema>({ method: 'GET', path: `/v1/catalogs/${seg(catalog!)}/schemas/${seg(schema!)}` })).data;
  }

  async create(input: { name: string; catalogName: string }): Promise<CatalogSchema> {
    return (await this.client.request<CatalogSchema>({ method: 'POST', path: `/v1/catalogs/${seg(input.catalogName)}/schemas`, body: { name: input.name } })).data;
  }

  async update(fullName: string, options: UpdateOptions): Promise<CatalogSchema> {
    const [catalog, schema] = splitName(fullName, 2, sdkText.catalogSchema);
    const path = `/v1/catalogs/${seg(catalog!)}/schemas/${seg(schema!)}`;
    const etag = await this.resolveEtag(options.etag, path);
    return (await this.client.request<CatalogSchema>({ method: 'PUT', path, body: { description: options.description }, etag })).data;
  }

  /** Deletes schema; `force` also deletes the contents. */
  async delete(fullName: string, options: { force?: boolean | undefined; etag?: string | undefined } = {}): Promise<void> {
    const [catalog, schema] = splitName(fullName, 2, sdkText.catalogSchema);
    const path = `/v1/catalogs/${seg(catalog!)}/schemas/${seg(schema!)}`;
    await this.guarded('DELETE', path, path, { etag: options.etag, query: { force: options.force === undefined ? undefined : String(options.force) } });
  }
}
