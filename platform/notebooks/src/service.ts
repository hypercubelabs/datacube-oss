import { recordVerbose, workspaceOption } from '../../settings/src/service.ts';
import { randomUUID } from 'node:crypto';
import { record } from '@datacube/audit';
import type { CatalogService } from '@datacube/catalog';
import { Denied, hidden, unwrap, assertIdempotencyKey, beginIdempotent, finishIdempotent, lockWorkspace } from '@datacube/catalog';
import { Refusal, assertValid, digest } from '@datacube/contracts-ts';
import type { ParameterValues, Principal, LogicalSchema, RuntimeSelection, NotebookCell, NotebookCreateRequest, NotebookSaveRequest, NotebookDocument, NotebookExecution, NotebookExecuteRequest, NotebookOutput, NotebookOutputPage, NotebookVersionPage, ResourceRef, Run, WorkspaceAsset } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { currentPolicyVersion, decideAndAudit, publishPolicy } from '@datacube/policy';
import type { DecideOptions } from '@datacube/policy';
import type { QueriesService } from '@datacube/queries';
import { parameterizeSql } from '@datacube/queries';
import { executionIdentity, systemPrincipal, getArtifact, registerArtifact, getRuntimeVersion } from '@datacube/runs';
import type { RunsService, ServerlessWorkload } from '@datacube/runs';
import { signCursor, verifyCursor } from '@datacube/search';
import { createFileExecutions } from './file-executions.ts';
import { artifactVersion, failureText, invalid, notebookBudget, pythonArtifact, refOf, sameSnapshot, validateCells, validated } from './model.ts';
import type { Envelope, PlanCell, SourceAccess } from './model.ts';

export interface Context {
  requestId: string;
  computePoolId?: string;
  /** Which standard computer is valid when no pool has been chosen; the job informs `automated`. */
  serverless?: ServerlessWorkload;
  interactive?: boolean;
  onCapacityRefused?: (runtime: ResourceRef) => void;
}
export interface NotebooksOptions { catalog: CatalogService; queries: QueriesService; runs: RunsService; policy: DecideOptions; cursorKey: Uint8Array; now?: () => Date }
export interface ExecutionRow { principal: Principal | null; stop_requested: boolean; notebook_id: string; execution_id: string; subject_id: string; revision: number; document: NotebookExecution; plan: PlanCell[] }
interface OutputRow { run_id: string; attempt_id: string; fencing_token: string; result_digest: string; payload: Envelope }
export interface PageQuery { cursor?: string; limit?: number }

export function createNotebooksService(options: NotebooksOptions) {
  const { catalog, queries, runs, policy, cursorKey } = options;
  if (cursorKey.length < 32) throw new RangeError('Invalid cursorKey');
  const now = options.now ?? (() => new Date());
  const principalContext = (i: ResolvedIdentity) => digest({ kind: i.principal.subjectKind, purpose: i.principal.purpose, delegate: i.principal.delegatedSubjectId ?? null });
  const args = (s: TenantSession, i: ResolvedIdentity, id: string) => [s.tenantId, i.principal.workspaceId, id];
  const ref = (s: TenantSession, i: ResolvedIdentity, kind: string, id: string, version = '1') => refOf(s.tenantId, i.principal.workspaceId, kind, id, version);
  async function authorize(s: TenantSession, i: ResolvedIdentity, id: string, operation: string, ctx: Context): Promise<Denied | null> {
    const { decision } = await decideAndAudit(s, i, { resource: ref(s, i, 'notebook', id), operation, purpose: i.principal.purpose }, ctx, policy);
    return decision.allow ? null : hidden();
  }
  async function asset(s: TenantSession, i: ResolvedIdentity, id: string, ctx: Context): Promise<WorkspaceAsset | Denied> {
    const a = await catalog.getAsset(s, i, id, ctx);
    return a instanceof Denied || a.kind !== 'notebook' ? hidden() : a;
  }
  async function get(s: TenantSession, i: ResolvedIdentity, id: string, version: string | null, ctx: Context): Promise<NotebookDocument | Denied> {
    const a = await asset(s, i, id, ctx);
    if (a instanceof Denied) return a;
    const head = (await s.query<{ current_version: string }>('SELECT current_version FROM transformacao.notebooks WHERE tenant_id=$1 AND workspace_id=$2 AND notebook_id=$3', args(s, i, id))).rows[0];
    const label = version ?? head?.current_version;
    if (!head || !label || !/^v[1-9][0-9]{0,8}$/.test(label)) return hidden();
    const v = await catalog.getVersion(s, i, id, label, ctx);
    if (v instanceof Denied) return hidden();
    const row = (await s.query<{ document: NotebookDocument }>('SELECT document FROM transformacao.notebook_versions WHERE tenant_id=$1 AND workspace_id=$2 AND notebook_id=$3 AND version_no=$4', [...args(s, i, id), Number(label.slice(1))])).rows[0];
    if (!row || v.digest !== digest({ language: row.document.language, cells: row.document.cells, ...(row.document.runtime ? { runtime: row.document.runtime } : {}) })) return hidden();
    return { ...row.document, asset: a, revision: a.revision, version: v,certification:a.certification??null };
  }
  async function putVersion(s: TenantSession, i: ResolvedIdentity, a: WorkspaceAsset, language: NotebookDocument['language'], cells: NotebookCell[], parent: ResourceRef | null, key: string, ctx: Context, outputs?: NotebookOutput[], runtime?: RuntimeSelection): Promise<NotebookDocument> {
    if (runtime && (await getRuntimeVersion(s, i.principal.workspaceId, runtime))?.language !== 'python') throw new Refusal(422, 'capability_unsupported');
    const v = unwrap(await catalog.createVersion(s, i, a.ref.id, { branch: 'main', parent, manifestDigest: digest({ language, cells, ...(runtime ? { runtime } : {}) }), publish: true }, a.revision, key, ctx));
    const updated = unwrap(await catalog.getAsset(s, i, a.ref.id, ctx));
    const doc = assertValid<NotebookDocument>('NotebookDocument', { ref: ref(s, i, 'notebook', a.ref.id, v.ref.version), asset: updated, version: v, language, cells, revision: updated.revision, certification:updated.certification??null, executionMode: 'stateless', ...(outputs?{outputs}:{}), ...(runtime ? { runtime } : {}) });
    for (const cell of cells) if (cell.kind === 'code' && (cell.language ?? language) === 'python') {
      const definition = ref(s, i, 'notebook', a.ref.id, artifactVersion(v.ref.version, cell.id));
      await registerArtifact(s, { actor: i.principal, requestId: ctx.requestId }, pythonArtifact(definition, cell.source, runtime));
    }
    await s.query('INSERT INTO transformacao.notebook_versions (tenant_id,workspace_id,notebook_id,version_no,document) VALUES ($1,$2,$3,$4,$5::jsonb)', [...args(s, i, a.ref.id), Number(v.ref.version.slice(1)), JSON.stringify(doc)]);
    await s.query('UPDATE transformacao.notebooks SET current_version=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND notebook_id=$3', [...args(s, i, a.ref.id), v.ref.version]);
    return doc;
  }
  async function sources(s: TenantSession, i: ResolvedIdentity, datasets: ResourceRef[], ctx: Context): Promise<SourceAccess[] | Denied> {
    const result: SourceAccess[] = [];
    if (datasets.length > 16 || new Set(datasets.map(d => d.id)).size !== datasets.length) throw invalid('datasets');
    for (const d of datasets) {
      if (d.kind !== 'dataset' || d.tenantId !== s.tenantId || d.workspaceId !== i.principal.workspaceId) return hidden();
      const access = await catalog.datasetAccess(s, i, d.id, ctx);
      if (access instanceof Denied) return hidden();
      if (d.version !== 'current' && d.version !== access.snapshot.resource.version) return hidden();
      result.push({ snapshot: access.snapshot, columns: access.schema.columns.map(c => c.name).filter(c => access.decision.allowedColumns.includes(c)).sort(), rowFilterDigest: access.decision.rowFilterDigest });
    }
    return result;
  }
  async function revalidate(s: TenantSession, i: ResolvedIdentity, plan: PlanCell[], ctx: Context): Promise<Denied | null> {
    for (const p of plan) for (const source of p.sources) {
      const current = await catalog.datasetAccess(s, i, source.snapshot.resource.id, ctx);
      if (current instanceof Denied || !sameSnapshot(current.snapshot, source.snapshot) || current.decision.rowFilterDigest !== source.rowFilterDigest || source.columns.some(c => !current.decision.allowedColumns.includes(c))) return hidden();
    }
    return null;
  }
  async function loadExecution(s: TenantSession, i: ResolvedIdentity, id: string, executionId: string, ctx: Context, lock = false): Promise<ExecutionRow | Denied> {
    if (await asset(s, i, id, ctx) instanceof Denied) return hidden();
    const row = (await s.query<ExecutionRow>(`SELECT notebook_id, execution_id, subject_id, revision, document, plan, principal, stop_requested FROM transformacao.notebook_executions WHERE tenant_id=$1 AND workspace_id=$2 AND execution_id=$3 AND notebook_id=$4 AND subject_id=$5${lock ? ' FOR UPDATE' : ''}`, [...args(s, i, executionId), id, i.principal.subjectId])).rows[0];
    if (!row || row.plan.some(p => p.principalContext !== principalContext(i))) return hidden();
    return await revalidate(s, i, row.plan, ctx) ?? row;
  }
  async function runOf(s: TenantSession, i: ResolvedIdentity, p: PlanCell, ctx: Context): Promise<Run> {
    if (!p.runId) throw new Refusal(409, 'revision_conflict');
    const r = await runs.getRun(s, i, p.runId, ctx);
    if (!r.ok || r.value.specDigest !== p.specDigest) throw new Refusal(404, 'not_found');
    return r.value;
  }
  async function storedOutput(s: TenantSession, i: ResolvedIdentity, row: ExecutionRow, p: PlanCell, run: Run): Promise<OutputRow | null> {
    if (run.state !== 'succeeded' || !run.receipt) return null;
    const receipt = run.receipt;
    const found = (await s.query<OutputRow>('SELECT run_id,attempt_id,fencing_token,result_digest,payload FROM transformacao.notebook_outputs WHERE tenant_id=$1 AND workspace_id=$2 AND execution_id=$3 AND cell_id=$4 AND attempt_id=$5', [...args(s, i, row.execution_id), p.cellId, receipt.attemptId])).rows[0];
    if (!found || found.run_id !== run.ref.id || Number(found.fencing_token) !== receipt.fencingToken || !receipt.outputChecksums.includes(found.result_digest) || digest(found.payload) !== found.result_digest) return null;
    return found;
  }
  async function observe(s: TenantSession, i: ResolvedIdentity, row: ExecutionRow, ctx: Context): Promise<NotebookExecution> {
    const doc = structuredClone(row.document);
    for (const cell of doc.cells) {
      const p = row.plan.find(p => p.cellId === cell.cellId)!;
      if (!p.runId) continue;
      const run = await runOf(s, i, p, ctx);
      if (run.state === 'succeeded') {
        const value = p.language === 'python' ? await storedOutput(s, i, row, p, run) : null;
        cell.state = p.language === 'python' && (!value || value.payload.failed) ? 'failed' : 'succeeded';
        cell.failureCode = cell.state === 'failed' ? (value ? 'cell_error' : 'output_unavailable') : null;
      } else if (['failed', 'canceled', 'expired'].includes(run.state)) {
        cell.state = run.state as 'failed' | 'canceled' | 'expired';
        cell.failureCode = run.failure?.code ?? run.state;
      } else cell.state = 'running';
    }
    doc.state = doc.cells.some(c => ['failed', 'canceled', 'expired'].includes(c.state)) ? 'failed' : doc.cells.every(c => c.state === 'succeeded') ? 'succeeded' : 'running';
    return assertValid<NotebookExecution>('NotebookExecution', doc);
  }
  async function submit(s: TenantSession, i: ResolvedIdentity, row: ExecutionRow, index: number, ctx: Context): Promise<void> {
    const p = row.plan[index]!;
    const inputs = p.sources.map(s => s.snapshot);
    const key = `nb-run-${row.execution_id}-${index}`;
    const capturedContext = { requestId: ctx.requestId, computePoolId: p.computePoolId };
    const runtime = p.language === 'python'
      ? ref(s, i, 'runtime', p.runtime?.name ?? 'python-3.12', p.runtime?.version ?? '1')
      : null;
    const outcome = runtime === null
      ? await queries.run(s, i, { query: p.definition, inputs, parameters: p.parameters ?? {}, budget: notebookBudget('sql') }, key, capturedContext)
      : await runs.submit(s, i, { definition: p.definition, runtime, inputs, parameters: p.parameters ?? {}, budget: { ...notebookBudget('python'), ...(p.runtime?.name==='python-3.12-ml'?{memoryBytes:512*1024**2}:p.runtime?.name==='python-3.12-data'?{memoryBytes:256*1024**2}:{}) } }, { ...capturedContext, key });
    if (!outcome.ok) {
      const {refusal} = outcome;
      if (runtime && !p.computePoolId && refusal.status === 429 && refusal.details.some(detail => detail.field === 'compute.capacity')) {
        ctx.onCapacityRefused?.(runtime);
      }
      throw refusal;
    }
    p.runId = outcome.value.run.ref.id;
    p.specDigest = outcome.value.run.specDigest;
    row.document.cells[index]!.run = outcome.value.run.ref;
    row.document.cells[index]!.state = 'running';
  }
  async function saveExecution(s: TenantSession, i: ResolvedIdentity, row: ExecutionRow): Promise<void> {
    await s.query('UPDATE transformacao.notebook_executions SET revision=$4, document=$5::jsonb, plan=$6::jsonb WHERE tenant_id=$1 AND workspace_id=$2 AND execution_id=$3', [...args(s, i, row.execution_id), row.document.revision, JSON.stringify(row.document), JSON.stringify(row.plan)]);
  }
  async function pagination(s: TenantSession, i: ResolvedIdentity, name: string, query: PageQuery) {
    const limit = query.limit ?? 20;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw invalid('limit');
    const binding = { t: s.tenantId, w: i.principal.workspaceId, s: i.principal.subjectId, d: i.principal.delegatedSubjectId ?? null, purpose: i.principal.purpose, p: await currentPolicyVersion(s, i.principal.workspaceId, policy.versionKey), f: `notebooks:${name}`, l: String(limit) };
    const offset = query.cursor ? verifyCursor(cursorKey, 'workspace-cursor', query.cursor, binding, now().getTime(), { staleKeys: ['p'] }) : 0;
    return { limit, offset, next: (n: number) => signCursor(cursorKey, 'workspace-cursor', binding, n, now().getTime() + 600000) };
  }
  const service = {
    get, loadExecution, revalidate,
    /** Workspace file run (.py and .sql) and Python job script task (DAT-248, SQL-07 and JOB-01). */
    files: createFileExecutions({ catalog, queries, runs, policy, now }),
    /** Internal cleaning of an already captured execution without giving access to the notebook or results. */
    async cancelCoordinatedExecution(s: TenantSession, ws: string, executionId: string, caller: Pick<Principal, 'subjectId' | 'subjectKind'>, ctx: Context): Promise<boolean | null> {
      await lockWorkspace(s, ws);
      const row = (await s.query<ExecutionRow>('SELECT notebook_id,execution_id,subject_id,revision,document,plan,principal,stop_requested FROM transformacao.notebook_executions WHERE tenant_id=$1 AND workspace_id=$2 AND execution_id=$3 FOR UPDATE', [s.tenantId, ws, executionId])).rows[0];
      if (!row?.principal || row.subject_id !== caller.subjectId || row.principal.subjectKind !== caller.subjectKind) return null;
      await s.query('UPDATE transformacao.notebook_executions SET stop_requested=true WHERE tenant_id=$1 AND workspace_id=$2 AND execution_id=$3', [s.tenantId, ws, executionId]);
      const identity = await executionIdentity(s, { ...row.principal, sessionExpiresAt: new Date(now().getTime()+60000).toISOString() }, { refreshPrincipal: true });
      const terminal = new Set(['succeeded','failed','canceled','expired']);
      let pending = false;
      for (const cell of row.plan) {
        if (!cell.runId) continue;
        if (!identity) {
          const state = await runs.cancelRevoked(s, ws, cell.runId, row.principal, ctx);
          pending ||= !state || !terminal.has(state);
          continue;
        }
        const found = await runs.getRun(s, identity, cell.runId, ctx);
        if (!found.ok) { pending = true; continue; }
        if (terminal.has(found.value.state)) continue;
        if (['committing','cancel_requested'].includes(found.value.state)) { pending = true; continue; }
        const stopped = await runs.cancel(s, identity, cell.runId, { reason: 'user', expectedRevision: found.value.revision }, { ...ctx, key: `nb-stop-${executionId}-${cell.runId}`, ifMatch: found.value.revision });
        pending ||= !stopped.ok || !terminal.has(stopped.value.run.state);
      }
      if (!pending) {
        row.document.state = 'failed'; row.document.revision++;
        for (const cell of row.document.cells) if (['pending','running'].includes(cell.state)) cell.state = 'canceled';
        await s.query('UPDATE transformacao.notebook_executions SET revision=$4,document=$5 WHERE tenant_id=$1 AND workspace_id=$2 AND execution_id=$3', [s.tenantId, ws, executionId, row.document.revision, JSON.stringify(row.document)]);
      }
      await record(s, { principal: systemPrincipal(s.tenantId, ws, 'notebook-job-cleanup', now()), operation: 'notebooks.stop', resource: { kind: 'notebook', id: row.notebook_id }, decision: 'allowed', policyVersion: await currentPolicyVersion(s, ws, policy.versionKey), requestId: ctx.requestId, payload: { executionId, pending } });
      return pending;
    },
    async create(s: TenantSession, i: ResolvedIdentity, request: unknown, key: string, ctx: Context, outputs?: NotebookOutput[]): Promise<NotebookDocument | Denied> {
      const body = validated<NotebookCreateRequest>('NotebookCreateRequest', request); validateCells(body.cells); assertIdempotencyKey(key);
      await lockWorkspace(s, i.principal.workspaceId);
      const hash = digest({ workspace: i.principal.workspaceId, body });
      const previous = await beginIdempotent<NotebookDocument>(s, i.principal.subjectId, 'notebooks.create', key, hash);
      if (previous.replay) return await asset(s, i, previous.replay.ref.id, ctx) instanceof Denied ? hidden() : previous.replay;
      const a = await catalog.createAsset(s, i, { name: body.name, parent: ref(s, i, 'folder', body.parentId), kind: 'notebook', classification: 'internal' }, `nb-asset-${digest({ key }).slice(7)}`, ctx);
      if (a instanceof Denied) return a;
      await publishPolicy(s, { actor: i.principal, requestId: ctx.requestId }, { policyId: `owner-notebook-${a.ref.id}`, workspaceId: i.principal.workspaceId, subject: { kind: i.principal.subjectKind, id: i.principal.subjectId }, resource: { kind: 'notebook', id: a.ref.id }, operations: ['read', 'write', 'execute'] });
      await s.query('INSERT INTO transformacao.notebooks (tenant_id,workspace_id,notebook_id,current_version) VALUES ($1,$2,$3,$4)', [...args(s, i, a.ref.id), 'v1']);
      const doc = await putVersion(s, i, a, body.language, body.cells, null, `nb-version-${randomUUID()}`, ctx, outputs, body.runtime);
      await finishIdempotent(s, i.principal.subjectId, 'notebooks.create', key, hash, doc);
      return doc;
    },
    async clone(s: TenantSession, i: ResolvedIdentity, id: string, name: string, parentId: string, includeOutputs: boolean, key: string, ctx: Context): Promise<NotebookDocument | Denied> {
      const original = await get(s,i,id,null,ctx); if (original instanceof Denied) return original;
      if (!includeOutputs) return service.create(s,i,{name,parentId,language:original.language,cells:original.cells,...(original.runtime?{runtime:original.runtime}:{})},key,ctx);
      let visible = original.outputs ?? [];
      const execution = (await s.query<{execution_id:string}>("SELECT execution_id FROM transformacao.notebook_executions WHERE tenant_id=$1 AND workspace_id=$2 AND notebook_id=$3 AND subject_id=$4 AND document->>'version'=$5 ORDER BY document->>'createdAt' DESC,execution_id DESC LIMIT 1",[s.tenantId,i.principal.workspaceId,id,i.principal.subjectId,original.version.ref.version])).rows[0];
      if (execution) {
        try { const out=await service.outputs(s,i,id,execution.execution_id,{limit:100},ctx); if(!(out instanceof Denied))visible=out.items; }
        catch(e) { if(!(e instanceof Refusal && e.status===404))throw e; }
      }
      return service.create(s,i,{name,parentId,language:original.language,cells:original.cells,...(original.runtime?{runtime:original.runtime}:{})},key,ctx,visible);
    },
    async save(s: TenantSession, i: ResolvedIdentity, id: string, request: unknown, expected: number, key: string, ctx: Context): Promise<NotebookDocument | Denied> {
      const body = validated<NotebookSaveRequest>('NotebookSaveRequest', request); validateCells(body.cells); assertIdempotencyKey(key);
      await lockWorkspace(s, i.principal.workspaceId);
      const current = await get(s, i, id, null, ctx);
      if (current instanceof Denied) return current;
      const denied = await authorize(s, i, id, 'write', ctx); if (denied) return denied;
      const hash = digest({ workspace: i.principal.workspaceId, id, body, expected });
      const previous = await beginIdempotent<NotebookDocument>(s, i.principal.subjectId, 'notebooks.save', key, hash);
      if (previous.replay) return previous.replay;
      if (current.revision !== expected) throw new Refusal(409, 'revision_conflict');
      const doc = await putVersion(s, i, current.asset, body.language ?? current.language, body.cells, current.version.ref, `nb-version-${randomUUID()}`, ctx, undefined, body.runtime ?? current.runtime);
      await finishIdempotent(s, i.principal.subjectId, 'notebooks.save', key, hash, doc);
      return doc;
    },
    async versions(s: TenantSession, i: ResolvedIdentity, id: string, query: PageQuery, ctx: Context): Promise<NotebookVersionPage | Denied> {
      const a = await asset(s, i, id, ctx); if (a instanceof Denied) return a;
      const p = await pagination(s, i, `versions:${id}:${a.revision}`, query);
      const rows = (await s.query<{ version_no: number }>('SELECT version_no FROM transformacao.notebook_versions WHERE tenant_id=$1 AND workspace_id=$2 AND notebook_id=$3 ORDER BY version_no LIMIT $4 OFFSET $5', [...args(s, i, id), p.limit + 1, p.offset])).rows;
      const items: NotebookDocument[] = [];
      for (const row of rows.slice(0, p.limit)) items.push(unwrap(await get(s, i, id, `v${row.version_no}`, ctx)));
      return { items, nextCursor: rows.length > p.limit ? p.next(p.offset + p.limit) : null };
    },
    async execute(s: TenantSession, i: ResolvedIdentity, id: string, request: unknown, expected: number, key: string, ctx: Context): Promise<NotebookExecution | Denied> {
      const body = validated<NotebookExecuteRequest>('NotebookExecuteRequest', request); assertIdempotencyKey(key);
      await lockWorkspace(s, i.principal.workspaceId);
      const doc = await get(s, i, id, body.version, ctx); if (doc instanceof Denied) return doc;
      const denied = await authorize(s, i, id, 'execute', ctx); if (denied) return denied;
      const hash = digest({ workspace: i.principal.workspaceId, id, body, expected, ...(ctx.computePoolId?{computePoolId:ctx.computePoolId}:{}) });
      const previous = await beginIdempotent<NotebookExecution>(s, i.principal.subjectId, 'notebooks.execute', key, hash);
      if (previous.replay) {
        const existing = await loadExecution(s, i, id, previous.replay.ref.id, ctx);
        return existing instanceof Denied ? existing : previous.replay;
      }
      if (doc.revision !== expected) throw new Refusal(409, 'revision_conflict');
      const cells = doc.cells.filter(c => c.kind === 'code' && (!body.cellIds || body.cellIds.includes(c.id)));
      if (!cells.length || body.cellIds?.some(id => !cells.some(c => c.id === id))) throw invalid('cellIds');
      const declared = await sources(s, i, body.datasets ?? [], ctx); if (declared instanceof Denied) return declared;
      if (!ctx.computePoolId) await runs.requireServerless(s, i, ctx.serverless ?? 'interactive', ctx);
      const executionId = randomUUID();
      const autolog=!!ctx.interactive&&!i.delegate&&i.principal.subjectKind==='human'&&doc.runtime?.name==='python-3.12-ml'&&doc.runtime.version==='1'&&await workspaceOption(s,i.principal.workspaceId,'mlAutologging');
      const plan: PlanCell[] = [];
      for (const [index, c] of cells.entries()) {
        const language = c.language ?? doc.language;
        if(language!=='python' && language!=='sql')throw new Refusal(422,'capability_unsupported',[{field:'language',reason:'unsupported'}]);
        let definition = ref(s, i, 'notebook', id, artifactVersion(doc.version.ref.version, c.id));
        let inputs = declared;
        let parameters: ParameterValues = body.parameters ?? {};
        if (language==='python'&&(autolog||Object.keys(parameters).length)) {
          definition = { ...definition, version: definition.version + (autolog?'.autolog1':'.params2') };
          // already secure lockWorkspace: two admissions do not publish the same version.
          const expectedArtifact=pythonArtifact(definition,c.source,doc.runtime,autolog);
          const existingArtifact=await getArtifact(s,definition.workspaceId,definition.kind,definition.id,definition.version);
          if(existingArtifact){
            if(existingArtifact.kind!=='notebook'||existingArtifact.manifest.digest!==expectedArtifact.manifest.digest||existingArtifact.content!==expectedArtifact.content)throw new Refusal(409,'revision_conflict');
          }else await registerArtifact(s, { actor: i.principal, requestId: ctx.requestId }, expectedArtifact);
        }
        if (language === 'sql') {
          const names = parameterizeSql(c.source, Object.keys(parameters)).names;
          parameters = Object.fromEntries(names.map(name => [name, parameters[name]!]));
          const schema: LogicalSchema = { schemaVersion: 'v1', columns: names.map(name => ({ name, type: parameters[name]!.type === 'null' ? 'string' : parameters[name]!.type as LogicalSchema['columns'][number]['type'], nullable: parameters[name]!.value === null, ...(parameters[name]!.type === 'timestamp' ? { timezone: (parameters[name] as {timezone:string}).timezone } : {}) })) };
          const saved = unwrap(await queries.save(s, i, { queryId: `sample-notebook-${executionId}-${index}`, sql: c.source, dialect: 'duckdb', parameters: names.length ? { schema, schemaDigest: digest(schema) } : null, datasets: body.datasets ?? [] }, `nb-query-${executionId}-${index}`, { ...ctx, internal: true }));
          definition = saved.ref;
          inputs = unwrap(await sources(s, i, saved.datasets, ctx));
          await publishPolicy(s, { actor: i.principal, requestId: ctx.requestId }, { policyId: `nb-query-${executionId}-${index}`, workspaceId: i.principal.workspaceId, subject: { kind: i.principal.subjectKind, id: i.principal.subjectId }, resource: { kind: 'query', id: saved.ref.id }, operations: ['read', 'execute'] });
        }
        const artifact = await getArtifact(s, i.principal.workspaceId, definition.kind, definition.id, definition.version);
        if (!artifact) throw new Refusal(404, 'not_found');
        plan.push({ parameters, ...(language==='python'&&autolog?{autolog:true}:{}), ...(language === 'python' && doc.runtime ? { runtime: doc.runtime } : {}), ...(ctx.computePoolId ? { computePoolId: ctx.computePoolId } : {}), cellId: c.id, language, definition, definitionDigest: artifact.manifest.digest, principalContext: principalContext(i), sources: inputs, runId: null, specDigest: null });
      }
      const document: NotebookExecution = { ref: ref(s, i, 'notebook-execution', executionId), notebook: doc.ref, version: doc.version.ref.version, executionMode: 'stateless', revision: 1, state: 'running', cells: plan.map(p => ({ cellId: p.cellId, language: p.language, state: 'pending', run: null, failureCode: null })), createdAt: now().toISOString() };
      const row: ExecutionRow = { principal: i.principal, stop_requested: false, notebook_id: id, execution_id: executionId, subject_id: i.principal.subjectId, revision: 1, document, plan };
      await submit(s, i, row, 0, ctx);
      await record(s, { principal: i.principal, operation: 'notebooks.execute', resource: doc.ref, decision: 'allowed', policyVersion: await currentPolicyVersion(s, i.principal.workspaceId, policy.versionKey), requestId: ctx.requestId, payload: { executionId } });
      // Detailed Audit (Verbose Audit Logs): each cell executed with the code digest (never text).
      for (const step of plan) await recordVerbose(s, { principal: i.principal, operation: 'notebooks.command.run', resource: doc.ref, decision: 'allowed', policyVersion: 'none', requestId: ctx.requestId, payload: { executionId, cellId: step.cellId, language: step.language, commandDigest: step.definitionDigest } });
      await s.query('INSERT INTO transformacao.notebook_executions (tenant_id,workspace_id,notebook_id,execution_id,subject_id,revision,document,plan,principal) VALUES ($1,$2,$3,$4,$5,1,$6::jsonb,$7::jsonb,$8::jsonb)', [...args(s, i, id), executionId, i.principal.subjectId, JSON.stringify(document), JSON.stringify(plan), JSON.stringify(i.principal)]);
      await finishIdempotent(s, i.principal.subjectId, 'notebooks.execute', key, hash, document);
      return assertValid<NotebookExecution>('NotebookExecution', document);
    },
    async execution(s: TenantSession, i: ResolvedIdentity, id: string, executionId: string, ctx: Context): Promise<NotebookExecution | Denied> {
      const row = await loadExecution(s, i, id, executionId, ctx);
      return row instanceof Denied ? row : observe(s, i, row, ctx);
    },
    async advance(s: TenantSession, i: ResolvedIdentity, id: string, executionId: string, request: unknown, expected: number, key: string, ctx: Context): Promise<NotebookExecution | Denied> {
      validated('NotebookAdvanceRequest', request); assertIdempotencyKey(key);
      await lockWorkspace(s, i.principal.workspaceId);
      const row = await loadExecution(s, i, id, executionId, ctx, true); if (row instanceof Denied) return row;
      if (row.stop_requested) throw new Refusal(409, 'invalid_transition');
      const denied = await authorize(s, i, id, 'execute', ctx); if (denied) return denied;
      const hash = digest({ workspace: i.principal.workspaceId, id, executionId, expected });
      const previous = await beginIdempotent<NotebookExecution>(s, i.principal.subjectId, 'notebooks.advance', key, hash);
      if (previous.replay) return previous.replay;
      if (row.revision !== expected) throw new Refusal(409, 'revision_conflict');
      row.document = await observe(s, i, row, ctx);
      const pending = row.document.cells.findIndex(c => c.state === 'pending');
      if (row.document.state === 'running') {
        if (pending < 0 || row.document.cells.slice(0, pending).some(c => c.state !== 'succeeded')) throw new Refusal(409, 'revision_conflict');
        await submit(s, i, row, pending, ctx);
      }
      row.document.revision += 1;
      row.document.ref.version = String(row.document.revision);
      await saveExecution(s, i, row);
      await record(s, { principal: i.principal, operation: 'notebooks.advance', resource: row.document.ref, decision: 'allowed', policyVersion: await currentPolicyVersion(s, i.principal.workspaceId, policy.versionKey), requestId: ctx.requestId, payload: { state: row.document.state, revision: row.document.revision } });
      await finishIdempotent(s, i.principal.subjectId, 'notebooks.advance', key, hash, row.document);
      return row.document;
    },
    async outputs(s: TenantSession, i: ResolvedIdentity, id: string, executionId: string, query: PageQuery, ctx: Context): Promise<NotebookOutputPage | Denied> {
      const row = await loadExecution(s, i, id, executionId, ctx); if (row instanceof Denied) return row;
      const items: NotebookOutput[] = [];
      for (const p of row.plan) {
        if (!p.runId) break;
        const run = await runOf(s, i, p, ctx);
        if (run.state === 'succeeded' && run.receipt) {
          if (p.language === 'python') {
            const out = await storedOutput(s, i, row, p, run);
            if (!out) throw new Refusal(503, 'dependency_unavailable');
            for (const o of out.payload.outputs) items.push({ ...o, cellId: p.cellId, run: run.ref, attemptId: out.attempt_id });
          } else {
            const table = await catalog.readResult(s, i, run.ref.id, { limit: 100 }, ctx);
            if (table instanceof Denied) return hidden();
            const value: NotebookOutput = { cellId: p.cellId, run: run.ref, attemptId: run.receipt.attemptId, kind: 'table', columns: table.schema.columns.slice(0, 100).map(c => c.name), rows: table.rows.map(r => r.slice(0, 100).map(v => {if(v.value!==null&&typeof v.value!=='string'&&typeof v.value!=='boolean')throw new Refusal(422,'capability_unsupported');return typeof v.value === 'string' ? v.value.slice(0, 2048) : v.value;})), truncated: table.schema.columns.length > 100 || table.page.nextCursor !== null };
            if (Buffer.byteLength(JSON.stringify(value)) > 120000) value.rows = [], value.truncated = true;
            items.push(value);
          }
        } else if (['failed', 'canceled', 'expired'].includes(run.state)) {
          items.push({ cellId: p.cellId, run: run.ref, attemptId: run.attemptIds.at(-1) ?? 'not-started', kind: 'error', text: failureText(run, p.language, notebookBudget(p.language)), truncated: false });
          break;
        } else break;
      }
      const paginationState = digest(items.map(o => ({ cell: o.cellId, run: o.run.id, attempt: o.attemptId, kind: o.kind })));
      const p = await pagination(s, i, `outputs:${id}:${executionId}:${paginationState}`, query);
      return assertValid<NotebookOutputPage>('NotebookOutputPage', { items: items.slice(p.offset, p.offset + p.limit), nextCursor: items.length > p.offset + p.limit ? p.next(p.offset + p.limit) : null });
    },
  };
  return service;
}
export type NotebooksService = ReturnType<typeof createNotebooksService>;
