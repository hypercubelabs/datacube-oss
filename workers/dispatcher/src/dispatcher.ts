// Dispatcher: the reliable process that leads to a queue attempt to the isolated and back worker.
//   scan (system role) -> reconciles expired leases -> takes a job per tenant per round (justice) -> mounts the job
//   only of the ExecutionSpec + body published of the definition -> ups the sandbox -> renews the lease by heartbeat ->
//   confirms (commit) or reports the end. Each access to the database is a short transaction of the tenant, with the role of the application.
// The client never chooses image, command, mounts or flags: they come from the runtime profile (closed list).
import { digest } from '../../../platform/contracts-ts/src/canonical.ts';
import { Refusal } from '../../../platform/contracts-ts/src/index.ts';
import type { ExecutionSpec, SnapshotCommit, ParameterValues } from '../../../platform/contracts-ts/src/generated/types.ts';
import type { Database, TenantSession } from '../../../platform/db/src/index.ts';
import { commitKeyOf, getArtifactByDigest, profiles as definitionProfiles, publicationReasonOf, systemPrincipal, workerKills } from '../../../platform/runs/src/index.ts';
import type { Claim, FinishOutcome, PublicationReason, UserErrorDetail, RunsService, ServiceActor, WorkScanner } from '../../../platform/runs/src/index.ts';
import type { SecretsService } from '../../../platform/secrets/src/index.ts';
import { FileRefused, ResultRejected } from './files.ts';
import type { FileSource, ResultSink } from './files.ts';
import { InputRefused } from './inputs.ts';
import type { InputReader } from './inputs.ts';
import type { RuntimeProfile } from './profiles.ts';
import { OutputsRefused } from './clean-room-outputs.ts';
import type { CleanRoomOutputPublisher } from './clean-room-outputs.ts';
import type { SandboxInput, SandboxTables, SandboxResult, SandboxRunner } from './sandbox.ts';
import { receivesTables } from './sandbox.ts';
import { PreparationRejected } from './staging.ts';
import type { OutputPreparer } from './staging.ts';

export interface DispatchEvent {
  type: 'claimed' | 'finished' | 'committed' | 'lost' | 'rejected' | 'reconciled' | 'error';
  tenantId?: string;
  runId?: string;
  attemptId?: string;
  /** Close, refusal code, countdown, never parameters, secrets, never results. */
  detail?: string;
}

/** Same format as `expandFunctionCalls` (platform/queries): the new text comes in `sql`. */
export interface TransformedSource { sql: string; udfs: unknown[] }
/** Job `source`/`udfs` fields from the result of transformation; result without SQL text is our fault (never job without `source`, which the worker refuses with EXIT_JOB). */
export function transformedJobFields(result: TransformedSource): { source: string; udfs: unknown[] } {
  if (typeof result?.sql !== 'string' || !Array.isArray(result.udfs)) throw new Error('transformSource returned invalid result');
  return { source: result.sql, udfs: result.udfs };
}

export interface DispatcherOptions {
  /** Restoration blocks reconciliation and new withdrawals until explicit release. */
  gate?: { check(): Promise<{ open: boolean }> };
  db: Database;
  runs: RunsService;
  scanner: WorkScanner;
  /** Local safe. null = closed safe: attempt declaring secret failure closed. */
  secrets: SecretsService | null;
  sandbox: SandboxRunner;
  profiles: readonly RuntimeProfile[];
  /** Service account (claimed_by) and label of this instance. */
  actor: ServiceActor;
  /** Simultaneous attempts in this host (physical limit, in addition to pool and tenant limits of the database). */
  maxParallel: number;
  /** Aggregated sandboxes reserve of this dispatcher, including between tenants and legacy profiles. */
  maxMemoryBytes?: number;
  readyPools?:(tenantId:string)=>{workspaceId:string;poolId:string}[];
  reserveClaim?:(tenantId:string,claim:Claim)=>void;
  releaseClaim?:(attemptId:string)=>void;
  log?: (event: DispatchEvent) => void;
  /** Scan clock and main audit; same as execution service (standard: real). */
  now?: () => Date;
  /** Reading input datasets with current policy (page by page). Without it, run with entries fail as infrastructure. */
  inputs?: InputReader;
  /** Clean Room Run Reader (incoming other tenants, only the fixed run assets). Without it, Clean Room Run fails as infrastructure. */
  cleanRoomInputs?: InputReader;
  /** It publishes the Clear Room Run Output Tables (slice 3c). Without it, Clean Room Run that recorded tables fails as infrastructure. */
  cleanRoomOutputs?: CleanRoomOutputPublisher;
  /** Stagging and preparation of the outputs in table. Without it, run with declared exits failure as infrastructure (never publish without checking). */
  outputs?: OutputPreparer;
  /** Run input files (DAT-38), read from the staging with the hash checked. Without it, the run does not receive any file. */
  files?: FileSource;
  /** Gets JSON result of the function before commit (DAT-38). Without it, the result only enters the digest. */
  results?: ResultSink;
  /** How many times the commit is requested (the same key) as long as the failure is transient. Default 3. */
  commitTries?: number;
  /** The line limit of the result of an SQL query (goes to the truckdb engine worker). Standard 100 000, the `maxResultRows` of the catalog. */
  maxResultRows?: number;
  /** Restricted output capability, issued after the current attempt authorization.
   * Reliable hook only adds values to stdin; nothing goes to environment, argv or logs. */
  /** SQL query: Exchanges calls to catalog functions for the expression (or registers Python UDFs) with the identity of QUEM EXECUTA. Refusal (Refusal) fails run with motive. */
  transformSource?: (scope: { tenantId: string; workspaceId: string; runId: string; attemptId: string }, spec: ExecutionSpec, source: string) => Promise<TransformedSource>;
  functionParameters?: (scope: {tenantId:string;workspaceId:string;runId:string;attemptId:string}, spec:ExecutionSpec) => Promise<ParameterValues>;
  prepareSandbox?: (
    scope: { tenantId: string; workspaceId: string; runId: string; attemptId: string; fencingToken: number },
    spec: ExecutionSpec,
    secretValues: Record<string, string>,
  ) => Promise<void>;
}

export interface TickReport {
  reconciled: number;
  started: number;
}

export interface Dispatcher {
  /** One round: reconcile, remove work (without waiting for execution to finish). */
  tick(): Promise<TickReport>;
  /** Executions are underway at this time. */
  active(): number;
  /** Wait for all ongoing executions to end. */
  idle(): Promise<void>;
  /** Executions whose commit has already started and not yet finished: their outcome may be in doubt (the commit may have happened without an answer). */
  committing(): number;
  /** Continuous loop until the signal aborts; when aborting, it closes what is running like `lost` (the lions win and another worker takes over). */
  run(signal: AbortSignal, pollMs: number, graceMs?: number): Promise<void>;
}

const resultTooLarge: UserErrorDetail = { errorClass: 'result_too_large', message: 'The result is over the row or size limit. Add a LIMIT, filter more rows or select fewer columns.' };

const leaseLost = (error: unknown): boolean => error instanceof Refusal && error.status === 409;

const outputReasons: Record<PreparationRejected['reason'], PublicationReason> = { out_of_scope: 'out_of_scope', missing_output: 'missing_output', schema_mismatch: 'schema_mismatch', base_changed: 'base_changed', too_large: 'output_too_large' };
// "Not found" in reading an entry that admission has already authorized is, in practice, access that has ceased to be valid: the reading responds equal to denied and nonexistent
// (no confirmation of existence outside the access), So the reason given to the run owner is the political one.
const inputReasons: Record<InputRefused['reason'], PublicationReason> = { denied: 'input_denied', not_found: 'input_denied', invalid: 'input_unavailable', too_large: 'input_too_large' };

export function createDispatcher(options: DispatcherOptions): Dispatcher {
  if(options.maxMemoryBytes!==undefined&&(!Number.isSafeInteger(options.maxMemoryBytes)||options.maxMemoryBytes<1))throw new RangeError('invalid memory reserve');
  const { db, runs, scanner, secrets, sandbox, profiles, actor, outputs } = options;
  const commitTries = options.commitTries ?? 3;
  const maxResultRows = options.maxResultRows ?? 100_000;
  const log = options.log ?? (() => {});
  const now = options.now ?? (() => new Date());
  const running = new Set<Promise<void>>();
  const aborters = new Set<AbortController>();
  let reservedMemory = 0;
  let ticking:Promise<TickReport>|undefined;
  let turn = 0;
  // Connected when the stop sign arrives: no new work withdrawal after that.
  let stopping = false;
  let committingNow = 0;

  const inTenant = <T>(tenantId: string, fn: (session: TenantSession) => Promise<T>): Promise<T> => db.withTenant(tenantId, fn, { subject: actor.subjectId });

  async function execute(tenantId: string, claim: Claim): Promise<void> {
    const { workspaceId, spec } = claim;
    const runId = claim.run.ref.id;
    const attemptId = claim.attempt.id;
    const lease = claim.attempt.lease;
    // Only CLASSE (and the adapter code/sign when there is) of the error goes to log: never message, payload or secrets.
    const classOf = (error: unknown): string => {
      if (!(error instanceof Error)) return typeof error;
      const extra = error as { code?: unknown; signal?: unknown };
      const tag = (value: unknown): string => ((typeof value === 'string' || typeof value === 'number') && /^[A-Za-z0-9_-]{1,24}$/.test(String(value)) ? String(value) : '');
      return [error.name, tag(extra.code), tag(extra.signal)].filter(Boolean).join(':');
    };
    const event = (type: DispatchEvent['type'], detail?: string) => log({ type, tenantId, runId, attemptId, ...(detail ? { detail } : {}) });
    const requestId = `dispatch-${attemptId}`;
    // `reason` (only with user_error) leads to run the code and the true motive of an input or output that could not be read or published; `cause` marks death from outside.
    const finish = async (outcome: FinishOutcome, extra: { reason?: PublicationReason; cause?: 'worker_killed'; error?: UserErrorDetail } = {}): Promise<void> => {
      try {
        await inTenant(tenantId, session => runs.finish(session, actor, workspaceId, runId, { attemptId, fencingToken: lease.fencingToken, outcome, ...extra }, { requestId }));
        event('finished', extra.reason ? `${outcome}:${extra.reason}` : outcome);
      } catch (error) {
        // Fencing/lease/estado refused: another attempt or cancellation has already decided; there is nothing to report.
        event(leaseLost(error) ? 'lost' : 'error', error instanceof Refusal ? error.code : 'finish');
      }
    };
    event('claimed');

    // Code and profile only come from what the server registered: digest of published code and digest of runtime.
    const profile = profiles.find(candidate => candidate.digest === spec.runtimeDigest);
    const artifact = await inTenant(tenantId, session => getArtifactByDigest(session, workspaceId, spec.definitionDigest));
    // The body is read by the engine dialect definition profile (python: function; duckdb: SQL query): the same function as the admission.
    const definition = artifact && profile ? definitionProfiles[profile.dialect]?.parse(artifact.content) ?? null : null;
    if (!profile || !definition) return finish('infra');

    const beat = () => inTenant(tenantId, session => runs.heartbeat(session, actor, workspaceId, runId, lease));
    // First heartbeat: preparing -> running (without this commit is not accepted) and see if the cancellation has already been ordered.
    // `leaseEndsAt` is the end of the last lease that the database confirmed; without renewal until then, the worker cannot continue alive.
    let leaseEndsAt = Date.parse(lease.expiresAt);
    try {
      const first = await beat();
      if (first.status === 'cancel_requested') return finish('canceled');
      leaseEndsAt = Date.parse(first.lease.expiresAt);
    } catch (error) {
      event(leaseLost(error) ? 'lost' : 'error', error instanceof Refusal ? error.code : 'heartbeat');
      return;
    }

    // Secrets: capacity attached to this attempt, a resolution by SecretRef declared.
    const secretValues: Record<string, string> = {};
    if (spec.secrets.length > 0) {
      const principal = systemPrincipal(tenantId, workspaceId, actor.subjectId, now(), 'execution');
      if (!secrets) return finish('infra');
      const issued = await inTenant(tenantId, session => secrets.issue(session, principal, requestId, { runId, attemptId, fencingToken: lease.fencingToken }));
      if (!issued.granted) {
        event('rejected', `capability:${issued.reason}`);
        // Attempted or cancelled report nothing; missing key is our fault.
        return issued.reason === 'no_key' ? finish('infra') : undefined;
      }
      for (const ref of spec.secrets) {
        const got = await inTenant(tenantId, session => secrets.resolve(session, principal, requestId, issued.token, ref));
        if (!got.granted) {
          event('rejected', `secret:${got.reason}`);
          return finish('user_error');
        }
        secretValues[ref.id] = got.value.toString('utf8');
      }
    }

    const controller = new AbortController();
    aborters.add(controller);
    let inCommit = false;
    const heartbeatMs = Math.max(500, Math.floor((runs.config.leaseSeconds * 1000) / 3));
    // The end of the last confirmed lease is checked in the CORPO of the tick, before any call to the database: if the connection crashes
    // without returning error (the promise of the heartbeat never resolves), the container dies anyway, at most a tick after the deadline.
    // Only one heartbeat at a time is on the flight; the tic that finds it pending only gives the deadline.
    let beating = false;
    // The heartbeat in flight is expected at the end of the attempt: clearInterval does not cancel an already triggered query.
    let inFlight: Promise<unknown> = Promise.resolve();
    const interval = setInterval(() => {
      if (now().getTime() >= leaseEndsAt) {
        controller.abort('lost');
        return;
      }
      if (beating) return;
      beating = true;
      inFlight = beat().then(
        result => {
          beating = false;
          if (result.status === 'cancel_requested') controller.abort('canceled');
          else leaseEndsAt = Date.parse(result.lease.expiresAt);
        },
        error => {
          beating = false;
          if (leaseLost(error)) {
            controller.abort('lost');
            return;
          }
          // Failed not to refuse server (database or network outside): leaase has NOT been renewed. Try again at next tick; past
          // the end of last confirmed leaase the worker no longer has the right to run (tique start check kills container).
          event('error', 'heartbeat');
        },
      );
    }, heartbeatMs);

    // The lease continues to be renewed until the end of the commit: reading entries, preparing the output and publishing also takes time.
    // `stopped` says if the heartbeat has already decided for us (cancelling request, lost lease) and should be checked after each wait.
    const stopped = (): 'lost' | 'canceled' | null => (controller.signal.aborted ? (controller.signal.reason === 'lost' ? 'lost' : 'canceled') : null);
    const scope = { tenantId, workspaceId, runId, attemptId };
    // Staging and files from the table that ESTA tried to leave. Only deletes when you are sure nothing has been published: never after a commit that
    // may have reached the physical catalog (the reconciler needs the manifest to complete the record).
    let publishedCleanRoomOutputs = false;
    // Memory reserve of input tables: sandbox returns it when you finish uploading; here, at any output before that.
    let releaseTables = (): void => {};
    const cleanup = async (): Promise<void> => {
      await outputs?.discard(scope, spec).catch(() => undefined);
      if (publishedCleanRoomOutputs) await options.cleanRoomOutputs?.discard({ tenantId, runId }).catch(() => undefined);
    };
    try {
      // Previous attempts of this run have already passed the reconciler (which consults the commit before repeating): what is left of them is rubbish.
      if (outputs && spec.outputs.length > 0) {
        for (const earlier of claim.run.attemptIds.filter(id => id !== attemptId)) await outputs.discard({ ...scope, attemptId: earlier }, spec).catch(() => undefined);
      }
      let inputs: Record<string, SandboxInput> = {};
      let tables: SandboxTables | undefined;
      // Clean Room Run (spec.inputs empty on purpose: the entries are from other tenants): the reader himself reads only the fixed run assets, in each owner session.
      const cleanRoom = spec.principal.delegatedSubjectId === 'system-clean-room';
      if (cleanRoom && spec.inputs.length > 0) return await finish('infra');
      if (cleanRoom || spec.inputs.length > 0) {
        const reader = cleanRoom ? options.cleanRoomInputs : options.inputs;
        if (!reader) return await finish('infra');
        try {
          // SQL and Python engines: tables go to the worker in flow, with the readTables limit (DAT-334, DAT-336); others receive the lines in the job.
          if (receivesTables(profile) && reader.readTables) releaseTables = (tables = await reader.readTables(scope, spec)).release;
          else inputs = await reader.read(scope, spec);
        } catch (error) {
          if (stopped() === 'lost') return void event('lost', 'inputs');
          if (error instanceof InputRefused) {
            event('rejected', `input:${error.reason}`);
            return await (stopped() === 'canceled' ? finish('canceled') : finish('user_error', { reason: inputReasons[error.reason] }));
          }
          event('error', 'inputs');
          return await finish('infra');
        }
      }
      if (stopped()) {
        if (stopped() === 'lost') return void event('lost', 'inputs');
        return await finish('canceled');
      }
      // Input files (DAT-38): go to the sandbox after the job JSON. Refuses (not from this run, hash that does not check) fails the run; the rest is infrastructure.
      let files: Record<string, Buffer> | null = null;
      if (options.files) {
        try {
          files = await options.files.read(scope, spec);
        } catch (error) {
          if (stopped() === 'lost') return void event('lost', 'files');
          if (error instanceof FileRefused) {
            event('rejected', `file:${error.reason}`);
            return await (stopped() === 'canceled' ? finish('canceled') : finish('user_error', { reason: inputReasons[error.reason] }));
          }
          event('error', 'files');
          return await finish('infra');
        }
        if (stopped()) {
          if (stopped() === 'lost') return void event('lost', 'files');
          return await finish('canceled');
        }
      }

      let querySource = definition.source;
      let udfs: unknown[] = [];
      if (definition.language === 'sql' && options.transformSource) {
        try {
          ({ source: querySource, udfs } = transformedJobFields(await options.transformSource(scope, spec, definition.source)));
        } catch (error) {
          if (stopped() === 'lost') return void event('lost', 'functions');
          if (error instanceof Refusal && error.status < 500) {
            event('rejected', 'functions');
            const message = error.extras?.message;
            return await (stopped() === 'canceled' ? finish('canceled') : message ? finish('user_error', { error: { errorClass: error.extras?.errorClass ?? 'catalog', message } }) : finish('user_error', { reason: 'input_denied' }));
          }
          event('error', 'functions');
          return await finish('infra');
        }
      }
      let parameters = spec.parameters;
      if (artifact!.id.startsWith('ofn-')) {
        try {
          if (!options.functionParameters) return await finish('infra');
          parameters = await options.functionParameters(scope, spec);
        } catch (error) {
          return await finish(error instanceof Refusal || error instanceof Error && error.name === 'Denied' ? 'user_error' : 'infra', {reason:'input_denied'});
        }
      }
      let result: SandboxResult;
      try {
        try {
          await options.prepareSandbox?.({ ...scope, fencingToken: lease.fencingToken }, spec, secretValues);
        } catch (error) {
          if (stopped() === 'lost') return void event('lost', 'sandbox-preparation');
          event('rejected', 'sandbox-preparation');
          return await (stopped() === 'canceled' ? finish('canceled') : error instanceof Refusal && error.status < 500
            ? finish('user_error', { reason: 'input_denied' }) : finish('infra'));
        }
        if (stopped()) {
          if (stopped() === 'lost') return void event('lost', 'sandbox-preparation');
          return await finish('canceled');
        }
        result = await sandbox({
          profile, attempt: attemptId, worker: actor.workerId, memoryBytes: spec.budget.memoryBytes, timeoutMs: spec.budget.timeoutSeconds * 1000, ...(definition.language === 'sql' ? { maxResultRows } : {}),
          ...(claim.poolId?{pool:{tenantId,workspaceId,poolId:claim.poolId,runId,fencingToken:lease.fencingToken}}:{}),
          cpuSeconds: Math.max(1, Math.ceil(spec.budget.cpuMillis / 1000)), outputBytes: spec.budget.outputBytes,
          job: { source: querySource, ...(udfs.length > 0 ? { udfs } : {}), entrypoint: definition.entrypoint, parameters, secrets: secretValues, ...(Object.keys(inputs).length > 0 ? { inputs } : {}), ...(tables ? { tables } : {}), ...(cleanRoom ? { cleanRoom: true } : {}), ...(files && Object.keys(files).length > 0 ? { files } : {}) },
          signal: controller.signal,
        });
      } finally {
        for (const key of Object.keys(secretValues)) delete secretValues[key];
      }

      if (result.outcome === 'lost') {
        event('lost', 'sandbox');
        return;
      }
      // Exit 137 without OOM: the container died from outside. It may be the infrastructure, but a hostile function also causes it by killing
      // the supervisor himself (even user, even process space). That is why a new attempt is made (the first death is recorded with the cause)
      // `worker_killed`); if a previous attempt of the same run has already ended thus, the second becomes function failure (deterministic). Another infrastructure
      // failure (Docker out of the air...) does not enter this account: it continues with normal attempts.
      if (result.outcome === 'infra' && result.exitCode === 137) {
        if ((await inTenant(tenantId, session => workerKills(session, workspaceId, runId))) > 0) {
          event('rejected', 'worker_killed_again');
          return await finish('user_error');
        }
        return await finish('infra', { cause: 'worker_killed' });
      }
      // SQL query: the reason for the error (DuckDB message cleans or worker refusal) goes to the Run Problem and the Query History; too big result has fixed text.
      if (result.outcome === 'user_error' && result.error) return await finish('user_error', { error: result.error });
      if (result.outcome === 'output_limit' && definition.language === 'sql') return await finish('output_limit', { error: resultTooLarge });
      // Too big entry for the worker: the true motive (input quota), not an unexplained function error.
      if (result.outcome === 'user_error' && result.reason) return await finish('user_error', { reason: result.reason });
      if (result.outcome !== 'ok') return await finish(result.outcome);

      // The result of the function follows for those who guard (the intake) before the commit; repeat is harmless (a new attempt delivers the same result).
      if (options.results) {
        try {
          await options.results.accept(scope, spec, result.value);
        } catch (error) {
          if (stopped() === 'lost') return void event('lost', 'results');
          if (error instanceof ResultRejected) {
            event('rejected', 'result');
            return await (stopped() === 'canceled' ? finish('canceled') : finish('user_error'));
          }
          // Only the closed code (e.g. invalid_schema) or the name of the class, never the message: diagnosis without leaking content of the result.
          const code = typeof (error as { code?: unknown })?.code === 'string' ? (error as { code: string }).code : (error as Error)?.constructor?.name ?? 'unknown';
          event('error', `results:${/^[A-Za-z0-9_.-]{1,64}$/.test(code) ? code : 'unknown'}`);
          return await finish('infra');
        }
      }

      // Function success: confirms. No declared output, commit dataset is the run itself (without publication).
      let commit: SnapshotCommit;
      // SQL query: the result (columns and lines) goes as an attachment to the commit, in process, and is recorded in the transaction where the run turns `succeeded`. His digest is that of the commit.
      const attachment = definition.language === 'sql' ? result.value : undefined;
      // Query profile (DAT-275, SQL-24): the profile per operator that the worker DuckDB measured goes along, out of result and digest; the server guards with run.
      const queryProfile = definition.language === 'sql' ? result.profile : undefined;
      // Run from Clean Room that recorded output tables: published here, in the Executor Catalogue, before the commit of the run (fail undoes everything; canceling then deletes them).
      if (cleanRoom && (result.files?.length ?? 0) > 0) {
        if (!options.cleanRoomOutputs) return await finish('infra');
        try {
          await options.cleanRoomOutputs.publish({ ...scope, fencingToken: lease.fencingToken }, spec, result.files!, result.value);
          publishedCleanRoomOutputs = true;
        } catch (error) {
          if (stopped() === 'lost') return void event('lost', 'outputs');
          if (error instanceof OutputsRefused) {
            event('rejected', `outputs:${error.reason}`);
            if (stopped() === 'canceled' || error.reason === 'denied') return await finish(stopped() === 'canceled' ? 'canceled' : 'user_error', { reason: 'input_denied' });
            return await finish('user_error', { reason: error.reason === 'too_large' ? 'output_too_large' : 'out_of_scope' });
          }
          event('error', `outputs:${classOf(error)}`);
          return await finish('infra');
        }
      }
      if (spec.outputs.length === 0) {
        const resultDigest = result.resultDigest ?? digest(result.value);
        commit = {
          dataset: { tenantId, workspaceId, kind: 'run', id: runId, version: '1' }, expectedSnapshotId: null, newSnapshotId: attemptId, metadataDigest: resultDigest,
          runId, attemptId, fencingToken: lease.fencingToken, idempotencyKey: commitKeyOf(attemptId), validatedOutputDigest: resultDigest,
        };
      } else {
        // Table output: these parts are from the dispatcher; without them the failure attempt (infra) instead of publishing without checking.
        if (!outputs) return await finish('infra');
        try {
          commit = await outputs.prepare({ ...scope, fencingToken: lease.fencingToken, spec, files: result.files ?? [] });
        } catch (error) {
          await cleanup();
          if (stopped() === 'lost') return void event('lost', 'prepare');
          if (error instanceof PreparationRejected) {
            event('rejected', `output:${error.reason}`);
            return await (stopped() === 'canceled' ? finish('canceled') : finish('user_error', { reason: outputReasons[error.reason] }));
          }
          event('error', `prepare:${classOf(error)}`);
          return await finish('infra');
        }
      }
      if (stopped()) {
        await cleanup();
        if (stopped() === 'lost') return void event('lost', 'commit');
        return await finish('canceled');
      }

      // Clean Room Run: reconfigures the IMEDIATAMENTE validity before recording the result (the contributor may have left or the asset has been removed during execution).
      // Invalid: the output is discarded and the run ends with the fixed asset message unavailable. The database still refuses to record cancelled run (trigger).
      if (cleanRoom && options.cleanRoomInputs?.verify) {
        try {
          await options.cleanRoomInputs.verify(scope);
        } catch (error) {
          await cleanup();
          if (stopped() === 'lost') return void event('lost', 'verify');
          if (error instanceof InputRefused) {
            event('rejected', `verify:${error.reason}`);
            return await (stopped() === 'canceled' ? finish('canceled') : finish('user_error', { reason: inputReasons[error.reason] }));
          }
          event('error', 'verify');
          return await finish('infra');
        }
      }

      // The commit is repeated with the same key as long as the failure is transient (database or physical catalogue out of the air, lost response): the publisher
      // is idempotent and the repetition returns the same receipt. Server refusal is definitive: lease/fencing/cancelamento = does not report; the rest fails run.
      // `ambiguous`: Some attempt of this commit ended without reliable response, so physical CAS may have happened. From there nothing is erased or reported
      // here (not the definitive refusal of a subsequent attempt): the staging and the manifesto remain for the reconciler, who undoes what is orphaned.
      let ambiguous = false;
      inCommit = true;
      committingNow += 1;
      for (let tryNumber = 1; ; tryNumber += 1) {
        try {
          await inTenant(tenantId, session => runs.commit(session, actor, workspaceId, runId, commit, { key: commit.idempotencyKey, requestId, ...(attachment !== undefined ? { attachment } : {}), ...(queryProfile !== undefined ? { profile: queryProfile } : {}) }));
          event('committed');
          if (spec.outputs.length > 0) await cleanup();
          return;
        } catch (error) {
          if (error instanceof Refusal) {
            event('rejected', `commit:${error.code}`);
            // Lost Lease, overshot attempt or winning cancellation: nothing is published and no one reports. Refuses by dependency (503) is transient.
            if (error.status === 409 && error.code !== 'snapshot_conflict') return;
            if (error.status < 500 && (spec.outputs.length > 0 || attachment !== undefined) && !ambiguous) {
              // Refusal of content (scope, schema, revoked policy, basis that changed, result that the catalog does not accept) in the first answer: the commit never reached
              // the physical catalogue. Run fails with the true motive and what the attempt left is erased.
              await cleanup();
              return await finish('user_error', { reason: publicationReasonOf(error) });
            }
            if (error.status < 500) return;
            ambiguous = true;
          } else {
            event('error', 'commit');
            ambiguous = true;
          }
          if (tryNumber >= commitTries || stopped()) {
            // No reliable answer: the commit may have happened. It does not report or delete anything; the lease wins and the reconciler consults the commit
            // (recise in the catalog or snapshot in the physical catalogue) before repeating the attempt.
            return;
          }
          await new Promise(resolve => setTimeout(resolve, Math.min(2000, 100 * 2 ** tryNumber)));
        }
      }
    } finally {
      releaseTables();
      if (inCommit) { inCommit = false; committingNow -= 1; }
      clearInterval(interval);
      // With deadline: if the database crashed without error, the heartbeat never comes back, and the attempt cannot be stuck because of it.
      let giveUp: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([inFlight, new Promise(resolve => { giveUp = setTimeout(resolve, 5000); })]);
      clearTimeout(giveUp);
      aborters.delete(controller);
    }
  }

  function launch(tenantId: string, claim: Claim): void {
    options.reserveClaim?.(tenantId,claim);
    reservedMemory += claim.spec.budget.memoryBytes;
    const task: Promise<void> = execute(tenantId, claim).catch(error => {
      log({ type: 'error', tenantId, runId: claim.run.ref.id, attemptId: claim.attempt.id, detail: error instanceof Error ? error.name : 'erro' });
    }).finally(() => { options.releaseClaim?.(claim.attempt.id);running.delete(task); reservedMemory -= claim.spec.budget.memoryBytes; });
    running.add(task);
  }

  const dispatcher: Dispatcher = {
    active: () => running.size,
    committing: () => committingNow,
    async idle() {
      while (running.size > 0) await Promise.allSettled([...running]);
    },
    tick() {
      if(ticking)return ticking;
      ticking=(async()=>{
      const report: TickReport = { reconciled: 0, started: 0 };
      if (stopping) return report;
      if (options.gate && !(await options.gate.check()).open) return report;
      const found = await scanner.scan(now());
      for (const entry of found.filter(item => item.stale > 0)) {
        const result = await inTenant(entry.tenantId, session => runs.reconcile(session, { requestId: 'dispatch-reconcile' }));
        report.reconciled += result.expired;
        if (result.expired > 0) log({ type: 'reconciled', tenantId: entry.tenantId, detail: String(result.expired) });
      }
      // Justice among tenants: a retreat by tenant per round, starting from where the previous round stopped.
      const tenants = found.filter(item => item.claimable > 0 || item.stale > 0).map(item => item.tenantId);
      if (tenants.length > 0) turn = (turn + 1) % tenants.length;
      const order = [...tenants.slice(turn), ...tenants.slice(0, turn)];
      let progress = true;
      while (progress && !stopping && running.size < options.maxParallel) {
        progress = false;
        for (const tenantId of order) {
          if (stopping || running.size >= options.maxParallel) break;
          const readyPools=options.readyPools?.(tenantId);
          if(readyPools?.length===0)continue;
          const claim = await inTenant(tenantId, session => runs.claim(session, actor, { requestId: `dispatch-${Date.now().toString(36)}`, ...(readyPools?{readyPools}:{}), ...(options.maxMemoryBytes===undefined?{}:{availableMemoryBytes:options.maxMemoryBytes-reservedMemory}) }));
          if (!claim) continue;
          progress = true;
          report.started++;
          launch(tenantId, claim);
        }
      }
      return report;
      })().finally(()=>{ticking=undefined;});
      return ticking;
    },
    async run(signal, pollMs, graceMs = 10_000) {
      const stopTaking = (): void => { stopping = true; };
      if (signal.aborted) stopTaking(); else signal.addEventListener('abort', stopTaking, { once: true });
      const aborted = new Promise<void>(resolve => { if (signal.aborted) resolve(); else signal.addEventListener('abort', () => resolve(), { once: true }); });
      while (!signal.aborted) {
        // A stuck tick (database, Docker or slow catalog) cannot hold the shutdown: the signal wins the wait, and the loose tick takes nothing else (`stopping`).
        await Promise.race([
          dispatcher.tick().then(() => undefined, (error: unknown) => { log({ type: 'error', detail: error instanceof Error ? error.name : 'tick' }); }),
          aborted,
        ]);
        await new Promise<void>(resolve => {
          const done = (): void => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); };
          const timer = setTimeout(done, pollMs);
          signal.addEventListener('abort', done, { once: true });
        });
      }
      // Shutting down: gives a deadline to finish; what remains dies as `lost` and the expired lease makes another worker take over.
      // The deadline is cancelled at the end: a forgotten timer keeps the process alive by graceMs after everything has already closed (DAT-151).
      let graceTimer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([dispatcher.idle(), new Promise(resolve => { graceTimer = setTimeout(resolve, graceMs); })]);
      clearTimeout(graceTimer);
      for (const controller of aborters) controller.abort('lost');
      await dispatcher.idle();
    },
  };
  return dispatcher;
}
