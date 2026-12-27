import {sdkText} from '../strings.ts';
import type { DroppedTable, Run, TableColumnMetadata, TableDetail, TableSummary } from '../generated/types.ts';
import type { ListOptions } from '../pagination.ts';
import { Service, seg, splitName } from './base.ts';

const tablePath = (fullName: string): string => {
  const [c, s, t] = splitName(fullName, 3, sdkText.catalogSchemaTable);
  return `/v1/tables/${seg(c!)}/${seg(s!)}/${seg(t!)}`;
};

/** `w.tables`: tables. The full name is `catalogo.schema.tabela`. */
export class TablesService extends Service {
  list(catalogName: string, schemaName: string, options?: ListOptions): AsyncGenerator<TableSummary, void, undefined> {
    return this.paged<TableSummary>(`/v1/catalogs/${seg(catalogName)}/schemas/${seg(schemaName)}/tables`, options);
  }

  async get(fullName: string): Promise<TableDetail> {
    return (await this.client.request<TableDetail>({ method: 'GET', path: tablePath(fullName) })).data;
  }

  /** DROP TABLE: The table goes to the list of removed and returns by `undrop` in up to 30 days. */
  async delete(fullName: string, options: { etag?: string | undefined } = {}): Promise<void> {
    const path = tablePath(fullName);
    const etag = await this.resolveEtag(options.etag, path);
    await this.client.request({ method: 'DELETE', path, etag });
  }

  /** Table metadata (description and tags). */
  async update(fullName: string, options: { description: string | null; tags: string[]; etag?: string | undefined }): Promise<TableDetail> {
    const path = tablePath(fullName);
    const etag = await this.resolveEtag(options.etag, path);
    return (await this.client.request<TableDetail>({ method: 'PUT', path, body: { description: options.description, tags: options.tags }, etag })).data;
  }

  /** Metadata from a column (comment and tags). */
  async updateColumn(fullName: string, column: string, options: { comment: string | null; tags: string[]; etag?: string | undefined }): Promise<TableColumnMetadata> {
    const table = tablePath(fullName);
    const etag = await this.resolveEtag(options.etag, table);
    return (await this.client.request<TableColumnMetadata>({ method: 'PUT', path: `${table}/columns/${seg(column)}`, body: { comment: options.comment, tags: options.tags }, etag })).data;
  }

  listDropped(options?: ListOptions): AsyncGenerator<DroppedTable, void, undefined> {
    return this.paged<DroppedTable>('/v1/dropped-tables', options);
  }

  /** UNDROP. OpenAPI documents If-Match on this route, but the server only requires Idempotency-Key. */
  async undrop(id: string): Promise<TableDetail> {
    return (await this.client.request<TableDetail>({ method: 'POST', path: `/v1/dropped-tables/${seg(id)}/restore` })).data;
  }

  /** Sample: Server responds 202 with Run; lines exit in GET /v1/results/{run}. */
  async sample(fullName: string, options: { limit?: number | undefined } = {}): Promise<Run> {
    return (await this.client.request<Run>({ method: 'GET', path: `${tablePath(fullName)}/sample`, query: { limit: options.limit } })).data;
  }
}
