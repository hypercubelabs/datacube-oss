import type { Catalog, CatalogRequest, CatalogWorkspaces, CatalogWorkspacesRequest } from '../generated/types.ts';
import type { ListOptions } from '../pagination.ts';
import { Service, seg } from './base.ts';

export interface UpdateOptions {
  /** New description; `null` clean. */
  description: string | null;
  /** Explicit If-Match. Without it, SDK reads the current ETag before recording. */
  etag?: string | undefined;
}

/** `w.catalogs`: Catalogs (Datacube Catalog of Databricks). */
export class CatalogsService extends Service {
  list(options?: ListOptions): AsyncGenerator<Catalog, void, undefined> {
    return this.paged<Catalog>('/v1/catalogs', options);
  }

  async get(name: string): Promise<Catalog> {
    return (await this.client.request<Catalog>({ method: 'GET', path: `/v1/catalogs/${seg(name)}` })).data;
  }

  async create(body: CatalogRequest): Promise<Catalog> {
    return (await this.client.request<Catalog>({ method: 'POST', path: '/v1/catalogs', body })).data;
  }

  async update(name: string, options: UpdateOptions): Promise<Catalog> {
    const path = `/v1/catalogs/${seg(name)}`;
    const etag = await this.resolveEtag(options.etag, path);
    return (await this.client.request<Catalog>({ method: 'PUT', path, body: { description: options.description }, etag })).data;
  }

  /** Deletes the catalog; `force` also deletes the content. */
  async delete(name: string, options: { force?: boolean | undefined; etag?: string | undefined } = {}): Promise<void> {
    const path = `/v1/catalogs/${seg(name)}`;
    await this.guarded('DELETE', path, path, { etag: options.etag, query: { force: options.force === undefined ? undefined : String(options.force) } });
  }

  /** In which workspaces the catalog appears. */
  async getWorkspaces(name: string): Promise<CatalogWorkspaces> {
    return this.call<CatalogWorkspaces>('GET', `/v1/catalogs/${seg(name)}/workspaces`);
  }

  async updateWorkspaces(name: string, body: CatalogWorkspacesRequest, options: { etag?: string | undefined } = {}): Promise<CatalogWorkspaces> {
    const path = `/v1/catalogs/${seg(name)}/workspaces`;
    return this.guarded<CatalogWorkspaces>('PUT', path, path, { etag: options.etag, body });
  }
}
