import type { MetricView, MetricViewRequest } from '../generated/types.ts';
import type { ListOptions } from '../pagination.ts';
import { Service, seg } from './base.ts';

export type MetricViewWriteOptions = { etag?: string | undefined; idempotencyKey?: string | undefined };

/**
 * * `w.metricViews`: Versioned semantic definitions of Datacube. * It
 is
 * an extension of Datacube to the Unity Catalog metric views lifecycle.
 * The definition uses YAML 0.1; `revision`/`publishedVersion` are revisions
 * of the feature and not the version of the specification.
 */
export class MetricViewsService extends Service {
  list(options: ListOptions = {}): AsyncGenerator<MetricView, void, undefined> {
    return this.paged<MetricView>('/v1/metric-views', options);
  }

  async get(id: string, options: { version?: number | undefined } = {}): Promise<MetricView> {
    return (await this.client.request<MetricView>({ method: 'GET', path: `/v1/metric-views/${seg(id)}`, query: { version: options.version } })).data;
  }

  async create(body: MetricViewRequest, options: { idempotencyKey?: string | undefined } = {}): Promise<MetricView> {
    return (await this.client.request<MetricView>({ method: 'POST', path: '/v1/metric-views', body, idempotencyKey: options.idempotencyKey })).data;
  }

  /** It replaces the draft in full, as ALTER VIEW with the complete definition. */
  async update(id: string, body: Omit<MetricViewRequest, 'metricId'>, options: MetricViewWriteOptions = {}): Promise<MetricView> {
    const path = `/v1/metric-views/${seg(id)}`;
    return (await this.client.request<MetricView>({
      method: 'PUT', path, body: { ...body, metricId: id }, etag: await this.resolveEtag(options.etag, path), idempotencyKey: options.idempotencyKey,
    })).data;
  }

  async publish(id: string, options: MetricViewWriteOptions = {}): Promise<MetricView> {
    const path = `/v1/metric-views/${seg(id)}`;
    return (await this.client.request<MetricView>({
      method: 'POST', path: `${path}/publish`, etag: await this.resolveEtag(options.etag, path), idempotencyKey: options.idempotencyKey,
    })).data;
  }

  /** Removes the metric view from the catalog and returns the resource in the removed state. */
  async delete(id: string, options: MetricViewWriteOptions = {}): Promise<MetricView> {
    const path = `/v1/metric-views/${seg(id)}`;
    return (await this.client.request<MetricView>({
      method: 'DELETE', path, etag: await this.resolveEtag(options.etag, path), idempotencyKey: options.idempotencyKey,
    })).data;
  }
}
