// Ontology functions (DAT-120). Use the caller's tenant transaction and the principal resolved by Identity.
// Keep policy decisions, effects and audit records in that transaction.
// The creator receives read, write, execute and publish on function/<id> (ofn-<apiName>). Policy governs other users.
// Publish immutable, increasing versions using If-Match on the function revision and Idempotency-Key.
// The Runs function artifact pins the catalog runtime so it cannot be removed while in use.
// test runs a draft in Live Preview with write permission. call runs the published version with execute permission.
// Read objects and links as the caller. Return the dispatcher result only with a commit receipt, visible only to the caller.
import { randomUUID } from 'node:crypto';
import { record } from '@datacube/audit';
import { Denied, beginIdempotent, finishIdempotent, hidden, lockWorkspace } from '@datacube/catalog';
import { Refusal, assertValid, digest, isValid } from '@datacube/contracts-ts';
import type { Budget, FunctionOutput, FunctionParameter, OntologyFunction, OntologyFunctionCreate, OntologyFunctionExecution, OntologyFunctionExecutionRequest, OntologyFunctionPage, OntologyFunctionVersion, OntologyFunctionVersionPage, OntologyFunctionVersionRequest, ResourceRef, Run } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import {workspaceAdminIdentity} from '@datacube/identity';
import type { ResolvedIdentity } from '@datacube/identity';
import { readObjectForFunction } from '@datacube/ontology';
import type { OntologyService } from '@datacube/ontology';
import { currentPolicyVersion, decideAndAudit, publishPolicy } from '@datacube/policy';
import type { DecideOptions } from '@datacube/policy';
import { getArtifact, registerArtifact, requireRuntime, functionRunObservations,terminalRunStates } from '@datacube/runs';
import type { RunsService } from '@datacube/runs';
import { argumentValue, argumentsParameter, artifactVersionOf, checkDraft, definitionContent, draftDigest, functionArtifact, functionBudget, functionIdOf, invalid, maxArgumentChars, testArtifactVersionOf, typedResult } from './model.ts';
import type { Draft, Envelope, Language } from './model.ts';

export interface Context { requestId: string }
/** Internal reading only of run control whose owner has already been checked in the execution of
 * Function. The delegation continues to be applied to all data of ontology. */
export function runOwnerIdentity(i:ResolvedIdentity):ResolvedIdentity{
 const {delegatedSubjectId:_,...principal}=i.principal;
 return {...i,principal,delegate:null};
}
export interface FunctionsServiceOptions {
  runs: RunsService;
  ontology: OntologyService;
  policy: DecideOptions;
  /** Execution budget (`functionBudget()` standard); pool can drop, never climb. */
  budget?: Budget;
  now?: () => Date;
}
interface FunctionConsumer { kind: 'action' | 'workshop' | 'logic' | 'agent'; id: string; name: string; version: string; notice: string | null; resource_kind: string }
interface FunctionRow { function_id: string; api_name: string; display_name: string; description: string | null; language: Language; owner_subject_id: string; latest_version: string | null; revision: number; created_at: Date; updated_at: Date; draft: Draft | null; status: 'active' | 'deprecated' | 'deleted' }
/** Exit guarded by sink, by attempt. */
export interface StoredOutput { runId: string; fencingToken: number; digest: string; payload: Envelope }
export interface ExecutionRow { execution_id: string; function_id: string; subject_id: string; mode: 'test' | 'call'; version: string | null; artifact_version: string; run_id: string | null; spec_digest: string | null; output_type: FunctionOutput; parameters:FunctionParameter[]|null; arguments:OntologyFunctionExecutionRequest['arguments']|null; preparations:Record<string,string>; document: OntologyFunctionExecution; outputs: Record<string, StoredOutput> }

const semverOrder = (v: string) => v.split('.').map(Number) as [number, number, number];
const newer = (a: string, b: string) => { const x = semverOrder(a), y = semverOrder(b); for (let n = 0; n < 3; n++) if (x[n] !== y[n]) return x[n]! > y[n]!; return false; };
const iso = (value: Date) => new Date(value).toISOString();
const view = (r: FunctionRow): OntologyFunction => assertValid<OntologyFunction>('OntologyFunction', { id: r.function_id, apiName: r.api_name, displayName: r.display_name, description: r.description, language: r.language, ownerSubjectId: r.owner_subject_id, latestVersion: r.latest_version, revision: r.revision, createdAt: iso(r.created_at), updatedAt: iso(r.updated_at), status: r.status });
const columns = 'function_id, api_name, display_name, description, language, owner_subject_id, latest_version, revision, created_at, updated_at, draft, status';
export const executionColumns = 'execution_id, function_id, subject_id, mode, version, artifact_version, run_id, spec_digest, output_type, parameters, arguments, preparations, document, outputs';

/** Policy denial and "does not exist" return as `Denied` (the path of decision survives COMMIT; the route launches with `unwrap`); the rest follows as exception. */
async function denying<T>(work: () => Promise<T>): Promise<T | Denied> {
  try { return await work(); } catch (error) { if (error instanceof Denied) return error; throw error; }
}

export async function resolveFunctionArguments(ontology:OntologyService,s:TenantSession,i:ResolvedIdentity,parameters:readonly FunctionParameter[],given:OntologyFunctionExecutionRequest['arguments'],ctx:Context):Promise<string>{
    if (Object.keys(given).some(name => !parameters.some(p => p.name === name))) throw invalid('arguments');
    const out: Record<string, unknown> = {};
    for (const parameter of parameters) {
      const value = given[parameter.name];
      if (value === undefined) throw new Refusal(400, 'invalid_schema', [{ field: `arguments.${parameter.name}`, reason: 'required' }]);
      if (parameter.type === 'object' || parameter.type === 'objectList') {
        const ids = value.type === 'object' && parameter.type === 'object' ? [value.objectId] : value.type === 'objectList' && parameter.type === 'objectList' ? value.objectIds : null;
        if (!ids) throw invalid(`arguments.${parameter.name}`);
        const objects = [];
        for (const objectId of ids) {
          const object = await readObjectForFunction(ontology, s, i, { objectId, objectType: parameter.objectType!, links: parameter.links ?? [] }, ctx);
          if (!object) throw new Denied(404, 'not_found', [{ field: `arguments.${parameter.name}`, reason: 'denied' }]);
          objects.push(object);
        }
        out[parameter.name] = parameter.type === 'object' ? objects[0] : objects;
      } else {
        if (value.type === 'object' || value.type === 'objectList') throw invalid(`arguments.${parameter.name}`);
        out[parameter.name] = argumentValue(parameter, value);
      }
    }
    const text = JSON.stringify(out);
    if (text.length > maxArgumentChars) throw new Refusal(429, 'quota_exceeded', [{ field: 'arguments', reason: 'denied' }]);
    return text;
  }

export function createFunctionsService(options: FunctionsServiceOptions) {
  const { runs, ontology, policy } = options;
  const budget = options.budget ?? functionBudget();
  const ws = (i: ResolvedIdentity) => i.principal.workspaceId;
  const ref = (s: TenantSession, i: ResolvedIdentity, kind: string, id: string, version = '1'): ResourceRef => ({ tenantId: s.tenantId, workspaceId: ws(i), kind, id, version });
  async function allowed(s: TenantSession, i: ResolvedIdentity, id: string, operation: string, ctx: Context): Promise<boolean> {
    const { decision } = await decideAndAudit(s, i, { resource: ref(s, i, 'function', id), operation, purpose: i.principal.purpose }, ctx, policy);
    return decision.allow;
  }
  async function usedBy(s: TenantSession, i: ResolvedIdentity, id: string, ctx: Context) {
    const rows = (await s.query<FunctionConsumer>('SELECT consumer_kind AS kind, consumer_id AS id, consumer_name AS name, version, notice, resource_kind FROM ontologia.function_consumers WHERE tenant_id=$1 AND workspace_id=$2 AND function_id=$3 ORDER BY consumer_kind,consumer_id', [s.tenantId, ws(i), id])).rows;
    const items: Omit<FunctionConsumer, 'resource_kind'>[] = [];
    for (const r of rows) {
      if (items.length >= 100) break;
      const { decision } = await decideAndAudit(s, i, { resource: ref(s, i, r.resource_kind, r.id), operation: 'read', purpose: i.principal.purpose }, ctx, policy);
      if (decision.allow) { const { resource_kind: _, ...item } = r; items.push(item); }
    }
    return { items, count: rows.length };
  }
  async function row(s: TenantSession, i: ResolvedIdentity, id: string, lock = false): Promise<FunctionRow | null> {
    return (await s.query<FunctionRow>(`SELECT ${columns} FROM ontologia.functions WHERE tenant_id=$1 AND workspace_id=$2 AND function_id=$3${lock ? ' FOR UPDATE' : ''}`, [s.tenantId, ws(i), id])).rows[0] ?? null;
  }
  /** The function that callers can read; without reading (or nonexistent) is 404, without revealing whether it exists. */
  async function readable(s: TenantSession, i: ResolvedIdentity, id: string, ctx: Context, lock = false): Promise<FunctionRow> {
    const found = await row(s, i, id, lock);
    if (!found || found.status === 'deleted' || !await allowed(s, i, id, 'read', ctx)) throw hidden();
    return found;
  }
  async function versionRow(s: TenantSession, i: ResolvedIdentity, id: string, version: string): Promise<{ document: OntologyFunctionVersion; artifact_version: string } | null> {
    return (await s.query<{ document: OntologyFunctionVersion; artifact_version: string }>('SELECT document, artifact_version FROM ontologia.function_versions WHERE tenant_id=$1 AND workspace_id=$2 AND function_id=$3 AND version=$4', [s.tenantId, ws(i), id, version])).rows[0] ?? null;
  }
  const audit = (s: TenantSession, i: ResolvedIdentity, operation: string, id: string, ctx: Context, payload: Record<string, unknown>) =>
    currentPolicyVersion(s, ws(i), policy.versionKey).then(policyVersion => record(s, { principal: i.principal, operation, resource: { kind: 'function', id }, decision: 'allowed', policyVersion, requestId: ctx.requestId, payload }));

  /** Declared arguments -> JSON delivered to function. Objects read now, as one who calls; object he does not see is 404 (without saying if it exists). */
  async function resolveArguments(s: TenantSession, i: ResolvedIdentity, parameters: readonly FunctionParameter[], given: OntologyFunctionExecutionRequest['arguments'], ctx: Context): Promise<string> {
    return resolveFunctionArguments(ontology,s,i,parameters,given,ctx);
  }



  async function runOf(s: TenantSession, i: ResolvedIdentity, e: ExecutionRow, ctx: Context): Promise<Run | null> {
    if (!e.run_id) return null;
    const r = await runs.getRun(s, runOwnerIdentity(i), e.run_id, ctx);
    return r.ok && r.value.specDigest === e.spec_digest ? r.value : null;
  }
  /** Execution status from run: success only with the commit receipt and the exit that the commit has provided. */
  async function observe(s: TenantSession, i: ResolvedIdentity, e: ExecutionRow, ctx: Context): Promise<OntologyFunctionExecution> {
    // History of 0010 has no original IDs to revalidate: never returns the old snapshot.
    if(!e.parameters||!e.arguments)throw hidden();
    const doc = structuredClone(e.document);
    const run = await runOf(s, i, e, ctx);
    if (!run) throw hidden();
    if (run.state === 'succeeded' && run.receipt) {
      const stored = e.outputs[run.receipt.attemptId];
      doc.finishedAt = run.receipt.committedAt;
      doc.usage.durationMillis = Math.max(0, Date.parse(run.receipt.committedAt) - Date.parse(run.createdAt));
      if (!stored || stored.runId !== run.ref.id || !run.receipt.outputChecksums.includes(stored.digest) || digest(stored.payload) !== stored.digest) {
        Object.assign(doc, { state: 'failed', failure: { code: 'output_unavailable', status: 503 } });
      } else {
        const current=await resolveArguments(s,i,e.parameters,e.arguments,ctx);
        if(e.preparations[run.receipt.attemptId]!==digest(current))throw hidden();
        doc.logs = stored.payload.logs;
        doc.logsTruncated = stored.payload.logsTruncated;
        doc.usage.outputBytes = Buffer.byteLength(JSON.stringify(stored.payload));
        doc.usage.cpuMillisObserved=stored.payload.usage?.cpuMillis??null;
        doc.usage.maxProcessResidentBytes=stored.payload.usage?.maxProcessResidentBytes??null;
        const result = stored.payload.error === undefined ? typedResult(e.output_type, stored.payload.value) : null;
        if (stored.payload.error !== undefined) Object.assign(doc, { state: 'failed', failure: { code: 'function_error', status: 422 }, logs: [...doc.logs, stored.payload.error].slice(-100) });
        else if (!result) Object.assign(doc, { state: 'failed', failure: { code: 'invalid_output', status: 422 } });
        else Object.assign(doc, { state: 'succeeded', result });
      }
      doc.revision = 2;
    } else if (['failed', 'canceled', 'expired'].includes(run.state)) {
      Object.assign(doc, { state: 'failed', failure: { code: run.failure?.code ?? run.state, status: run.failure?.status ?? 503 }, revision: 2 });
      const timing = (await functionRunObservations(s, ws(i), [e.run_id!]))[0];
      if (timing) { doc.usage.durationMillis = timing.duration_millis; doc.finishedAt = timing.finished_at ? iso(timing.finished_at) : null; }
    }
    return assertValid<OntologyFunctionExecution>('OntologyFunctionExecution', doc);
  }
  async function loadExecution(s: TenantSession, i: ResolvedIdentity, executionId: string): Promise<ExecutionRow | null> {
    return (await s.query<ExecutionRow>(`SELECT ${executionColumns} FROM ontologia.function_executions WHERE tenant_id=$1 AND workspace_id=$2 AND execution_id=$3 AND subject_id=$4 AND delegate_subject_id IS NOT DISTINCT FROM $5::text`, [s.tenantId, ws(i), executionId, i.principal.subjectId,i.delegate?.subjectId??null])).rows[0] ?? null;
  }

  return {
    allowed, observe,
    /** DAT-126: Signature of the published version for an Action fix it. null if it does not exist, has been deleted or the person cannot execute it. */
    async inspect(s: TenantSession, i: ResolvedIdentity, id: string, version: string, ctx: Context) {
      const fn = await row(s, i, id);
      if (!fn || fn.status === 'deleted' || !await allowed(s, i, id, 'read', ctx) || !await allowed(s, i, id, 'execute', ctx)) return null;
      const found = await versionRow(s, i, id, version);
      return found ? { parameters: found.document.parameters, output: found.document.output, deprecated: fn.status === 'deprecated', revision: fn.revision } : null;
    },
    /** DAT-126: the execution (and arguments you have made) of a call from the person himself, for an Action to use the result. */
    async callResult(s: TenantSession, i: ResolvedIdentity, executionId: string, ctx: Context) {
      const found = await loadExecution(s, i, executionId);
      if (!found || !found.arguments) return null;
      try { return { execution: await observe(s, i, found, ctx), arguments: found.arguments as Record<string, unknown> }; }
      catch (error) { if (error instanceof Denied) return null; throw error; }
    },
    // DAT-125: restricted draft to those who write. Single head/common revision
    // prevents two tabs from saving over each other or publishing an old revision.
    async draft(s: TenantSession, i: ResolvedIdentity, id: string, ctx: Context) {
      return denying(async () => {
        const fn = await readable(s, i, id, ctx);
        if (!await allowed(s, i, id, 'write', ctx)) throw new Denied(403, 'forbidden');
        return assertValid('OntologyFunctionDraftState', { draft: fn.draft, revision: fn.revision });
      });
    },
    async saveDraft(s: TenantSession, i: ResolvedIdentity, id: string, body: unknown, expectedRevision: number, key: string, ctx: Context) {
      return denying(async () => {
        if (!isValid('OntologyFunctionDraft', body)) throw invalid();
        const draft = body as Draft;
        const fn = await readable(s, i, id, ctx, true);
        if (!await allowed(s, i, id, 'write', ctx)) throw new Denied(403, 'forbidden');
        const hash = digest({ ws: ws(i), id, draft, expectedRevision });
        const receipt = await beginIdempotent<{ draft: Draft | null; revision: number }>(s, i.principal.subjectId, 'ontology_function.draft', key, hash);
        if (receipt.replay) return receipt.replay;
        if (fn.revision !== expectedRevision) throw new Refusal(409, 'revision_conflict');
        if (fn.status !== 'active') throw new Refusal(409, 'invalid_transition');
        checkDraft(fn.language, draft);
        await s.query('UPDATE ontologia.functions SET draft=$4::jsonb, revision=revision+1, updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND function_id=$3', [s.tenantId, ws(i), id, JSON.stringify(draft)]);
        const result = assertValid('OntologyFunctionDraftState', { draft, revision: fn.revision + 1 });
        await audit(s, i, 'ontology_function.draft', id, ctx, { sourceDigest: digest(draft.source) });
        await finishIdempotent(s, i.principal.subjectId, 'ontology_function.draft', key, hash, result);
        return result;
      });
    },
    async lifecycle(s: TenantSession, i: ResolvedIdentity, id: string, body: unknown, expectedRevision: number, key: string, ctx: Context) {
      return denying(async () => {
        if (!isValid('OntologyFunctionLifecycleRequest', body)) throw invalid();
        const { status } = body as { status: 'deprecated' | 'deleted' };
        const fn = await row(s, i, id, true);
        if (!fn || !await allowed(s, i, id, 'read', ctx)) throw hidden();
        if (!await allowed(s, i, id, 'write', ctx)) throw new Denied(403, 'forbidden');
        if(status==='deleted'&&(i.delegate||i.principal.delegatedSubjectId||fn.owner_subject_id!==i.principal.subjectId&&!await workspaceAdminIdentity(s,i,ws(i))))throw new Denied(403,'forbidden');
        const hash = digest({ ws: ws(i), id, status, expectedRevision });
        const receipt = await beginIdempotent<OntologyFunction>(s, i.principal.subjectId, 'ontology_function.lifecycle', key, hash);
        if (receipt.replay) return receipt.replay;
        if (fn.status === 'deleted') throw hidden();
        if (fn.revision !== expectedRevision) throw new Refusal(409, 'revision_conflict');
        const consumers = await usedBy(s, i, id, ctx);
        if (status === 'deleted' && consumers.count) throw new Refusal(409, 'invalid_transition', [{ field: 'usedBy', reason: 'conflict' }]);
        if(status==='deleted'&&(await s.query('SELECT 1 FROM ontologia.function_executions e JOIN fundacao.runs r USING(tenant_id,workspace_id,run_id) WHERE e.tenant_id=$1 AND e.workspace_id=$2 AND e.function_id=$3 AND r.state<>ALL($4::text[]) LIMIT 1',[s.tenantId,ws(i),id,[...terminalRunStates]])).rows.length)throw new Refusal(409,'invalid_transition',[{field:'executions',reason:'conflict'}]);
        await s.query('UPDATE ontologia.functions SET status=$4, revision=revision+1, updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND function_id=$3', [s.tenantId, ws(i), id, status]);
        if (status === 'deprecated') await s.query("UPDATE ontologia.function_consumers SET notice='Function deprecated. Keep the pinned version or choose a replacement.' WHERE tenant_id=$1 AND workspace_id=$2 AND function_id=$3", [s.tenantId, ws(i), id]);
        await audit(s, i, 'ontology_function.lifecycle', id, ctx, { status });
        // Delete receipt returns the last valid representation; GET goes to 404.
        const result = view({ ...fn, status, revision: fn.revision + 1 });
        await finishIdempotent(s, i.principal.subjectId, 'ontology_function.lifecycle', key, hash, result);
        return result;
      });
    },
    async insights(s: TenantSession, i: ResolvedIdentity, id: string, ctx: Context) {
      return denying(async () => {
        await readable(s, i, id, ctx);
        const since = new Date((options.now?.() ?? new Date()).getTime() - 30 * 86400000).toISOString();
        const executions = (await s.query<ExecutionRow>(`SELECT ${executionColumns} FROM ontologia.function_executions WHERE tenant_id=$1 AND workspace_id=$2 AND function_id=$3 AND created_at >= $4`, [s.tenantId, ws(i), id, since])).rows;
        const observations = new Map((await functionRunObservations(s, ws(i), executions.flatMap(e => e.run_id ? [e.run_id] : []))).map(r => [r.run_id, r]));
        let successfulRuns = 0, failedRuns = 0, running = 0;
        const daily = new Map<string, { date: string; successfulRuns: number; failedRuns: number }>();
        const durations: number[] = [];
        for (const e of executions) {
          const r = observations.get(e.run_id ?? '');
          if (!r) continue;
          const date = e.document.createdAt.slice(0, 10), before = successfulRuns;
          if (r.state === 'succeeded' && r.receipt) {
            const out = e.outputs[r.receipt.attemptId];
            if (out && r.receipt.outputChecksums.includes(out.digest) && digest(out.payload) === out.digest && out.payload.error === undefined && typedResult(e.output_type, out.payload.value)) successfulRuns++;
            else failedRuns++;
          } else if (['failed', 'canceled', 'expired'].includes(r.state)) failedRuns++;
          else { running++; continue; }
          const day = daily.get(date) ?? { date, successfulRuns: 0, failedRuns: 0 };
          if (successfulRuns > before) day.successfulRuns++; else day.failedRuns++;
          daily.set(date, day);
          if (r.duration_millis !== null) durations.push(r.duration_millis);
        }
        durations.sort((a, b) => a - b);
        const consumers = await usedBy(s, i, id, ctx);
        return assertValid('OntologyFunctionInsights', { days: 30, successfulRuns, failedRuns, running, p95DurationMillis: durations.length ? durations[Math.ceil(durations.length * .95) - 1] : null, daily: [...daily.values()].sort((a,b)=>b.date.localeCompare(a.date)), usedBy: consumers.items, usedByCount: consumers.count, limits: { timeoutSeconds: budget.timeoutSeconds, memoryMiB: Math.floor(budget.memoryBytes / 1024 ** 2) } });
      });
    },
    /** POST /v1/ontology-functions. */
    async create(s: TenantSession, i: ResolvedIdentity, body: unknown, key: string, ctx: Context): Promise<OntologyFunction | Denied> {
      return denying(async () => {
        if (!isValid('OntologyFunctionCreate', body)) throw invalid();
        const request = body as OntologyFunctionCreate;
        const id = functionIdOf(request.apiName);
        await lockWorkspace(s, ws(i));
        const hash = digest({ ws: ws(i), request });
        const receipt = await beginIdempotent<OntologyFunction>(s, i.principal.subjectId, 'ontology_function.create', key, hash);
        if (receipt.replay) return receipt.replay;
        if (!await allowed(s, i, id, 'create', ctx)) throw new Denied(403, 'forbidden');
        if (await row(s, i, id)) throw new Refusal(409, 'revision_conflict', [{ field: 'apiName', reason: 'conflict' }]);
        await s.query('INSERT INTO ontologia.functions (tenant_id, workspace_id, function_id, api_name, display_name, description, language, owner_subject_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
          [s.tenantId, ws(i), id, request.apiName, request.displayName, request.description ?? null, request.language, i.principal.subjectId]);
        await publishPolicy(s, { actor: i.principal, requestId: ctx.requestId }, { policyId: `owner-${id}`, workspaceId: ws(i), subject: { kind: i.principal.subjectKind, id: i.principal.subjectId }, resource: { kind: 'function', id }, operations: ['read', 'write', 'execute', 'publish'] });
        const created = view((await row(s, i, id))!);
        await audit(s, i, 'ontology_function.create', id, ctx, { apiName: request.apiName, language: request.language });
        await finishIdempotent(s, i.principal.subjectId, 'ontology_function.create', key, hash, created);
        return created;
      });
    },
    /** GET /v1/ontology-functions: the ones you call can read, the latest ones first. */
    async list(s: TenantSession, i: ResolvedIdentity, ctx: Context): Promise<OntologyFunctionPage | Denied> {
      return denying(async () => {
        const rows = (await s.query<FunctionRow>(`SELECT ${columns} FROM ontologia.functions WHERE tenant_id=$1 AND workspace_id=$2 ORDER BY updated_at DESC, function_id LIMIT 1000`, [s.tenantId, ws(i)])).rows;
        const items: OntologyFunction[] = [];
        for (const r of rows) if (r.status !== 'deleted' && items.length < 100 && await allowed(s, i, r.function_id, 'read', ctx)) items.push(view(r));
        return assertValid<OntologyFunctionPage>('OntologyFunctionPage', { items, nextCursor: null });
      });
    },
    async get(s: TenantSession, i: ResolvedIdentity, id: string, ctx: Context): Promise<OntologyFunction | Denied> {
      return denying(async () => {
        return view(await readable(s, i, id, ctx));
      });
    },
    async versions(s: TenantSession, i: ResolvedIdentity, id: string, ctx: Context): Promise<OntologyFunctionVersionPage | Denied> {
      return denying(async () => {
        await readable(s, i, id, ctx);
        const rows = (await s.query<{ document: OntologyFunctionVersion }>('SELECT document FROM ontologia.function_versions WHERE tenant_id=$1 AND workspace_id=$2 AND function_id=$3 ORDER BY published_at DESC LIMIT 100', [s.tenantId, ws(i), id])).rows;
        return assertValid<OntologyFunctionVersionPage>('OntologyFunctionVersionPage', { items: rows.map(r => r.document) });
      });
    },
    async version(s: TenantSession, i: ResolvedIdentity, id: string, version: string, ctx: Context): Promise<OntologyFunctionVersion | Denied> {
      return denying(async () => {
        await readable(s, i, id, ctx);
        const found = await versionRow(s, i, id, version);
        if (!found) throw hidden();
        return found.document;
      });
    },
    /** POST /v1/ontology-functions/{id}/versions: publishes the (immutable) version with If-Match = Function revision. */
    async publish(s: TenantSession, i: ResolvedIdentity, id: string, body: unknown, expectedRevision: number, key: string, ctx: Context): Promise<OntologyFunctionVersion | Denied> {
      return denying(async () => {
        if (!isValid('OntologyFunctionVersionRequest', body)) throw invalid();
        const request = body as OntologyFunctionVersionRequest;
        const hash = digest({ ws: ws(i), id, request, expectedRevision });
        const receipt = await beginIdempotent<OntologyFunctionVersion>(s, i.principal.subjectId, 'ontology_function.publish', key, hash);
        if (receipt.replay) return receipt.replay;
        const fn = await readable(s, i, id, ctx, true);
        if (!await allowed(s, i, id, 'publish', ctx)) throw new Denied(403, 'forbidden');
        if (fn.status !== 'active') throw new Refusal(409, 'invalid_transition');
        if (fn.revision !== expectedRevision) throw new Refusal(409, 'revision_conflict', [{ field: 'if-match', reason: 'conflict' }]);
        if (await versionRow(s, i, id, request.version)) throw new Refusal(409, 'revision_conflict', [{ field: 'version', reason: 'conflict' }]);
        if (fn.latest_version && !newer(request.version, fn.latest_version)) throw new Refusal(409, 'invalid_transition', [{ field: 'version', reason: 'conflict' }]);
        const { version, ...draft } = request;
        const runtime = checkDraft(fn.language, draft);
        const content = await definitionContent(fn.language, draft, runtime);
        const artifactVersion = artifactVersionOf(version);
        const registered = await registerArtifact(s, { actor: i.principal, requestId: ctx.requestId, owner: 'functions' }, functionArtifact(ref(s, i, 'function', id, artifactVersion), version, content));
        const document = assertValid<OntologyFunctionVersion>('OntologyFunctionVersion', {
          functionId: id, version, runtime: draft.runtime, language: fn.language, entrypoint: draft.entrypoint, parameters: draft.parameters, output: draft.output,
          sourceDigest: digest(draft.source), artifactDigest: registered.manifest.digest, publishedBy: i.principal.subjectId, publishedAt: (options.now?.() ?? new Date()).toISOString(), configuration: draft.configuration ?? { timeoutSeconds: 30, memoryMiB: 256 },
        });
        await s.query('INSERT INTO ontologia.function_versions (tenant_id, workspace_id, function_id, version, artifact_version, document) VALUES ($1,$2,$3,$4,$5,$6::jsonb)', [s.tenantId, ws(i), id, version, artifactVersion, JSON.stringify(document)]);
        await s.query('UPDATE ontologia.functions SET latest_version=$4, draft=$5::jsonb, revision=revision+1, updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND function_id=$3', [s.tenantId, ws(i), id, version, JSON.stringify(draft)]);
        await s.query("UPDATE ontologia.function_consumers SET notice=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND function_id=$3 AND version<>$5", [s.tenantId, ws(i), id, `Version ${version} is available. The current binding is unchanged.`, version]);
        await audit(s, i, 'ontology_function.publish', id, ctx, { version, runtime: draft.runtime, artifactDigest: document.artifactDigest });
        await finishIdempotent(s, i.principal.subjectId, 'ontology_function.publish', key, hash, document);
        return document;
      });
    },
    /** POST /v1/ontology-functions/{id}/executions (202): draft test or call of published version. */
    async execute(s: TenantSession, i: ResolvedIdentity, id: string, body: unknown, expectedRevision: number, key: string, ctx: Context): Promise<OntologyFunctionExecution | Denied> {
      return denying(async () => {
        if (!isValid('OntologyFunctionExecutionRequest', body)) throw invalid();
        const request = body as OntologyFunctionExecutionRequest;
        const operation = `ontology_function.${request.mode}`;
        const hash = digest({ ws: ws(i), id, request, expectedRevision });
        const receipt = await beginIdempotent<{ executionId: string }>(s, i.principal.subjectId, operation, key, hash);
        if (receipt.replay) {
          const again = await loadExecution(s, i, receipt.replay.executionId);
          if (!again) throw hidden();
          return observe(s, i, again, ctx);
        }
        const fn = await readable(s, i, id, ctx, true);
        if (fn.revision !== expectedRevision) throw new Refusal(409, 'revision_conflict', [{ field: 'if-match', reason: 'conflict' }]);
        let draft: Draft, artifactVersion: string, version: string | null = null;
        if (request.mode === 'test') {
          // Live Preview: Only those who edit Function test a draft; the trial version is not listed or callable.
          if (!await allowed(s, i, id, 'write', ctx)) throw new Denied(403, 'forbidden');
          draft = request.draft!;
          const runtime = checkDraft(fn.language, draft);
          artifactVersion = testArtifactVersionOf(draftDigest(fn.language, draft));
          if (!await getArtifact(s, ws(i), 'function', id, artifactVersion)) await registerArtifact(s, { actor: i.principal, requestId: ctx.requestId, owner: 'functions' }, functionArtifact(ref(s, i, 'function', id, artifactVersion), '0.0.0', await definitionContent(fn.language, draft, runtime)));
        } else {
          if (!await allowed(s, i, id, 'execute', ctx)) throw new Denied(403, 'forbidden');
          version = request.version ?? fn.latest_version;
          const published = version ? await versionRow(s, i, id, version) : null;
          if (!published) throw hidden();
          const { functionId: _f, version: _v, sourceDigest: _s, artifactDigest: _a, publishedBy: _p, publishedAt: _t, language: _l, ...rest } = published.document;
          draft = { ...rest, source: '' };
          artifactVersion = published.artifact_version;
        }
        const runtime = checkDraft(fn.language, draft);
        const configured = { ...budget, memoryBytes: Math.min(budget.memoryBytes, (draft.configuration?.memoryMiB ?? 256) * 1024 ** 2), timeoutSeconds: Math.min(budget.timeoutSeconds, draft.configuration?.timeoutSeconds ?? 30) };
        const executionBudget = request.budget ?? configured;
        if (executionBudget.egressHosts.length || (['cpuMillis', 'memoryBytes', 'timeoutSeconds', 'inputBytes', 'outputBytes', 'maxCalls'] as const).some(k => executionBudget[k] > configured[k])) throw new Refusal(429, 'quota_exceeded');
        await resolveArguments(s, i, draft.parameters, request.arguments, ctx);
        const args = JSON.stringify(request.arguments);
        const executionId = `ofx-${randomUUID()}`;
        const submitted = await runs.submit(s, i, {
          definition: ref(s, i, 'function', id, artifactVersion), runtime: ref(s, i, 'runtime', runtime.engines.code.runtimeId, runtime.version),
          inputs: [], parameters: { [argumentsParameter]: { type: 'string', value: args } }, budget:executionBudget,
        }, { key: executionId, requestId: ctx.requestId, definitionOwner: 'functions' });
        if (!submitted.ok) throw submitted.refusal;
        const run = submitted.value.run;
        const now = (options.now?.() ?? new Date()).toISOString();
        const document = assertValid<OntologyFunctionExecution>('OntologyFunctionExecution', {
          id: executionId, functionId: id, mode: request.mode, version, runtime: draft.runtime, subjectId: i.principal.subjectId, state: 'running', run: run.ref, result: null, failure: null,
          logs: [], logsTruncated: false, usage: { cpuMillisLimit: executionBudget.cpuMillis, memoryBytesLimit: executionBudget.memoryBytes, timeoutSeconds: executionBudget.timeoutSeconds, outputBytes: null, durationMillis: null }, revision: 1, createdAt: now, finishedAt: null,
        });
        await s.query('INSERT INTO ontologia.function_executions (tenant_id, workspace_id, execution_id, function_id, subject_id, mode, version, artifact_version, run_id, spec_digest, output_type, document, parameters, arguments, delegate_subject_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12::jsonb,$13::jsonb,$14::jsonb,$15)',
          [s.tenantId, ws(i), executionId, id, i.principal.subjectId, request.mode, version, artifactVersion, run.ref.id, run.specDigest, JSON.stringify(draft.output), JSON.stringify(document), JSON.stringify(draft.parameters), JSON.stringify(request.arguments),i.delegate?.subjectId??null]);
        await audit(s, i, operation, id, ctx, { executionId, version, artifactVersion, runtime: draft.runtime, runId: run.ref.id });
        await finishIdempotent(s, i.principal.subjectId, operation, key, hash, { executionId });
        return document;
      });
    },
    /** GET /v1/ontology-function-executions/{id}: only those who asked for the execution see it. */
    async execution(s: TenantSession, i: ResolvedIdentity, executionId: string, ctx: Context): Promise<OntologyFunctionExecution | Denied> {
      return denying(async () => {
        const found = await loadExecution(s, i, executionId);
        if (!found) throw hidden();
        return observe(s, i, found, ctx);
      });
    },
  };
}
export type FunctionsService = ReturnType<typeof createFunctionsService>;
