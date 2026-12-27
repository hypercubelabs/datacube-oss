import {sdkText} from '../strings.ts';
import type { Job, JobCreateRequest, JobRun, JobRunRepairRequest, ResultPage } from '../generated/types.ts';
import type { ListOptions } from '../pagination.ts';
import { Waiter } from '../waiter.ts';
import { Service, seg } from './base.ts';

const TERMINAL = new Set(['succeeded', 'failed', 'canceled']);
export type EtagOption = { etag?: string | undefined };

/** `w.jobs`: jobs and job executions (such as Databricks `w.jobs`). */
export class JobsService extends Service {
  list(options?: ListOptions): AsyncGenerator<Job, void, undefined> {
    return this.paged<Job>('/v1/jobs', options);
  }

  async get(jobId: string): Promise<Job> {
    return (await this.client.request<Job>({ method: 'GET', path: `/v1/jobs/${seg(jobId)}` })).data;
  }

  async create(body: JobCreateRequest): Promise<Job> {
    return (await this.client.request<Job>({ method: 'POST', path: '/v1/jobs', body })).data;
  }

  /** Remove the job. Without `etag`, read the current revision before. */
  async delete(jobId: string, options: EtagOption = {}): Promise<Job> {
    const path = `/v1/jobs/${seg(jobId)}`;
    const etag = await this.resolveEtag(options.etag, path);
    return (await this.client.request<Job>({ method: 'DELETE', path, etag })).data;
  }

  /** Replaces the entire definition (PUT), as Databricks `jobs reset`. */
  async reset(jobId: string, body: JobCreateRequest, options: EtagOption = {}): Promise<Job> {
    const path = `/v1/jobs/${seg(jobId)}`;
    const etag = await this.resolveEtag(options.etag, path);
    return (await this.client.request<Job>({ method: 'PUT', path, body, etag })).data;
  }

  /**
   * * Databricks partial update (`new_settings`) made in the client: reads the job (and ETag), merges the fields
   * informed above (root level: name, description, tags, tasks, schedule) and saves with If-Match.
   * The server has only replacement; Another writer between reading and recording gives 409.
   */
  async update(jobId: string, newSettings: Partial<JobCreateRequest>, options: EtagOption = {}): Promise<Job> {
    const path = `/v1/jobs/${seg(jobId)}`;
    const read = await this.client.request<Job>({ method: 'GET', path });
    const current = read.data;
    const merged: JobCreateRequest = {
      name: current.name,
      tasks: current.tasks,
      schedule: current.schedule,
      ...(current.description !== undefined ? { description: current.description } : {}),
      ...(current.tags !== undefined ? { tags: current.tags } : {}),
      ...newSettings,
    };
    const etag = options.etag ?? read.etag ?? `"${current.revision}"`;
    return (await this.client.request<Job>({ method: 'PUT', path, body: merged, etag })).data;
  }

  async pause(jobId: string, options: EtagOption = {}): Promise<Job> {
    return this.#command(jobId, 'pause', options);
  }

  async resume(jobId: string, options: EtagOption = {}): Promise<Job> {
    return this.#command(jobId, 'resume', options);
  }

  async #command(jobId: string, action: 'pause' | 'resume', options: EtagOption): Promise<Job> {
    const base = `/v1/jobs/${seg(jobId)}`;
    const etag = await this.resolveEtag(options.etag, base);
    return (await this.client.request<Job>({ method: 'POST', path: `${base}/${action}`, body: {}, etag })).data;
  }

  /**
   * * Fires an execution (such as `run_now`). Execution is created on time; `.wait({ timeoutMs })` from the waiter
   * query to the final state. `initial` is the JobRun accepted by the server.
   */
  async runNow(jobId: string, options: EtagOption = {}): Promise<Waiter<JobRun>> {
    const base = `/v1/jobs/${seg(jobId)}`;
    const etag = await this.resolveEtag(options.etag, base);
    const run = (await this.client.request<JobRun>({ method: 'POST', path: `${base}/runs`, body: {}, etag })).data;
    return this.waiterFor(jobId, run);
  }

  /** Waiter of an already existing execution. */
  waiterFor(jobId: string, run: JobRun): Waiter<JobRun> {
    return new Waiter<JobRun>({ initial: run, poll: () => this.getRun(jobId, run.ref.id), isTerminal: r => TERMINAL.has(r.state) });
  }

  listRuns(jobId: string, options?: ListOptions): AsyncGenerator<JobRun, void, undefined> {
    return this.paged<JobRun>(`/v1/jobs/${seg(jobId)}/runs`, options);
  }

  async getRun(jobId: string, runId: string): Promise<JobRun> {
    return (await this.client.request<JobRun>({ method: 'GET', path: `/v1/jobs/${seg(jobId)}/runs/${seg(runId)}` })).data;
  }

  /** Requests cancellation. If-Match is the job revision (as in run-now). */
  async cancelRun(jobId: string, runId: string, options: EtagOption = {}): Promise<JobRun> {
    const base = `/v1/jobs/${seg(jobId)}`;
    const etag = await this.resolveEtag(options.etag, base);
    return (await this.client.request<JobRun>({ method: 'POST', path: `${base}/runs/${seg(runId)}/cancel`, body: {}, etag })).data;
  }

  /**
   * * Result of an execution task: GET /v1/results/{execution.id} (default the first task). Only
   * queries return lines; the server responds what fits for the others.
   */
  async getRunOutput(jobId: string, runId: string, options: { taskId?: string | undefined; limit?: number | undefined; cursor?: string | undefined } = {}): Promise<ResultPage> {
    const run = await this.getRun(jobId, runId);
    const task = options.taskId ? run.tasks.find(t => t.taskId === options.taskId) : run.tasks[0];
    if (!task) throw new Error(options.taskId ? `${sdkText.theRunHasNoTask}${options.taskId}"` : sdkText.theRunHasNoTasks);
    if (!task.execution) throw new Error(`${sdkText.task}${task.taskId}${sdkText.hasNotStartedRunningYet}`);
    return (await this.client.request<ResultPage>({ method: 'GET', path: `/v1/results/${seg(task.execution.id)}`, query: { limit: options.limit, cursor: options.cursor } })).data;
  }

  /** Repairs an execution (remakes the tasks that failed or requested). If-Match = job revision. */
  async repairRun(jobId: string, runId: string, body: JobRunRepairRequest, options: EtagOption = {}): Promise<JobRun> {
    const base = `/v1/jobs/${seg(jobId)}`;
    return this.guarded<JobRun>('POST', `${base}/runs/${seg(runId)}/repair`, base, { ...options, body });
  }
}
