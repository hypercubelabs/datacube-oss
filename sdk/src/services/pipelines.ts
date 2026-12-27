import {sdkText} from '../strings.ts';
import type { DeclarativeEventPage, DeclarativeGraph, DeclarativePipeline, DeclarativePipelineRequest, DeclarativeUpdate } from '../generated/types.ts';
import type { ListOptions } from '../pagination.ts';
import { Waiter } from '../waiter.ts';
import { Service, seg } from './base.ts';

type EtagOption = { etag?: string | undefined };
const TERMINAL = new Set(['completed', 'failed', 'canceled']);

/** `w.pipelines`: declarative pipelines (/v1/declarative-pipelines). */
export class PipelinesService extends Service {
  list(options?: ListOptions): AsyncGenerator<DeclarativePipeline, void, undefined> {
    return this.paged<DeclarativePipeline>('/v1/declarative-pipelines', options);
  }

  async get(id: string): Promise<DeclarativePipeline> {
    return (await this.client.request<DeclarativePipeline>({ method: 'GET', path: `/v1/declarative-pipelines/${seg(id)}` })).data;
  }

  async create(body: DeclarativePipelineRequest): Promise<DeclarativePipeline> {
    return (await this.client.request<DeclarativePipeline>({ method: 'POST', path: '/v1/declarative-pipelines', body })).data;
  }

  /** Update the definition: read the current, merge the fields informed (root level) and record with PATCH and If-Match. */
  async update(id: string, newSettings: Partial<DeclarativePipelineRequest>, options: EtagOption = {}): Promise<DeclarativePipeline> {
    const path = `/v1/declarative-pipelines/${seg(id)}`;
    const read = await this.client.request<DeclarativePipeline>({ method: 'GET', path });
    const etag = options.etag ?? read.etag ?? `"${read.data.revision}"`;
    return (await this.client.request<DeclarativePipeline>({ method: 'PATCH', path, body: { ...read.data.definition, ...newSettings }, etag })).data;
  }

  async delete(id: string, options: EtagOption = {}): Promise<void> {
    const path = `/v1/declarative-pipelines/${seg(id)}`;
    await this.client.request({ method: 'DELETE', path, etag: await this.resolveEtag(options.etag, path) });
  }

  /** Starts an update. Waiter consults the update until completed, failed or cancelled. */
  async startUpdate(id: string, options: EtagOption & { fullRefresh?: boolean } = {}): Promise<Waiter<DeclarativeUpdate>> {
    const base = `/v1/declarative-pipelines/${seg(id)}`;
    const etag = await this.resolveEtag(options.etag, base);
    const update = (await this.client.request<DeclarativeUpdate>({ method: 'POST', path: `${base}/updates`, body: { fullRefresh: options.fullRefresh ?? false }, etag })).data;
    return new Waiter<DeclarativeUpdate>({ initial: update, poll: () => this.getUpdate(id, update.id), isTerminal: u => TERMINAL.has(u.state) });
  }

  /** For an update. The server If-Match is the update revision (not the pipeline). */
  async stop(id: string, updateId?: string, options: EtagOption = {}): Promise<DeclarativeUpdate> {
    // Without updateId, for active update (the first in `running`, such as Databricks `pipelines stop`).
    if (!updateId) {
      for await (const u of this.listUpdates(id)) if (u.state === 'running') { updateId = u.id; break; }
      if (!updateId) throw new Error(`${sdkText.pipeline}${id}${sdkText.hasNoCurrentUpdate}`);
    }
    const path = `/v1/declarative-pipelines/${seg(id)}/updates/${seg(updateId)}`;
    const etag = await this.resolveEtag(options.etag, path);
    return (await this.client.request<DeclarativeUpdate>({ method: 'POST', path: `${path}/stop`, body: {}, etag })).data;
  }

  listUpdates(id: string, options?: ListOptions): AsyncGenerator<DeclarativeUpdate, void, undefined> {
    return this.paged<DeclarativeUpdate>(`/v1/declarative-pipelines/${seg(id)}/updates`, options);
  }

  async getUpdate(id: string, updateId: string): Promise<DeclarativeUpdate> {
    return (await this.client.request<DeclarativeUpdate>({ method: 'GET', path: `/v1/declarative-pipelines/${seg(id)}/updates/${seg(updateId)}` })).data;
  }

  listPipelineEvents(id: string, options?: ListOptions): AsyncGenerator<DeclarativeEventPage['items'][number], void, undefined> {
    return this.paged<DeclarativeEventPage['items'][number]>(`/v1/declarative-pipelines/${seg(id)}/events`, options);
  }

  /** Pipeline graph (tables and dependencies); with `updateId`, the state of each node in that update. */
  async getGraph(id: string, options: { updateId?: string | undefined } = {}): Promise<DeclarativeGraph> {
    return this.call<DeclarativeGraph>('GET', `/v1/declarative-pipelines/${seg(id)}/graph`, { query: { updateId: options.updateId } });
  }
}
