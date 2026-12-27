import type { Session } from '../generated/types.ts';
import { Service } from './base.ts';

/** `w.currentUser`: Who is the token owner (GET /v1/session). */
export class CurrentUserService extends Service {
  async me(): Promise<Session> {
    return (await this.client.request<Session>({ method: 'GET', path: '/v1/session' })).data;
  }
}
