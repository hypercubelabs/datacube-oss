import {sdkText} from '../strings.ts';
import type { AssetTags, SavedQuery, SavedQueryListItem, SavedQueryRequest } from '../generated/types.ts';
import type { ListOptions } from '../pagination.ts';
import { Service, seg } from './base.ts';

/** `w.queries`: Saved and versioned queries. Removal is by the asset dump (E3, workspace delete). */
export class QueriesService extends Service {
  list(options: ListOptions & { owner?: string | undefined; tag?: string | undefined } = {}): AsyncGenerator<SavedQueryListItem, void, undefined> {
    return this.paged<SavedQueryListItem>('/v1/queries', options, { owner: options.owner, tag: options.tag });
  }

  async get(queryId: string, options: { version?: number | undefined } = {}): Promise<SavedQuery> {
    return (await this.client.request<SavedQuery>({ method: 'GET', path: `/v1/queries/${seg(queryId)}`, query: { version: options.version } })).data;
  }

  /** Creates query with version 1 (POST /v1/queries:save). */
  async create(body: SavedQueryRequest): Promise<SavedQuery> {
    return (await this.client.request<SavedQuery>({ method: 'POST', path: '/v1/queries:save', body })).data;
  }

  /** New version (POST /v1/queries/{id}/versions). If-Match is the current version; without `etag`, read before. */
  async update(queryId: string, body: Omit<SavedQueryRequest, 'queryId'>, options: { etag?: string | undefined } = {}): Promise<SavedQuery> {
    const path = `/v1/queries/${seg(queryId)}`;
    const etag = await this.resolveEtag(options.etag, path);
    return (await this.client.request<SavedQuery>({ method: 'POST', path: `${path}/versions`, body: { ...body, queryId }, etag })).data;
  }

  /**
   * * Set tags. If-Match of tags is the revision of the asset (`tagsRevision` of the list), not the query version: GET
   * /v1/queries/{id} returns the ETag of the version and does not serve. Without `etag`, SDK looks for the query in the list to read `tagsRevision`.
   */
  async setTags(queryId: string, tags: string[], options: { etag?: string | undefined } = {}): Promise<AssetTags> {
    let etag = options.etag;
    if (!etag) {
      for await (const item of this.list()) {
        if (item.ref.id === queryId) { etag = `"${item.tagsRevision}"`; break; }
      }
      if (!etag) throw new Error(`${sdkText.query}${queryId}${sdkText.wasNotFoundInTheListNeeded}`);
    }
    return (await this.client.request<AssetTags>({ method: 'PUT', path: `/v1/queries/${seg(queryId)}/tags`, body: { tags }, etag })).data;
  }

  listVersions(queryId: string, options?: ListOptions): AsyncGenerator<SavedQuery, void, undefined> {
    return this.paged<SavedQuery>(`/v1/queries/${seg(queryId)}/versions`, options);
  }

  async getVersion(queryId: string, version: string): Promise<SavedQuery> {
    return this.call<SavedQuery>('GET', `/v1/queries/${seg(queryId)}/versions/${seg(version)}`);
  }

  /** Creates a new version equal to `version`; If-Match is the current version of the query. */
  async restoreVersion(queryId: string, version: string, options: { etag?: string | undefined; idempotencyKey?: string | undefined } = {}): Promise<SavedQuery> {
    return this.guarded<SavedQuery>('POST', `/v1/queries/${seg(queryId)}/versions/${seg(version)}/restore`, `/v1/queries/${seg(queryId)}`, options);
  }
}
