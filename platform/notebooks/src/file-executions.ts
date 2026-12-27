// Workspace file run (DAT-248, SQL-07 and JOB-01), as in the reference: editor runs .py or open .sql and job's
// "Python script" task runs a .py with command line parameters. No new executable: Python publishes the file as artifact
// `file` addressed by digest and passes by Runs → dispatcher → `workers/python/worker.py` (the same sandbox, profile and limits
// of notebook: closed network, read only rootfs, user without privilege, memory, CPU and budget time, only declared datasets and
// SQL is a private internal query of who runs, by the owner Queries, such as the SQL cells on the notebook.
import { randomUUID } from 'node:crypto';
import { record } from '@datacube/audit';
import type { CatalogService } from '@datacube/catalog';
import { Denied, hidden, unwrap, assertIdempotencyKey, beginIdempotent, finishIdempotent, lockWorkspace, createFilesService } from '@datacube/catalog';
import { Refusal, assertValid, digest } from '@datacube/contracts-ts';
import type { ArtifactManifest, Budget, ExecutionSpec, FileExecuteRequest, FileExecution, FileExecutionOutput, Principal, ResourceRef, Run, RuntimeSelection, WorkspaceFile } from '@datacube/contracts-ts';
import type { Database, TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { currentPolicyVersion, decideAndAudit, publishPolicy } from '@datacube/policy';
import type { DecideOptions } from '@datacube/policy';
import type { QueriesService } from '@datacube/queries';
import { contentDigest, executionIdentity, getArtifact, getRuntimeVersion, registerArtifact, systemPrincipal } from '@datacube/runs';
import type { CommitPublisher, RunsService, ServerlessWorkload } from '@datacube/runs';
import { envelope, failureText, invalid, notebookBudget, refOf, sameSnapshot, validated } from './model.ts';
import type { Envelope, SourceAccess } from './model.ts';
import { scriptSource } from './python.ts';

export interface FileContext { requestId: string; computePoolId?: string; serverless?: ServerlessWorkload }
export interface FileExecutionsOptions { catalog: CatalogService; queries: QueriesService; runs: RunsService; policy: DecideOptions; now?: () => Date }
/** Plan frozen at admission: what runs, with which digest, from whom and with which sources. */
export interface FilePlan { definition: ResourceRef; definitionDigest: string; principalContext: string; sources: SourceAccess[]; runtime?: RuntimeSelection; computePoolId?: string; runId: string | null; specDigest: string | null }
interface StoredOutput { runId: string; fencingToken: number; digest: string; payload: Envelope }
export interface FileExecutionRow { execution_id: string; file_id: string; file_revision: number; subject_id: string; principal: Principal; language: 'python' | 'sql'; parameters: string[]; plan: FilePlan; outputs: Record<string, StoredOutput>; stop_requested: boolean; created_at: Date }
/** Internal source (job script Python task): file path in workspace, which turns sys.argv[0]. */
export interface FileExecuteOrigin { path?: string }
export class FileResultRejected extends Error {}

const terminal = new Set(['succeeded', 'failed', 'canceled', 'expired']);
const columns = 'execution_id,file_id,file_revision,subject_id,principal,language,parameters,plan,outputs,stop_requested,created_at';
/** File Run Budget: same as notebook (Python 128 MiB, 256 MiB in python-3.12-data; SQL 256 MiB; 30 s; 10 s CPU; no egress). */
export const fileBudget = (language: 'python' | 'sql', runtime?: RuntimeSelection): Budget => ({ ...notebookBudget(language), ...(language === 'python' && runtime?.name === 'python-3.12-data' ? { memoryBytes: 256 * 1024 ** 2 } : {}) });

/** Immutable script artifact: the wrapper font with the file and path; the digest identifies the version. */
export function fileArtifact(fileRef: ResourceRef, revision: number, source: string, path: string, runtime?: RuntimeSelection): { ref: ResourceRef; manifest: ArtifactManifest; content: string } {
  const content = JSON.stringify({ language: 'python', entrypoint: 'main', source: scriptSource(source, path), secrets: [], outputs: [], ...(runtime ? { runtime } : {}) });
  const hash = contentDigest(content);
  const ref: ResourceRef = { ...fileRef, kind: 'file', version: `r${revision}.${hash.slice(7, 39)}` };
  return { ref, content, manifest: { ref: { ...ref, kind: 'artifact' }, kind: 'file', semver: '1.0.0', state: 'published', digest: hash, schemaVersion: '1', apiCompatibility: { min: '1.0.0', max: '1.9.9' }, runtimeCompatibility: { min: '1.0.0', max: '1.9.9' }, dependencies: [], permissions: [], sbomDigest: hash, provenanceDigest: hash, signature: { keyId: 'datacube-sem-assinatura', algorithm: 'ed25519', value: 'arquivo-de-usuario-sem-assinatura' } } };
}

export function createFileExecutions(options: FileExecutionsOptions) {
  const { catalog, queries, runs, policy } = options;
  const now = options.now ?? (() => new Date());
  const files = createFilesService(catalog);
  const principalContext = (i: ResolvedIdentity) => digest({ kind: i.principal.subjectKind, purpose: i.principal.purpose, delegate: i.principal.delegatedSubjectId ?? null });
  const ref = (s: TenantSession, i: ResolvedIdentity, kind: string, id: string, version = '1') => refOf(s.tenantId, i.principal.workspaceId, kind, id, version);

  /**
   * * Can run in the file (`execute` permission of type `file`). The file owner has Can manage, as in the reference: in the first execution
   * receives the explicit `owner-file-<id>` rule (read, edit and execute), which the admission of run confers. Delegation never grants.
   */
  async function canRun(s: TenantSession, i: ResolvedIdentity, file: WorkspaceFile, ctx: FileContext): Promise<boolean> {
    const resource = ref(s, i, 'file', file.ref.id);
    const { decision } = await decideAndAudit(s, i, { resource, operation: 'execute', purpose: i.principal.purpose }, ctx, policy);
    if (decision.allow && decision.rowFilterDigest === null) return true;
    if (i.delegate || i.principal.delegatedSubjectId || file.asset.ownerSubjectId !== i.principal.subjectId) return false;
    const owner = (await s.query<{ owner_kind: string | null }>('SELECT owner_kind FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3', [s.tenantId, i.principal.workspaceId, file.ref.id])).rows[0];
    if (!owner || (owner.owner_kind !== null && owner.owner_kind !== i.principal.subjectKind)) return false;
    await publishPolicy(s, { actor: i.principal, requestId: ctx.requestId }, { policyId: `owner-file-${file.ref.id}`, workspaceId: i.principal.workspaceId, subject: { kind: i.principal.subjectKind, id: i.principal.subjectId }, resource: { kind: 'file', id: file.ref.id }, operations: ['read', 'write', 'execute'] });
    const again = await decideAndAudit(s, i, { resource, operation: 'execute', purpose: i.principal.purpose }, ctx, policy);
    return again.decision.allow && again.decision.rowFilterDigest === null;
  }
  async function sources(s: TenantSession, i: ResolvedIdentity, datasets: ResourceRef[], ctx: FileContext): Promise<SourceAccess[] | Denied> {
    const result: SourceAccess[] = [];
    if (new Set(datasets.map(d => d.id)).size !== datasets.length) throw invalid('datasets');
    for (const d of datasets) {
      if (d.kind !== 'dataset' || d.tenantId !== s.tenantId || d.workspaceId !== i.principal.workspaceId) return hidden();
      const access = await catalog.datasetAccess(s, i, d.id, ctx);
      if (access instanceof Denied) return hidden();
      if (d.version !== 'current' && d.version !== access.snapshot.resource.version) return hidden();
      result.push({ snapshot: access.snapshot, columns: access.schema.columns.map(c => c.name).filter(c => access.decision.allowedColumns.includes(c)).sort(), rowFilterDigest: access.decision.rowFilterDigest });
    }
    return result;
  }
  /** Each reading remakes the policy of the sources: it revoked or changed the snapshot, the execution some (404) for those who started it. */
  async function revalidate(s: TenantSession, i: ResolvedIdentity, plan: FilePlan, ctx: FileContext): Promise<boolean> {
    for (const source of plan.sources) {
      const current = await catalog.datasetAccess(s, i, source.snapshot.resource.id, ctx);
      if (current instanceof Denied || !sameSnapshot(current.snapshot, source.snapshot) || current.decision.rowFilterDigest !== source.rowFilterDigest || source.columns.some(c => !current.decision.allowedColumns.includes(c))) return false;
    }
    return true;
  }
  async function load(s: TenantSession, i: ResolvedIdentity, fileId: string, executionId: string, ctx: FileContext, lock = false): Promise<FileExecutionRow | Denied> {
    const asset = await catalog.getAsset(s, i, fileId, ctx);
    if (asset instanceof Denied || asset.kind !== 'file') return hidden();
    const row = (await s.query<FileExecutionRow>(`SELECT ${columns} FROM transformacao.file_executions WHERE tenant_id=$1 AND workspace_id=$2 AND execution_id=$3 AND file_id=$4 AND subject_id=$5${lock ? ' FOR UPDATE' : ''}`, [s.tenantId, i.principal.workspaceId, executionId, fileId, i.principal.subjectId])).rows[0];
    if (!row || row.plan.principalContext !== principalContext(i) || !await revalidate(s, i, row.plan, ctx)) return hidden();
    return row;
  }
  async function runOf(s: TenantSession, i: ResolvedIdentity, row: FileExecutionRow, ctx: FileContext): Promise<Run | null> {
    if (!row.plan.runId) return null;
    const r = await runs.getRun(s, i, row.plan.runId, ctx);
    if (!r.ok || r.value.specDigest !== row.plan.specDigest) throw new Refusal(404, 'not_found');
    return r.value;
  }
  function storedOutput(row: FileExecutionRow, run: Run): StoredOutput | null {
    const receipt = run.receipt;
    if (run.state !== 'succeeded' || !receipt) return null;
    const found = row.outputs[receipt.attemptId];
    if (!found || found.runId !== run.ref.id || found.fencingToken !== receipt.fencingToken || !receipt.outputChecksums.includes(found.digest) || digest(found.payload) !== found.digest) return null;
    return found;
  }
  async function view(s: TenantSession, i: ResolvedIdentity, row: FileExecutionRow, ctx: FileContext): Promise<FileExecution> {
    const run = await runOf(s, i, row, ctx);
    let state: FileExecution['state'] = 'running', failureCode: string | null = null, outputs: FileExecutionOutput[] = [];
    if (run?.state === 'succeeded') {
      if (row.language === 'python') {
        const out = storedOutput(row, run);
        if (!out) { state = 'failed'; failureCode = 'output_unavailable'; }
        else { outputs = out.payload.outputs as FileExecutionOutput[]; state = out.payload.failed ? 'failed' : 'succeeded'; failureCode = out.payload.failed ? 'script_error' : null; }
      } else {
        const table = await catalog.readResult(s, i, run.ref.id, { limit: 100 }, ctx);
        if (table instanceof Denied) throw new Refusal(404, 'not_found');
        const value: FileExecutionOutput = { kind: 'table', columns: table.schema.columns.slice(0, 100).map(c => c.name), rows: table.rows.map(r => r.slice(0, 100).map(v => { if (v.value !== null && typeof v.value !== 'string' && typeof v.value !== 'boolean') throw new Refusal(422, 'capability_unsupported'); return typeof v.value === 'string' ? v.value.slice(0, 2048) : v.value; })), truncated: table.schema.columns.length > 100 || table.page.nextCursor !== null };
        if (Buffer.byteLength(JSON.stringify(value)) > 120000) { value.rows = []; value.truncated = true; }
        outputs = [value]; state = 'succeeded';
      }
    } else if (run && ['failed', 'canceled', 'expired'].includes(run.state)) {
      state = run.state as FileExecution['state']; failureCode = run.failure?.code ?? run.state;
      if (run.failure) outputs = [{ kind: 'error', text: failureText(run, row.language as 'python' | 'sql', fileBudget(row.language as 'python' | 'sql')).slice(0, 16384), truncated: false }];
    }
    return assertValid<FileExecution>('FileExecution', { ref: ref(s, i, 'file-execution', row.execution_id), file: ref(s, i, 'file', row.file_id, String(row.file_revision)), fileRevision: row.file_revision, language: row.language, parameters: row.parameters, state, run: run?.ref ?? null, failureCode, outputs, createdAt: new Date(row.created_at).toISOString() });
  }
  const service = {
    /** Admits the Run of the file (202): Python in the isolated worker, SQL by the owner Queries. The requested revision must be the current one (409). */
    async execute(s: TenantSession, i: ResolvedIdentity, fileId: string, request: unknown, key: string, ctx: FileContext, origin: FileExecuteOrigin = {}): Promise<FileExecution | Denied> {
      const body = validated<FileExecuteRequest>('FileExecuteRequest', request); assertIdempotencyKey(key);
      const ws = i.principal.workspaceId;
      await lockWorkspace(s, ws);
      const file = await files.get(s, i, fileId, ctx);
      if (file instanceof Denied) return hidden();
      if (!await canRun(s, i, file, ctx)) return new Denied(403, 'forbidden');
      const language = file.language === 'python' || file.language === 'sql' ? file.language : null;
      if (!language) throw new Refusal(422, 'capability_unsupported', [{ field: 'language', reason: 'unsupported' }], { message: `Only .py and .sql files can run. ${file.name} is ${file.language}.` });
      if (language === 'sql' && (body.parameters?.length || body.runtime)) throw invalid('parameters');
      const hash = digest({ ws, fileId, body, origin, ...(ctx.computePoolId ? { computePoolId: ctx.computePoolId } : {}) });
      const previous = await beginIdempotent<FileExecution>(s, i.principal.subjectId, 'files.execute', key, hash);
      if (previous.replay) {
        const existing = await load(s, i, fileId, previous.replay.ref.id, ctx);
        return existing instanceof Denied ? existing : previous.replay;
      }
      if (body.revision !== undefined && body.revision !== file.revision) throw new Refusal(409, 'revision_conflict');
      if (!file.content.trim()) throw new Refusal(400, 'invalid_schema', [{ field: 'content', reason: 'required' }], { message: `${file.name} is empty. Write the code, save it and run again.` });
      if (body.runtime && (await getRuntimeVersion(s, ws, body.runtime))?.language !== 'python') throw new Refusal(422, 'capability_unsupported', [{ field: 'runtime', reason: 'unsupported' }]);
      const declared = await sources(s, i, body.datasets ?? [], ctx); if (declared instanceof Denied) return declared;
      if (!ctx.computePoolId) await runs.requireServerless(s, i, ctx.serverless ?? 'interactive', ctx);
      const executionId = randomUUID(), parameters = body.parameters ?? [];
      const runtime = body.runtime;
      const plan: FilePlan = { definition: file.ref, definitionDigest: '', principalContext: principalContext(i), sources: declared, ...(runtime ? { runtime } : {}), ...(ctx.computePoolId ? { computePoolId: ctx.computePoolId } : {}), runId: null, specDigest: null };
      let outcome: Awaited<ReturnType<RunsService['submit']>>;
      if (language === 'python') {
        const artifact = fileArtifact(ref(s, i, 'file', file.ref.id), file.revision, file.content, origin.path ?? file.name, runtime);
        const existing = await getArtifact(s, ws, 'file', artifact.ref.id, artifact.ref.version);
        if (existing) { if (existing.manifest.digest !== artifact.manifest.digest || existing.content !== artifact.content) throw new Refusal(409, 'revision_conflict'); }
        else await registerArtifact(s, { actor: i.principal, requestId: ctx.requestId }, { manifest: artifact.manifest, content: artifact.content });
        plan.definition = artifact.ref; plan.definitionDigest = artifact.manifest.digest;
        outcome = await runs.submit(s, i, { definition: artifact.ref, runtime: ref(s, i, 'runtime', runtime?.name ?? 'python-3.12', runtime?.version ?? '1'), inputs: declared.map(d => d.snapshot), parameters: { argv: { type: 'string', value: JSON.stringify(parameters) } }, budget: fileBudget('python', runtime) }, { ...ctx, key: `file-run-${executionId}` });
      } else {
        // Private internal consultation, off the public list and the Query History (prefix sample-), with explicit Can run of who runs.
        const saved = unwrap(await queries.save(s, i, { queryId: `sample-file-${executionId}`, sql: file.content, dialect: 'duckdb', parameters: null, datasets: body.datasets ?? [] }, `file-query-${executionId}`, { ...ctx, internal: true }));
        await publishPolicy(s, { actor: i.principal, requestId: ctx.requestId }, { policyId: `file-query-${executionId}`, workspaceId: ws, subject: { kind: i.principal.subjectKind, id: i.principal.subjectId }, resource: { kind: 'query', id: saved.ref.id }, operations: ['read', 'execute'] });
        const inputs = unwrap(await sources(s, i, saved.datasets, ctx));
        const artifact = await getArtifact(s, ws, saved.ref.kind, saved.ref.id, saved.ref.version);
        if (!artifact) throw new Refusal(404, 'not_found');
        plan.definition = saved.ref; plan.definitionDigest = artifact.manifest.digest; plan.sources = inputs;
        outcome = await queries.run(s, i, { query: saved.ref, ...(inputs.length ? { inputs: inputs.map(d => d.snapshot) } : {}), parameters: {}, budget: fileBudget('sql') }, `file-run-${executionId}`, ctx);
      }
      if (!outcome.ok) throw outcome.refusal;
      plan.runId = outcome.value.run.ref.id; plan.specDigest = outcome.value.run.specDigest;
      const createdAt = now();
      await s.query('INSERT INTO transformacao.file_executions (tenant_id,workspace_id,execution_id,file_id,file_revision,subject_id,principal,language,parameters,plan,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9::jsonb,$10::jsonb,$11)', [s.tenantId, ws, executionId, file.ref.id, file.revision, i.principal.subjectId, JSON.stringify(i.principal), language, JSON.stringify(parameters), JSON.stringify(plan), createdAt]);
      // The trail takes the code digest and the amount of parameters, never text or values.
      await record(s, { principal: i.principal, operation: 'files.execute', resource: { kind: 'file', id: file.ref.id }, decision: 'allowed', policyVersion: await currentPolicyVersion(s, ws, policy.versionKey), requestId: ctx.requestId, payload: { executionId, language, revision: file.revision, commandDigest: plan.definitionDigest, parameterCount: parameters.length } });
      const row: FileExecutionRow = { execution_id: executionId, file_id: file.ref.id, file_revision: file.revision, subject_id: i.principal.subjectId, principal: i.principal, language, parameters, plan, outputs: {}, stop_requested: false, created_at: createdAt };
      const result = await view(s, i, row, ctx);
      await finishIdempotent(s, i.principal.subjectId, 'files.execute', key, hash, result);
      return result;
    },
    /** Monitor and exit from execution, only from who started it; no side effect. */
    async execution(s: TenantSession, i: ResolvedIdentity, fileId: string, executionId: string, ctx: FileContext): Promise<FileExecution | Denied> {
      const row = await load(s, i, fileId, executionId, ctx);
      return row instanceof Denied ? row : view(s, i, row, ctx);
    },
    /** Stop: Requests cancellation of the real run; the monitor shows cancelled when the executable confirms. */
    async cancel(s: TenantSession, i: ResolvedIdentity, fileId: string, executionId: string, request: unknown, key: string, ctx: FileContext): Promise<FileExecution | Denied> {
      validated('NotebookAdvanceRequest', request); assertIdempotencyKey(key);
      await lockWorkspace(s, i.principal.workspaceId);
      const row = await load(s, i, fileId, executionId, ctx, true); if (row instanceof Denied) return row;
      const run = await runOf(s, i, row, ctx);
      if (run && !terminal.has(run.state) && !['committing', 'cancel_requested'].includes(run.state)) {
        const stopped = await runs.cancel(s, i, run.ref.id, { reason: 'user', expectedRevision: run.revision }, { ...ctx, key: `file-stop-${key}`, ifMatch: run.revision });
        if (!stopped.ok) throw stopped.refusal;
      }
      await s.query('UPDATE transformacao.file_executions SET stop_requested=true WHERE tenant_id=$1 AND workspace_id=$2 AND execution_id=$3', [s.tenantId, i.principal.workspaceId, executionId]);
      await record(s, { principal: i.principal, operation: 'files.stop', resource: { kind: 'file', id: fileId }, decision: 'allowed', policyVersion: await currentPolicyVersion(s, i.principal.workspaceId, policy.versionKey), requestId: ctx.requestId, payload: { executionId } });
      return view(s, i, { ...row, stop_requested: true }, ctx);
    },
    /** Job cancellation (Cancel run): Only the person the task performs; never gives access to the file or output. */
    async cancelCoordinated(s: TenantSession, ws: string, executionId: string, caller: Pick<Principal, 'subjectId' | 'subjectKind'>, ctx: FileContext): Promise<boolean | null> {
      await lockWorkspace(s, ws);
      const row = (await s.query<FileExecutionRow>(`SELECT ${columns} FROM transformacao.file_executions WHERE tenant_id=$1 AND workspace_id=$2 AND execution_id=$3 FOR UPDATE`, [s.tenantId, ws, executionId])).rows[0];
      if (!row || row.subject_id !== caller.subjectId || row.principal.subjectKind !== caller.subjectKind) return null;
      await s.query('UPDATE transformacao.file_executions SET stop_requested=true WHERE tenant_id=$1 AND workspace_id=$2 AND execution_id=$3', [s.tenantId, ws, executionId]);
      if (!row.plan.runId) return false;
      const identity = await executionIdentity(s, { ...row.principal, sessionExpiresAt: new Date(now().getTime() + 60000).toISOString() }, { refreshPrincipal: true });
      let pending = false;
      if (!identity) { const state = await runs.cancelRevoked(s, ws, row.plan.runId, row.principal, ctx); pending = !state || !terminal.has(state); }
      else {
        const found = await runs.getRun(s, identity, row.plan.runId, ctx);
        if (!found.ok) pending = true;
        else if (!terminal.has(found.value.state)) {
          if (['committing', 'cancel_requested'].includes(found.value.state)) pending = true;
          else { const stopped = await runs.cancel(s, identity, row.plan.runId, { reason: 'user', expectedRevision: found.value.revision }, { ...ctx, key: `file-stop-${executionId}`, ifMatch: found.value.revision }); pending = !stopped.ok || !terminal.has(stopped.value.run.state); }
        }
      }
      await record(s, { principal: systemPrincipal(s.tenantId, ws, 'file-job-cleanup', now()), operation: 'files.stop', resource: { kind: 'file', id: row.file_id }, decision: 'allowed', policyVersion: await currentPolicyVersion(s, ws, policy.versionKey), requestId: ctx.requestId, payload: { executionId, pending } });
      return pending;
    },
  };
  return service;
}
export type FileExecutionsService = ReturnType<typeof createFileExecutions>;

async function findByRun(s: TenantSession, workspaceId: string, runId: string): Promise<FileExecutionRow | null> {
  return (await s.query<FileExecutionRow>(`SELECT ${columns} FROM transformacao.file_executions WHERE tenant_id=$1 AND workspace_id=$2 AND plan->>'runId'=$3`, [s.tenantId, workspaceId, runId])).rows[0] ?? null;
}
export interface FileScope { tenantId: string; workspaceId: string; runId: string; attemptId: string }
/** Internal dispatcher port, no HTTP route: guard Python output by attempt; only goes after the commit that confers the digest. */
export function createFileResultSink(options: { db: Database; subject: string; runs: RunsService; now?: () => Date }) {
  return { async accept(scope: FileScope, spec: ExecutionSpec, value: unknown): Promise<void> {
    await options.db.withTenant(scope.tenantId, async s => {
      const found = await findByRun(s, scope.workspaceId, scope.runId);
      if (!found || found.language !== 'python') return;
      const i = await executionIdentity(s, spec.principal, { refreshPrincipal: true });
      if (!i || spec.ref.tenantId !== scope.tenantId || spec.ref.workspaceId !== scope.workspaceId || spec.principal.workspaceId !== scope.workspaceId || found.subject_id !== i.principal.subjectId || found.plan.definitionDigest !== spec.definitionDigest || found.plan.specDigest !== digest(spec)) throw new FileResultRejected();
      const r = await options.runs.getRun(s, i, scope.runId, { requestId: 'file-sink-run' });
      const a = await options.runs.getAttempt(s, i, scope.runId, scope.attemptId, { requestId: 'file-sink-attempt' });
      if (!r.ok || !a.ok || r.value.state !== 'running' || r.value.activeAttemptId !== scope.attemptId || r.value.specDigest !== found.plan.specDigest || a.value.state !== 'running' || Date.parse(a.value.lease.expiresAt) <= (options.now?.() ?? new Date()).getTime()) throw new FileResultRejected();
      let payload: Envelope;
      try { payload = envelope(value); } catch { throw new FileResultRejected(); }
      const stored: StoredOutput = { runId: scope.runId, fencingToken: a.value.lease.fencingToken, digest: digest(payload), payload };
      const existing = found.outputs[scope.attemptId];
      if (existing) {
        if (existing.digest !== stored.digest || existing.fencingToken !== stored.fencingToken) throw new FileResultRejected();
        return;
      }
      await s.query('UPDATE transformacao.file_executions SET outputs = outputs || jsonb_build_object($4::text, $5::jsonb) WHERE tenant_id=$1 AND workspace_id=$2 AND execution_id=$3', [s.tenantId, scope.workspaceId, found.execution_id, scope.attemptId, JSON.stringify(stored)]);
    }, { subject: options.subject });
  } };
}
/** Checks the exit saved by sink in the commit transaction: the receipt connects the output to the winning attempt. */
export function createFilePublisher(base: CommitPublisher): CommitPublisher {
  return { ...base, async publish(s, input) {
    const published = await base.publish(s, input);
    const found = await findByRun(s, input.run.workspace_id, input.run.run_id);
    if (!found || found.language !== 'python') return published;
    const i = await executionIdentity(s, input.run.spec.principal, { refreshPrincipal: true });
    if (!i || found.subject_id !== i.principal.subjectId || found.plan.specDigest !== digest(input.run.spec)) throw new Refusal(403, 'policy_revoked');
    const out = found.outputs[input.attempt.attempt_id];
    if (!out || out.runId !== input.run.run_id || out.digest !== input.commit.validatedOutputDigest || out.fencingToken !== input.commit.fencingToken) throw new Refusal(403, 'forbidden');
    return { ...published, outputChecksums: [out.digest] };
  } };
}
