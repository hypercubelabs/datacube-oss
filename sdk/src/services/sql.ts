import {sdkText} from '../strings.ts';
import { randomUUID } from 'node:crypto';
import type { Budget, ParameterValues, ResourceRef, ResultPage, Run, SavedQuery, SnapshotRef, SqlContext } from '../generated/types.ts';
import type { HttpClient } from '../http.ts';
import { seg } from '../http.ts';
import type { WaitOptions } from '../waiter.ts';
import { Waiter } from '../waiter.ts';
import { RUN_TERMINAL } from './runs.ts';
import { Service } from './base.ts';

const MiB = 1024 ** 2;
/** Standard budget for a single query; the server limits it by pool limit. */
export const DEFAULT_SQL_BUDGET: Budget = { cpuMillis: 30_000, memoryBytes: 256 * MiB, timeoutSeconds: 60, inputBytes: MiB, outputBytes: MiB, egressHosts: [], maxCalls: 0 };

export interface ExecuteOptions {
  /** Single SQL. SDK saves a new query (POST /v1/queries:save, requires writing) and executes version 1. */
  statement?: string | undefined;
  /** Instead of `statement`: executes a saved query (GET /v1/queries/{id}); save nothing. */
  queryId?: string | undefined;
  dialect?: string | undefined;
  datasets?: ResourceRef[] | undefined;
  context?: SqlContext | undefined;
  parameters?: ParameterValues | undefined;
  /** Input snapshots (one per used dataset). */
  inputs?: SnapshotRef[] | undefined;
  budget?: Budget | undefined;
}

/** An SQL run accepted by the server: `run` is the initial Run; `wait` and `result` follow to the end. */
export class SqlExecution {
  readonly run: Run;
  readonly query: SavedQuery;
  readonly #client: HttpClient;
  readonly #waiter: Waiter<Run>;

  constructor(client: HttpClient, query: SavedQuery, run: Run) {
    this.#client = client;
    this.query = query;
    this.run = run;
    this.#waiter = new Waiter<Run>({
      initial: run,
      poll: async () => (await client.request<Run>({ method: 'GET', path: `/v1/runs/${seg(run.ref.id)}` })).data,
      isTerminal: r => RUN_TERMINAL.has(r.state),
    });
  }

  /** Expects the final state (succed, failed, cancelled or expired). Blowing time launches `WaitTimeout`. */
  wait(options: WaitOptions<Run> = {}): Promise<Run> {
    return this.#waiter.wait(options);
  }

  /** Read a result page (GET /v1/results/{run}). Only goes after `succeeded`. */
  async result(options: { limit?: number | undefined; cursor?: string | undefined } = {}): Promise<ResultPage> {
    return (await this.#client.request<ResultPage>({ method: 'GET', path: `/v1/results/${seg(this.run.ref.id)}`, query: { limit: options.limit, cursor: options.cursor } })).data;
  }
}

/** `w.sql`: execution of SQL (equivalent to Databricks `statement_execution`). */
export class SqlService extends Service {
  async execute(options: ExecuteOptions): Promise<SqlExecution> {
    if (!options.statement === !options.queryId) throw new Error(sdkText.provideExactlyOneOfStatementAndQueryid);
    let query: SavedQuery;
    if (options.queryId) {
      query = (await this.client.request<SavedQuery>({ method: 'GET', path: `/v1/queries/${seg(options.queryId)}` })).data;
    } else {
      query = (await this.client.request<SavedQuery>({
        method: 'POST', path: '/v1/queries:save',
        body: {
          queryId: `sql-${randomUUID()}`, sql: options.statement, dialect: options.dialect ?? 'duckdb', parameters: null,
          datasets: options.datasets ?? [], ...(options.context ? { context: options.context } : {}),
        },
      })).data;
    }
    const run = (await this.client.request<Run>({
      method: 'POST', path: '/v1/queries',
      body: { query: { ...query.ref, kind: 'query' }, parameters: options.parameters ?? {}, ...(options.inputs ? { inputs: options.inputs } : {}), budget: options.budget ?? DEFAULT_SQL_BUDGET },
    })).data;
    return new SqlExecution(this.client, query, run);
  }
}
