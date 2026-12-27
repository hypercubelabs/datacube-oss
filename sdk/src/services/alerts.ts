import type { Alert, AlertHistoryPage, AlertRequest } from '../generated/types.ts';
import type { ListOptions } from '../pagination.ts';
import { Service, seg } from './base.ts';

type EtagOption = { etag?: string | undefined };
type AlertHistoryItem = AlertHistoryPage['items'][number];

/** `w.alerts`. The server has no `update` or `delete` alert (lacuna). */
export class AlertsService extends Service {
  list(options?: ListOptions): AsyncGenerator<Alert, void, undefined> {
    return this.paged<Alert>('/v1/alerts', options);
  }

  async get(id: string): Promise<Alert> {
    return (await this.client.request<Alert>({ method: 'GET', path: `/v1/alerts/${seg(id)}` })).data;
  }

  async create(body: AlertRequest): Promise<Alert> {
    return (await this.client.request<Alert>({ method: 'POST', path: '/v1/alerts', body })).data;
  }

  history(id: string, options?: ListOptions): AsyncGenerator<AlertHistoryItem, void, undefined> {
    return this.paged<AlertHistoryItem>(`/v1/alerts/${seg(id)}/history`, options);
  }

  async pause(id: string, options: EtagOption = {}): Promise<Alert> {
    return this.#command(id, 'pause', options);
  }

  async resume(id: string, options: EtagOption = {}): Promise<Alert> {
    return this.#command(id, 'resume', options);
  }

  async #command(id: string, action: 'pause' | 'resume', options: EtagOption): Promise<Alert> {
    const path = `/v1/alerts/${seg(id)}`;
    const etag = await this.resolveEtag(options.etag, path);
    return (await this.client.request<Alert>({ method: 'POST', path: `${path}/${action}`, body: {}, etag })).data;
  }
}
