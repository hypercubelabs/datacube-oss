import type { ComputeConnection, ComputePool, ComputePoolCreateRequest, ComputePoolUpdateRequest } from '../generated/types.ts';
import type { ListOptions } from '../pagination.ts';
import { Waiter } from '../waiter.ts';
import { Service, seg } from './base.ts';

type EtagOption = { etag?: string | undefined };

/** `w.warehouses`: Computer pools (/v1/compute-pools). */
export class WarehousesService extends Service {
  list(options?: ListOptions): AsyncGenerator<ComputePool, void, undefined> {
    return this.paged<ComputePool>('/v1/compute-pools', options);
  }

  async get(id: string): Promise<ComputePool> {
    return (await this.client.request<ComputePool>({ method: 'GET', path: `/v1/compute-pools/${seg(id)}` })).data;
  }

  async create(body: ComputePoolCreateRequest): Promise<ComputePool> {
    return (await this.client.request<ComputePool>({ method: 'POST', path: '/v1/compute-pools', body })).data;
  }

  /** Databricks `edit`: PATCH with fields reported. */
  async edit(id: string, body: ComputePoolUpdateRequest, options: EtagOption = {}): Promise<ComputePool> {
    const path = `/v1/compute-pools/${seg(id)}`;
    const etag = await this.resolveEtag(options.etag, path);
    return (await this.client.request<ComputePool>({ method: 'PATCH', path, body, etag })).data;
  }

  async delete(id: string, options: EtagOption = {}): Promise<void> {
    const path = `/v1/compute-pools/${seg(id)}`;
    const etag = await this.resolveEtag(options.etag, path);
    await this.client.request({ method: 'DELETE', path, etag });
  }

  async start(id: string, options: EtagOption = {}): Promise<ComputePool> {
    return this.#action(id, 'start', options);
  }

  async stop(id: string, options: EtagOption = {}): Promise<ComputePool> {
    return this.#action(id, 'stop', options);
  }

  /**
   * * Pool Waiter to requested status: `ready` (after start) or `stopped` (after stop). For also in `failed`.
   * Server states: starting, ready, drifting, stopped, failed.
   */
  waiterFor(pool: ComputePool, target: 'ready' | 'stopped'): Waiter<ComputePool> {
    return new Waiter<ComputePool>({ initial: pool, poll: () => this.get(pool.ref.id), isTerminal: p => p.state === target || p.state === 'failed' });
  }

  async #action(id: string, action: 'start' | 'stop', options: EtagOption): Promise<ComputePool> {
    const path = `/v1/compute-pools/${seg(id)}`;
    const etag = await this.resolveEtag(options.etag, path);
    return (await this.client.request<ComputePool>({ method: 'POST', path: `${path}/${action}`, etag })).data;
  }

  /** Connection data JDBC/ODBC (host, port, HTTP path) of SQL warehouse. */
  async getConnection(id: string): Promise<ComputeConnection> {
    return this.call<ComputeConnection>('GET', `/v1/compute-pools/${seg(id)}/connection`);
  }
}
