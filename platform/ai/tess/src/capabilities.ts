// DAT-176 T4: catalogue of capacities linked to Tess (RC4). The published catalogue (platform/ai/capabilities) only describes; who decides what the person sees
// is this module, with each call to the model and again with each execution:
//   compatible catalog ? workspace activation (table, made by admin, merge in main not
//   active anything) ? installed handler and migration present person's right (rule `tool`/`invoke` per tool)
// Discovered in two stages: the model receives only the index; the complete schema is only the chosen ones (discover_capabilities).
// The version of each capacity is fixed at the point of resumption; the revocation (activation, right) is valid on time, even in the middle of the run.
// Reading handlers call the owner by the door (identity and ACL of the person); the proposed ones only record the proposal: they never apply.
import { record, NO_POLICY } from '@datacube/audit';
import { beginIdempotent, finishIdempotent } from '@datacube/catalog';
import { readCatalog } from '@datacube/ai-capabilities';
import { digest, isValid, isValidSchema, Refusal } from '@datacube/contracts-ts';
import type { ConnectorId } from './connectors.ts';
import type { Attempt, ContractName, PipelineVersion, ResourceRef, RunListingItem } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { decideAndAudit } from '@datacube/policy';
import type { DecideOptions } from '@datacube/policy';
import { safeText } from './protocol.ts';
import type { Context, Scope } from './store.ts';
import { refOf } from './store.ts';
import { capabilityNeeds, externalEvidenceNeed, proposalEvidenceNeed, tokenAllows } from './token-scope.ts';
import type { McpRuntime } from './mcp.ts';
import { loadMcpEntries } from './mcp-entries.ts';
import { mayUseServer, readMcpEvidence, runMcpTool } from './mcp.ts';
import type { ConnectorRuntime } from './work-connections.ts';
import { loadConnectorEntries, readConnectorEvidence, runConnectorRead } from './work-connections.ts';

export type CapabilityMode = 'read' | 'proposal-only';

/** A capacity like the catalog publishes it, already in the format that Tess uses. `id` is the name of the tool. */
export interface CapabilityEntry {
  id: string;
  apiId: string;
  title: string;
  mode: CapabilityMode;
  version: number;
  compatibleVersions: number[];
  risk: 'low' | 'medium' | 'high';
  approvalRequired: boolean;
  owner: string;
  maxCalls: number;
  description: string;
  parameters: Record<string, unknown>;
  contract?: string;
  contractOmit?: string[];
  secretRefOnly?: string;
  handler: { id: string; version: number };
  migration: string;
  /** DAT-206: MCP server tool (reviewed by admin). Absent in the capabilities of the published catalog. */
  mcp?: { serverId: string; serverName: string; toolName: string; digest: string; toolVersion: number; classification: 'public' | 'internal' | 'restricted'; /** Server with schema location: Tess also checks USE CATALOG, USE SCHEMA and EXECUTE. */ located?: boolean };
  /** DAT-207: direct connector reading (Google, GitHub). `digest` is the version of the adapter, fixed on run. Absent in the other capabilities. */
  connector?: { provider: ConnectorId; service: string; digest: string; classification: 'public' | 'internal' | 'restricted' };
}
export interface CapabilityCatalog { digest: string; sourceDigest: string; entries: CapabilityEntry[] }

/** Read the published catalog. `executionEnabled` remains false in the catalog: connecting is the activation table. */
export function loadCapabilityCatalog(raw: unknown = readCatalog()): CapabilityCatalog {
  const catalog = raw as { version: { digest: string; sourceDigest: string }; capabilities: Array<{ id: string; owner: string; policy: Record<string, any> }> };
  const entries = catalog.capabilities.map((item): CapabilityEntry => {
    const p = item.policy;
    return {
      id: p.tool.name, apiId: item.id, title: p.intent, mode: p.mode, version: p.version, compatibleVersions: [...p.compatibleVersions],
      risk: p.risk.level, approvalRequired: p.approval.required === true, owner: p.owner, maxCalls: p.tool.maxCalls, description: p.tool.description,
      parameters: p.tool.parameters, ...(p.tool.contract ? { contract: p.tool.contract } : {}), ...(p.tool.contractOmit ? { contractOmit: p.tool.contractOmit } : {}),
      ...(p.tool.secretRefOnly ? { secretRefOnly: p.tool.secretRefOnly } : {}), handler: p.handler, migration: p.requires.migration,
    };
  });
  return { digest: catalog.version.digest, sourceDigest: catalog.version.sourceDigest, entries };
}

/** Owner doors. Each returns the value or null when the person cannot read (never says which of the two). */
export interface CapabilityPorts {
  runs?: {
    resolve(s: Scope['session'], i: Scope['identity'], id: string, kind: string | undefined, ctx: Context): Promise<RunListingItem | null>;
    attempt(s: Scope['session'], i: Scope['identity'], runId: string, attemptId: string, ctx: Context): Promise<Attempt | null>;
  };
  pipelines?: { version(s: Scope['session'], i: Scope['identity'], id: string, version: string, ctx: Context): Promise<PipelineVersion | null> };
  /** DAT-206: Single MCP client + safe + exit policy. Without it, MCP tools do not run. */
  mcp?: McpRuntime;
  /** DAT-207: Single customer of the work connectors + safe + exit policy. Without it, the connectors do not perform. */
  connectors?: ConnectorRuntime;
}
export type PortName = keyof CapabilityPorts;

/** Legible error for the template: turns `failed` step, does not fail the invocation. */
export class CapabilityFailure extends Error {}

export interface HandlerInput {
  scope: Scope;
  ports: CapabilityPorts;
  ctx: Context;
  args: Record<string, unknown>;
  entry: CapabilityEntry;
  catalogDigest: string;
  key: string;
  invocationId: string;
  /** Abort when the person asks for Stop (or the lease gets lost). */
  signal?: AbortSignal;
}
/** `evidenceId`: identifies the result as citable source (kind `capability-result`); the font reader rereads it with the person's ACL. */
export interface HandlerResult { payload: unknown; output: string; proposalId?: string; evidenceId?: string }
export interface CapabilityHandler { id: string; version: number; needs: PortName[]; run(input: HandlerInput): Promise<HandlerResult> }

const clip = (value: unknown, max: number): string => safeText(String(value ?? '')).slice(0, max);
const idOf = (ref: ResourceRef): string => ref.id;

const foundationRead = { family: 'fundacao', access: 'read' } as const;
const transformationRead = { family: 'transformacao', access: 'read' } as const;

function mayReadRun(ctx: Context, kind: string | undefined): boolean {
  if (kind === 'run') return tokenAllows(ctx.tokenScopes, foundationRead);
  if (kind === 'job-run' || kind === 'pipeline-execution' || kind === 'declarative-update') {
    return tokenAllows(ctx.tokenScopes, transformationRead);
  }
  // Without type, the resolution searches both families. Unknown types are not consulted by token.
  return !ctx.tokenScopes || (kind === undefined && tokenAllows(ctx.tokenScopes, foundationRead) && tokenAllows(ctx.tokenScopes, transformationRead));
}

async function runPayload(ports: CapabilityPorts, s: Scope['session'], i: Scope['identity'], id: string, kind: string | undefined, ctx: Context): Promise<{ payload: Record<string, unknown>; output: string }> {
  if (!mayReadRun(ctx, kind)) throw new CapabilityFailure('Choose a run kind covered by this API token.');
  const item = await ports.runs!.resolve(s, i, id, kind, ctx);
  if (!item) throw new CapabilityFailure('No access to this run, or it does not exist.');
  // Structured failure: code/title/message of the Problem (physical run) or errorCode (run of job/pipeline). Error text is given without authority.
  const physical = item as { failure?: { code?: string; title?: string; message?: string; status?: number } };
  const workflow = item as { errorCode?: string | null; name?: string; type?: string; trigger?: string | null; startedAt?: string | null; finishedAt?: string | null };
  const failure = physical.failure ? { code: clip(physical.failure.code, 64), title: clip(physical.failure.title, 200), message: clip(physical.failure.message, 1000) } : workflow.errorCode ? { code: clip(workflow.errorCode, 64) } : null;
  const payload = {
    runId: idOf(item.ref), state: item.state, revision: item.revision, createdAt: (item as { createdAt?: string }).createdAt ?? null,
    ...(workflow.name ? { name: clip(workflow.name, 200), type: workflow.type } : {}), attempts: (item as { attemptIds?: string[] }).attemptIds?.length ?? 0, failure,
    logs: 'Não existe log de stdout/stderr acessível: só a falha estruturada acima. Não invente o texto do log.',
  };
  return { payload, output: `${item.state}${failure ? ` (${failure.code})` : ''}` };
}

async function attemptPayload(ports: CapabilityPorts, s: Scope['session'], i: Scope['identity'], runId: string, attemptId: string, ctx: Context): Promise<{ payload: Record<string, unknown>; output: string }> {
  if (!tokenAllows(ctx.tokenScopes, foundationRead)) throw new CapabilityFailure('This API token has no Foundation read access.');
  const attempt = await ports.runs!.attempt(s, i, runId, attemptId, ctx);
  if (!attempt) throw new CapabilityFailure('No access to this attempt, or it does not exist.');
  // Never lease it, credentials, or artifact content: just status and count.
  return { payload: { attemptId: attempt.id, runId: attempt.runId, number: attempt.number, state: attempt.state, startedAt: attempt.startedAt, partialArtifacts: attempt.partialArtifacts.length }, output: attempt.state };
}

async function pipelinePayload(ports: CapabilityPorts, s: Scope['session'], i: Scope['identity'], pipelineId: string, versionId: string, ctx: Context): Promise<{ payload: Record<string, unknown>; output: string }> {
  if (!tokenAllows(ctx.tokenScopes, transformationRead)) throw new CapabilityFailure('This API token has no Transformation read access.');
  const version = await ports.pipelines!.version(s, i, pipelineId, versionId, ctx);
  if (!version) throw new CapabilityFailure('No access to this pipeline version, or it does not exist.');
  const steps = version.steps.slice(0, 64).map(step => ({ id: clip(step.id, 128), kind: step.kind, definition: idOf(step.definition), dependsOn: step.dependsOn.slice(0, 32).map(d => clip(d, 128)), outputColumns: step.outputSchema?.columns?.length ?? null }));
  return { payload: { pipelineId: idOf(version.ref), version: version.ref.version, state: version.state, digest: version.digest, schedule: version.schedule ? idOf(version.schedule) : null, runtime: idOf(version.runtime), steps }, output: `${steps.length} step(s), ${version.state}` };
}

// Id of the citable font: `<ferramenta>:<partes>` (without ':' in the parts; if there is, the result simply does not become a source). References only, never content.
const evidencePart = (...parts: Array<string | undefined>): string | undefined => parts.every(part => part === undefined || /^[A-Za-z0-9_.-]{1,128}$/.test(part)) ? parts.map(part => part ?? '-').join(':') : undefined;
export const evidenceKind = 'capability-result';

function readRun(input: HandlerInput): Promise<HandlerResult> {
  const { session: s, identity: i } = input.scope, id = String(input.args.runId), kind = input.args.kind as string | undefined;
  return runPayload(input.ports, s, i, id, kind, input.ctx).then(result => ({ ...result, evidenceId: evidencePart('read_run', id, kind) }));
}

function readAttempt(input: HandlerInput): Promise<HandlerResult> {
  const { session: s, identity: i } = input.scope, runId = String(input.args.runId), attemptId = String(input.args.attemptId);
  return attemptPayload(input.ports, s, i, runId, attemptId, input.ctx).then(result => ({ ...result, evidenceId: evidencePart('read_run_attempt', runId, attemptId) }));
}

function explainPipeline(input: HandlerInput): Promise<HandlerResult> {
  const { session: s, identity: i } = input.scope, pipelineId = String(input.args.pipelineId), version = String(input.args.version);
  return pipelinePayload(input.ports, s, i, pipelineId, version, input.ctx).then(result => ({ ...result, evidenceId: evidencePart('explain_pipeline', pipelineId, version) }));
}

/**
 * * Rereads the result of a capacity to become a citable source (DAT-176 T4 part 2, c): the same read by the owner, with the identity and ACL
 * now. No access, or feature that disappeared = hidden (404), like any other source. `stable` fixes the source identity: run and try change
 * status later (read content is now), then valid for id; pipeline version is immutable and valid for content; the proposal is valid for immutable parts.
 */
export async function capabilityEvidence(ports: CapabilityPorts, scope: Scope, ctx: Context, id: string): Promise<{ payload: Record<string, unknown>; stable: unknown; classification?: 'public' | 'internal' | 'restricted' }> {
  const { session: s, identity: i } = scope, [tool, a, b] = id.split(':'), part = (value: string | undefined): string | undefined => (value === undefined || value === '-' ? undefined : value);
  try {
    if (tool === 'read_run' && a && ports.runs) return { payload: (await runPayload(ports, s, i, a, part(b), ctx)).payload, stable: { id } };
    if (tool === 'read_run_attempt' && a && b && ports.runs) return { payload: (await attemptPayload(ports, s, i, a, b, ctx)).payload, stable: { id } };
    if (tool === 'explain_pipeline' && a && b && ports.pipelines) { const { payload } = await pipelinePayload(ports, s, i, a, b, ctx); return { payload, stable: payload }; }
    // DAT-303: the externally given guard receipt or request made to another family; whoever rereads with token needs it now.
    if ((tool === 'mcp_call' || tool === 'connector_read') && !tokenAllows(ctx.tokenScopes, externalEvidenceNeed)) throw new Refusal(404, 'not_found');
    if (tool === 'mcp_call' && a) return await readMcpEvidence(scope.session, scope.identity, a);
    if (tool === 'connector_read' && a) return await readConnectorEvidence(scope.session, scope.identity, a);
    if (tool === 'propose' && a) { const row = await readCapabilityProposal(s, i, a, false); if (ctx.tokenScopes && !tokenAllows(ctx.tokenScopes, proposalEvidenceNeed(ownerOf(row.capabilityId)))) throw new Refusal(404, 'not_found'); const payload = proposalPayload(row.proposalId, row.capabilityId, row.previewDigest, row.summary); return { payload, stable: payload }; }
  } catch (error) {
    if (error instanceof CapabilityFailure || (error instanceof Refusal && [403, 404].includes(error.status))) throw new Refusal(404, 'not_found');
    throw error;
  }
  throw new Refusal(404, 'not_found');
}

/** Owner of the capacity in the published catalogue; ability that came out of it has no owner and is not reread by token. */
const ownerOf = (id: string): string => (published ??= loadCapabilityCatalog()).entries.find(entry => entry.id === id)?.owner ?? '';
let published: CapabilityCatalog | undefined;

const proposalPayload = (proposalId: string, capability: string, previewDigest: string, summary: string): Record<string, unknown> =>
  ({ proposalId, capability, state: 'proposed', previewDigest, summary, requiresHumanApproval: true, applied: false, note: 'Nada foi criado nem executado: a pessoa precisa aprovar a proposta.' });

/** Proposal: Validates the content by the owner contract, records the record and nothing else. The key is that of logical action (stable between attempts). */
async function propose(input: HandlerInput): Promise<HandlerResult> {
  const { scope: { session: s, identity: i }, entry, args } = input;
  const body = { ...args };
  for (const omit of entry.contractOmit ?? []) delete body[omit];
  if (entry.contract && !isValid(entry.contract as ContractName, body)) throw new CapabilityFailure('The proposal does not match the owner contract; nothing was recorded.');
  if (entry.secretRefOnly) {
    const secret = body[entry.secretRefOnly];
    if (typeof secret !== 'object' || secret === null || Array.isArray(secret)) throw new CapabilityFailure('Only a secret reference {provider,id,revision} is accepted; a plain secret is never accepted.');
  }
  const inputDigest = digest(args), previewDigest = digest({ capability: entry.id, version: entry.version, input: args });
  const summary = clip(String(args.title ?? args.name ?? args.sourceTable ?? entry.id), 120) || entry.id;
  const proposalId = `cprop-${digest({ key: input.key, subject: i.principal.subjectId }).slice(7, 39)}`;
  const inserted = await s.query(
    'INSERT INTO tess.capability_proposals (tenant_id,workspace_id,proposal_id,capability_id,capability_version,catalog_digest,subject_id,invocation_id,idempotency_key,input,input_digest,preview_digest,summary) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13) ON CONFLICT (tenant_id,workspace_id,subject_id,idempotency_key) DO NOTHING',
    [s.tenantId, i.principal.workspaceId, proposalId, entry.id, entry.version, input.catalogDigest, i.principal.subjectId, input.invocationId, input.key, JSON.stringify(args), inputDigest, previewDigest, summary]);
  // Repeat with the same key (retrace) returns the proposal that already exists, never a second.
  const row = (await s.query<{ proposal_id: string; preview_digest: string; summary: string }>('SELECT proposal_id, preview_digest, summary FROM tess.capability_proposals WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id=$3 AND idempotency_key=$4', [s.tenantId, i.principal.workspaceId, i.principal.subjectId, input.key])).rows[0]!;
  void inserted;
  return {
    proposalId: row.proposal_id, output: `Proposal ${row.proposal_id} recorded; waiting for human approval`, evidenceId: evidencePart('propose', row.proposal_id),
    payload: proposalPayload(row.proposal_id, entry.id, row.preview_digest, row.summary),
  };
}

const installed: CapabilityHandler[] = [
  { id: 'tess.read_run', version: 1, needs: ['runs'], run: readRun },
  { id: 'tess.read_run_attempt', version: 1, needs: ['runs'], run: readAttempt },
  { id: 'tess.explain_pipeline', version: 1, needs: ['pipelines'], run: explainPipeline },
  { id: 'tess.propose_dashboard', version: 1, needs: [], run: propose },
  { id: 'tess.propose_database_connection', version: 1, needs: [], run: propose },
  { id: 'tess.propose_ingestion', version: 1, needs: [], run: propose },
  // DAT-206: revised MCP server tools (read runs, write only becomes proposed).The body lives in mcp.ts.
  { id: 'tess.mcp_tool', version: 1, needs: ['mcp'], run: input => runMcpTool(input) },
  // DAT-207: Reading of the work connectors (Google, GitHub). The body lives in work-connections.ts.
  { id: 'tess.connector_read', version: 1, needs: ['connectors'], run: input => runConnectorRead(input) },
];
export const installedHandlers: ReadonlyMap<string, CapabilityHandler> = new Map(installed.map(handler => [`${handler.id}@${handler.version}`, handler]));

/** Migration → probe (table it creates). Migration that Tess does not know never counts as a present. */
const probes: Record<string, string> = { 'tess/0048_capability_activations.sql': 'tess.capability_activations', 'tess/0049_mcp_servers.sql': 'tess.mcp_servers', 'tess/0050_work_connections.sql': 'tess.work_connections' };
export async function migrationPresent(s: TenantSession, migration: string): Promise<boolean> {
  const probe = probes[migration];
  if (!probe) return false;
  return (await s.query<{ present: boolean }>('SELECT to_regclass($1) IS NOT NULL AS present', [probe])).rows[0]?.present === true;
}

export type Unavailable = 'handler_missing' | 'migration_missing' | 'port_missing';
/** Does the ability have handler installed (in the catalogue version), the owner port and migration? Merge no main is not enough. */
export async function availability(s: TenantSession, entry: CapabilityEntry, ports: CapabilityPorts, handlers: ReadonlyMap<string, CapabilityHandler> = installedHandlers, version = entry.handler.version): Promise<Unavailable | null> {
  const handler = handlers.get(`${entry.handler.id}@${version}`);
  if (!handler) return 'handler_missing';
  if (handler.needs.some(need => ports[need] === undefined)) return 'port_missing';
  if (!(await migrationPresent(s, entry.migration))) return 'migration_missing';
  return null;
}

// ---- Workspace activation (immutable version, If-Match, Idempotency-Key, antes/depois audit) ----
export interface ActiveCapability { id: string; version: number }
export interface Activation { version: number; catalogDigest: string; decider: boolean; active: ActiveCapability[]; updatedBy: string | null; updatedAt: string | null }
export const OPERATION = 'tess.capabilities.write';
const invalid = (field = 'body'): Refusal => new Refusal(400, 'invalid_schema', [{ field, reason: 'invalid' }]);

export async function readActivation(s: TenantSession, workspaceId: string, catalogDigest = ''): Promise<Activation> {
  const empty: Activation = { version: 0, catalogDigest, decider: false, active: [], updatedBy: null, updatedAt: null };
  if (!(await migrationPresent(s, 'tess/0048_capability_activations.sql'))) return empty;
  const { rows } = await s.query<{ version: number; active: ActiveCapability[]; decider: boolean; catalog_digest: string; created_by: string; created_at: Date }>('SELECT version, active, decider, catalog_digest, created_by, created_at FROM tess.capability_activations WHERE tenant_id=$1 AND workspace_id=$2 ORDER BY version DESC LIMIT 1', [s.tenantId, workspaceId]);
  const row = rows[0];
  return row ? { version: row.version, catalogDigest: row.catalog_digest, decider: row.decider, active: row.active, updatedBy: row.created_by, updatedAt: new Date(row.created_at).toISOString() } : empty;
}

/** admin view: each catalog capacity with availability and activation status. */
export async function listCapabilities(s: TenantSession, workspaceId: string, catalog: CapabilityCatalog, ports: CapabilityPorts, handlers?: ReadonlyMap<string, CapabilityHandler>) {
  const activation = await readActivation(s, workspaceId, catalog.digest);
  const capabilities = [];
  for (const entry of catalog.entries) {
    const unavailable = await availability(s, entry, ports, handlers);
    const on = activation.active.find(item => item.id === entry.id);
    capabilities.push({ id: entry.id, title: entry.title, mode: entry.mode, version: entry.version, compatibleVersions: entry.compatibleVersions, risk: entry.risk, approvalRequired: entry.approvalRequired, owner: entry.owner, available: unavailable === null, unavailableReason: unavailable, active: on !== undefined, activeVersion: on?.version ?? null });
  }
  return { version: activation.version, catalogDigest: catalog.digest, decider: activation.decider, active: activation.active, capabilities, updatedBy: activation.updatedBy, updatedAt: activation.updatedAt };
}

export async function writeActivation(s: TenantSession, i: ResolvedIdentity, body: unknown, expected: number, key: string, requestId: string, catalog: CapabilityCatalog, ports: CapabilityPorts, handlers?: ReadonlyMap<string, CapabilityHandler>) {
  if (!isValid('TessCapabilityActivationRequest', body)) throw invalid();
  const requested = (body as { active: ActiveCapability[] }).active, decider = (body as { decider?: boolean }).decider === true;
  if (new Set(requested.map(item => item.id)).size !== requested.length) throw invalid('body.active');
  for (const item of requested) {
    const entry = catalog.entries.find(candidate => candidate.id === item.id);
    // It only connects what the catalog knows, in the version it declares compatible, and that actually runs here (handler, door and migration).
    if (!entry || !entry.compatibleVersions.includes(item.version)) throw invalid('body.active');
    if (await availability(s, entry, ports, handlers)) throw new Refusal(422, 'capability_unsupported', [{ field: 'body.active', reason: 'unsupported' }]);
  }
  const { principal } = i, ws = principal.workspaceId;
  const payloadDigest = digest({ ws, expected, active: requested, decider });
  const started = await beginIdempotent<Activation>(s, principal.subjectId, OPERATION, key, payloadDigest);
  if (started.replay) return started.replay;
  await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`tess-capabilities\n${s.tenantId}\n${ws}`]);
  const before = await readActivation(s, ws, catalog.digest);
  if (before.version !== expected) throw new Refusal(409, 'revision_conflict');
  try { await s.query('INSERT INTO tess.capability_activations (tenant_id, workspace_id, version, active, catalog_digest, created_by, decider) VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7)', [s.tenantId, ws, before.version + 1, JSON.stringify(requested), catalog.digest, principal.subjectId, decider]); }
  catch (error) { if ((error as { code?: string }).code === '23505') throw new Refusal(409, 'revision_conflict'); throw error; }
  const after = await readActivation(s, ws, catalog.digest);
  await record(s, { principal, operation: OPERATION, resource: { kind: 'project', id: ws, version: `v${after.version}` }, decision: 'allowed', policyVersion: NO_POLICY, requestId, payload: { before: before.active, after: after.active, deciderBefore: before.decider, deciderAfter: after.decider, version: after.version, catalogDigest: catalog.digest } });
  await finishIdempotent(s, principal.subjectId, OPERATION, key, payloadDigest, after);
  return after;
}

// ---- Execution in invocation ----
/** Versions fixed on run: the catalog digest and the version of each active capacity when the run started. Go to the resume point. */
export interface CapabilityPin { digest: string; versions: Record<string, number>; /** DAT-206: revised schema digest of each MCP tool fixed on run. */ mcp?: Record<string, string>; selected: string[]; /** T4.4: the decision maker has already rotated (or was dismissed) on this run. */ decided?: boolean; /** T4.4: Decider preferred model (within authorised shortlist). */ preferred?: string | null }

export interface EligibleInput {
  scope: Scope;
  catalog: CapabilityCatalog;
  ports: CapabilityPorts;
  policy: DecideOptions;
  ctx: Context;
  pin: CapabilityPin;
  /** How many times has each tool been called on this run? */
  calls: ReadonlyMap<string, number>;
  /** Budget: calls to the model that still fit and steps that still fit. */
  budgetLeft: number;
  stepsLeft: number;
  /** False when it comes to running: the budget and the limit per tool have already been charged in planning. */
  enforceBudget: boolean;
  handlers?: ReadonlyMap<string, CapabilityHandler>;
}

/** Can the person use the tool? `tool`/`invoke` rule by id; refuse turns `false`, never exception (the decision is audited by policy). */
export async function mayInvoke(scope: Scope, name: string, policy: DecideOptions, ctx: Context): Promise<boolean> {
  const { session: s, identity: i } = scope;
  const { decision } = await decideAndAudit(s, i, { resource: refOf(s, i, 'tool', name), operation: 'invoke', purpose: i.principal.purpose }, ctx, policy);
  return decision.allow && decision.rowFilterDigest === null;
}

/** Capabilities available to this run at the pinned version. Recheck before each model request and execution. */
export async function eligible(input: EligibleInput): Promise<CapabilityEntry[]> {
  const { scope, catalog, pin } = input, { session: s, identity: i } = scope;
  if (input.enforceBudget && (input.budgetLeft < 2 || input.stepsLeft < 2)) return [];
  const activation = await readActivation(s, i.principal.workspaceId, catalog.digest);
  const result: CapabilityEntry[] = [], located = new Map<string, boolean>();
  const canReadFoundation = tokenAllows(input.ctx.tokenScopes, foundationRead);
  const canReadTransformation = tokenAllows(input.ctx.tokenScopes, transformationRead);
  for (const entry of catalog.entries) {
    if (entry.id === 'read_run' && !canReadFoundation && !canReadTransformation) continue;
    if (entry.id === 'read_run_attempt' && !canReadFoundation) continue;
    if (entry.id === 'explain_pipeline' && !canReadTransformation) continue;
    // DAT-303: proposal, MCP and connector only appear (and only run: execution passes through here again) to the token with the family of the destination.
    if (capabilityNeeds(entry).some(need => !tokenAllows(input.ctx.tokenScopes, need))) continue;
    const pinned = pin.versions[entry.id];
    if (entry.connector) {
      // Direct connector: worth the version of the adapter that the run fixed; connector off, disconnected or blocked disappears in the charging of the inputs.
      if (pinned === undefined || pin.mcp?.[entry.id] !== entry.connector.digest) continue;
      if (input.enforceBudget && (input.calls.get(entry.id) ?? 0) >= entry.maxCalls) continue;
      if (await availability(s, entry, input.ports, input.handlers, pinned)) continue;
      if (!(await mayInvoke(scope, entry.id, input.policy, input.ctx)) || !(await mayInvoke(scope, entry.connector.provider, input.policy, input.ctx))) continue;
      result.push(entry);
      continue;
    }
    if (entry.mcp) {
      // Tool MCP: worth the revised digest that the run fixed; schema changed after = invisible (activation is the revision itself, recharged with each call).
      if (pinned === undefined || pin.mcp?.[entry.id] !== entry.mcp.digest) continue;
      if (input.enforceBudget && (input.calls.get(entry.id) ?? 0) >= entry.maxCalls) continue;
      if (await availability(s, entry, input.ports, input.handlers, pinned)) continue;
      if (!(await mayInvoke(scope, entry.id, input.policy, input.ctx)) || !(await mayInvoke(scope, entry.mcp.serverId, input.policy, input.ctx))) continue;
      if (entry.mcp.located) {
        // Schema server: only enters the catalog of those who pass the same call decision (USE CATALOG + USE SCHEMA + EXECUTE).
        let allowed = located.get(entry.mcp.serverId);
        if (allowed === undefined) { allowed = !!input.ports.mcp && await mayUseServer(s, i, entry.mcp.serverId, input.ports.mcp, input.ctx); located.set(entry.mcp.serverId, allowed); }
        if (!allowed) continue;
      }
      result.push(entry);
      continue;
    }
    // Without fixing (run started without it) or fixed version that the catalogue now does not declare compatible: invisible.
    if (pinned === undefined || !entry.compatibleVersions.includes(pinned)) continue;
    // Repeal is valid on time: activation of AGORA must contain the capacity (any version compatible with the fixed).
    const on = activation.active.find(item => item.id === entry.id);
    if (!on || !entry.compatibleVersions.includes(on.version)) continue;
    if (input.enforceBudget && (input.calls.get(entry.id) ?? 0) >= entry.maxCalls) continue;
    if (await availability(s, entry, input.ports, input.handlers, pinned)) continue;
    if (!(await mayInvoke(scope, entry.id, input.policy, input.ctx))) continue;
    result.push(entry);
  }
  return result;
}

/** Reloads the MCP tools from workspace in the run catalog (statics stay). Call before each request to the model and each execution. */
export async function refreshMcpEntries(s: TenantSession, workspaceId: string, catalog: CapabilityCatalog, staticCount: number, subjectId?: string): Promise<void> {
  catalog.entries.splice(staticCount);
  catalog.entries.push(...(await loadMcpEntries(s, workspaceId)));
  // DAT-207: PESSOA read connectors (connected by the admin and connected by it).
  if (subjectId !== undefined) catalog.entries.push(...(await loadConnectorEntries(s, workspaceId, subjectId)));
}

/** Sets, at the beginning of the run, the version of each active capacity in workspace. */
export async function pinFor(s: TenantSession, workspaceId: string, catalog: CapabilityCatalog): Promise<CapabilityPin> {
  const activation = await readActivation(s, workspaceId, catalog.digest);
  const versions: Record<string, number> = {}, mcp: Record<string, string> = {};
  for (const item of activation.active) if (catalog.entries.some(entry => entry.id === item.id && !entry.mcp && !entry.connector && entry.compatibleVersions.includes(item.version))) versions[item.id] = item.version;
  for (const entry of catalog.entries) if (entry.mcp) { versions[entry.id] = entry.version; mcp[entry.id] = entry.mcp.digest; } else if (entry.connector) { versions[entry.id] = entry.version; mcp[entry.id] = entry.connector.digest; }
  return { digest: catalog.digest, versions, ...(Object.keys(mcp).length ? { mcp } : {}), selected: [] };
}

export const discoverName = 'discover_capabilities';
export const maxDiscover = 6;
export const discoverSchema: Record<string, unknown> = { type: 'object', additionalProperties: false, required: ['ids'], properties: { ids: { type: 'array', minItems: 1, maxItems: maxDiscover, uniqueItems: true, items: { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_-]{0,63}$' } } } };
export const discoverDescription = 'Etapa 1 da descoberta de capacidades: peça o schema completo das capacidades do índice que pretende usar (até 6 ids). Só depois dessa chamada elas podem ser usadas.';

/** Validation of the arguments of a capacity call (and discovery) by the tool's own schema, before any execution. */
export function validateCapabilityCall(call: { name: string; arguments: Record<string, unknown> }, catalog: CapabilityCatalog): boolean {
  if (call.name === discoverName) return isValidSchema(discoverSchema, call.arguments);
  const entry = catalog.entries.find(candidate => candidate.id === call.name);
  return entry !== undefined && isValidSchema(entry.parameters, call.arguments);
}

/** Step 2: complete schema only of the chosen and eligible capacities. */
export function schemasFor(entries: readonly CapabilityEntry[]) {
  return entries.map(entry => ({ id: entry.id, mode: entry.mode, description: entry.description, maxCalls: entry.maxCalls, arguments: entry.parameters }));
}

/** Read a capacity proposal: only those who asked for it (or admin). Any other case is 404. */
export async function readCapabilityProposal(s: TenantSession, i: ResolvedIdentity, id: string, admin: boolean) {
  const row = (await s.query<{ proposal_id: string; capability_id: string; capability_version: number; catalog_digest: string; input_digest: string; preview_digest: string; summary: string; state: string; created_at: Date; subject_id: string }>(
    'SELECT proposal_id, capability_id, capability_version, catalog_digest, input_digest, preview_digest, summary, state, created_at, subject_id FROM tess.capability_proposals WHERE tenant_id=$1 AND workspace_id=$2 AND proposal_id=$3', [s.tenantId, i.principal.workspaceId, id])).rows[0];
  if (!row || (row.subject_id !== i.principal.subjectId && !admin)) throw new Refusal(404, 'not_found');
  return { proposalId: row.proposal_id, capabilityId: row.capability_id, capabilityVersion: row.capability_version, catalogDigest: row.catalog_digest, inputDigest: row.input_digest, previewDigest: row.preview_digest, summary: row.summary, state: row.state, createdAt: new Date(row.created_at).toISOString() };
}
