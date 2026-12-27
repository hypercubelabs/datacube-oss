import type { Attempt, ExecutionRequest, Run } from '../generated/types.ts';
import type { ListOptions } from '../pagination.ts';
import { Waiter } from '../waiter.ts';
import { Service, seg } from './base.ts';

export const RUN_TERMINAL = new Set(['succeeded', 'failed', 'canceled', 'expired']);

/** `w.runs`: generic executions (/v1/runs). */
export class RunsService extends Service {
  list(options: ListOptions & { status?: string | undefined } = {}): AsyncGenerator<Run, void, undefined> {
    return this.paged<Run>('/v1/runs', options, { status: options.status });
  }

  async get(runId: string): Promise<Run> {
    return (await this.client.request<Run>({ method: 'GET', path: `/v1/runs/${seg(runId)}` })).data;
  }

  /** Cancel. The server requires If-Match and `expectedRevision` equal to the execution revision; without `etag`, read the current one before. */
  async cancel(runId: string, options: { reason?: 'user' | 'timeout' | 'policy_revoked' | 'quota'; etag?: string | undefined } = {}): Promise<Run> {
    const path = `/v1/runs/${seg(runId)}`;
    const current = await this.client.request<Run>({ method: 'GET', path });
    const etag = options.etag ?? current.etag ?? `"${current.data.revision}"`;
    const revision = Number(/^"(\d+)"$/.exec(etag)?.[1] ?? current.data.revision);
    return (await this.client.request<Run>({ method: 'POST', path: `${path}/cancel`, body: { reason: options.reason ?? 'user', expectedRevision: revision }, etag })).data;
  }

  async getAttempt(runId: string, attemptId: string): Promise<Attempt> {
    return (await this.client.request<Attempt>({ method: 'GET', path: `/v1/runs/${seg(runId)}/attempts/${seg(attemptId)}` })).data;
  }

  /** Waiter of an execution: `.wait({ timeoutMs })` up to succeeded, failed, cancelled or expired. */
  waiterFor(run: Run): Waiter<Run> {
    return new Waiter<Run>({ initial: run, poll: () => this.get(run.ref.id), isTerminal: r => RUN_TERMINAL.has(r.state) });
  }

  /** Requests low-level execution (POST /v1/runs); queries and jobs have their own services. */
  async submit(body: ExecutionRequest, options: { idempotencyKey?: string | undefined } = {}): Promise<Run> {
    return this.call<Run>('POST', '/v1/runs', { body, idempotencyKey: options.idempotencyKey });
  }
}
