// Durable record of the summons (tess.invocations). The line is born when the model is chosen and authorized (state `accepted`, no byte sent),
// turns `running` in the same transaction as the last conference, before the first byte, and closes with attempts, use and response.
// Prompt is never recorded (only digest). Tokens and cost are null with `not_measured` when the provider does not inform.
import { assertValid } from '@datacube/contracts-ts';
import type { Budget, Model, ModelInvocation, ParameterValues, Provider, ResourceRef, RoutingDecision, Source } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { AttemptRecord, FinishEntry, Usage } from './engine.ts';
import { notMeasured } from './engine.ts';
import type { Mode } from './rules.ts';

export interface InvocationMeta {
  mode: Mode;
  requesterId: string;
  requestId: string;
  agent: ResourceRef;
  conversation: ResourceRef;
  promptTemplate: ResourceRef;
  promptDigest: string;
  promptProvenance?: Array<{id:string;version:number;digest:string}>;
  parameters: ParameterValues;
  sources: Source[];
  memoryIds: string[];
  /** Version of the policy of ACESSO (the `fundacao.policies`) in which the invocation was authorized. */
  policyVersion: string;
  budget: Budget;
}

export interface InvocationRow {
  request_id: string;
  updated_at: Date;
  invocation_id: string;
  mode: Mode;
  requester_id: string;
  agent: ResourceRef;
  conversation: ResourceRef;
  prompt_template: ResourceRef;
  parameters: ParameterValues;
  sources: Source[];
  memory_ids: string[];
  policy_version: string;
  budget: Budget;
  steps_read: ResourceRef[];
  provider: ResourceRef;
  model: ResourceRef;
  model_revision: string | null;
  reproducibility: Model['reproducibility'];
  routing: RoutingDecision;
  attempts: ModelInvocation['attempts'];
  usage: ModelInvocation['usage'];
  state: ModelInvocation['state'];
  answer: string | null;
  proposal: ResourceRef | null;
}

const columns = `request_id,updated_at,invocation_id, mode, requester_id, agent, conversation, prompt_template, parameters, sources, memory_ids, policy_version, budget, steps_read,
  provider, model, model_revision, reproducibility, routing, attempts, usage, state, answer, proposal`;

const json = (value: unknown): string => JSON.stringify(value);

/** What the guard line of each attempt: only the contract fields (the failure class goes to the audit trail). */
export const attemptsForRow = (attempts: readonly AttemptRecord[]): ModelInvocation['attempts'] =>
  attempts.map(a => ({ model: a.model, provider: a.provider, state: a.state, latencyMillis: a.latencyMillis }));

export async function insertInvocation(session: TenantSession, workspaceId: string, invocationId: string, meta: InvocationMeta, entry: { decision: RoutingDecision; model: Model; provider: Provider }): Promise<void> {
  await session.query(
    `INSERT INTO tess.invocations (tenant_id, workspace_id, invocation_id, mode, requester_id, request_id, agent, conversation, prompt_template, prompt_digest, parameters, sources, memory_ids,
       policy_version, budget, provider, model, model_revision, reproducibility, routing, attempts, usage, state, prompt_provenance)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, '[]', $21, 'accepted', $22)`,
    [session.tenantId, workspaceId, invocationId, meta.mode, meta.requesterId, meta.requestId, json(meta.agent), json(meta.conversation), json(meta.promptTemplate), meta.promptDigest, json(meta.parameters),
      json(meta.sources), json(meta.memoryIds), meta.policyVersion, json(meta.budget), json(entry.provider.ref), json(entry.model.ref), entry.model.providerRevision, entry.model.reproducibility, json(entry.decision), json(notMeasured), json(meta.promptProvenance ?? [])]);
}

/** Another candidate after a failure: the line starts pointing to the model, provider and decision of the next attempt. */
export async function updateChoice(session: TenantSession, workspaceId: string, invocationId: string, entry: { decision: RoutingDecision; model: Model; provider: Provider }): Promise<void> {
  await session.query(
    `UPDATE tess.invocations SET provider = $4, model = $5, model_revision = $6, reproducibility = $7, routing = $8, updated_at = clock_timestamp()
      WHERE tenant_id = $1 AND workspace_id = $2 AND invocation_id = $3`,
    [session.tenantId, workspaceId, invocationId, json(entry.provider.ref), json(entry.model.ref), entry.model.providerRevision, entry.model.reproducibility, json(entry.decision)]);
}

/** Early registration: previous attempts have already resulted; this is `running`. Confirms along with the last conference. */
export async function markSending(session: TenantSession, workspaceId: string, invocationId: string, entry: { model: Model; provider: Provider; previous: readonly AttemptRecord[] }): Promise<void> {
  const attempts = [...attemptsForRow(entry.previous), { model: entry.model.ref, provider: entry.provider.ref, state: 'running' as const, latencyMillis: 0 }];
  await session.query(
    `UPDATE tess.invocations SET state = 'running', attempts = $4, updated_at = clock_timestamp() WHERE tenant_id = $1 AND workspace_id = $2 AND invocation_id = $3`,
    [session.tenantId, workspaceId, invocationId, json(attempts)]);
}

export async function finishInvocation(session: TenantSession, workspaceId: string, entry: FinishEntry): Promise<void> {
  await session.query(
    `UPDATE tess.invocations SET state = $4, attempts = $5, usage = $6, answer = $7, updated_at = clock_timestamp() WHERE tenant_id = $1 AND workspace_id = $2 AND invocation_id = $3`,
    [session.tenantId, workspaceId, entry.invocationId, entry.state, json(attemptsForRow(entry.attempts)), json(entry.usage satisfies Usage), entry.answer]);
}

export async function loadInvocation(session: TenantSession, workspaceId: string, invocationId: string): Promise<InvocationRow | null> {
  const { rows } = await session.query<InvocationRow>(`SELECT ${columns} FROM tess.invocations WHERE tenant_id = $1 AND workspace_id = $2 AND invocation_id = $3`, [session.tenantId, workspaceId, invocationId]);
  return rows[0] ?? null;
}

/** Act finished: the proposal (created by Tess/Ations) liga-se to the invocation, which passes `succeeded`. Only once, only in Act in progress. */
export async function attachProposal(session: TenantSession, workspaceId: string, invocationId: string, requesterId: string, proposal: ResourceRef): Promise<boolean> {
  const { rowCount } = await session.query(
    `UPDATE tess.invocations SET proposal = $5, state = 'succeeded', updated_at = clock_timestamp()
      WHERE tenant_id = $1 AND workspace_id = $2 AND invocation_id = $3 AND requester_id = $4 AND mode = 'act' AND state = 'running' AND proposal IS NULL AND answer IS NOT NULL`,
    [session.tenantId, workspaceId, invocationId, requesterId, json(proposal)]);
  return rowCount === 1;
}

export function toInvocation(tenantId: string, workspaceId: string, row: InvocationRow): ModelInvocation {
  return assertValid<ModelInvocation>('ModelInvocation', {
    ref: { tenantId, workspaceId, kind: 'model-invocation', id: row.invocation_id, version: 'v1' },
    agent: row.agent,
    conversation: row.conversation,
    mode: row.mode,
    provider: row.provider,
    model: row.model,
    modelRevision: row.model_revision,
    reproducibility: row.reproducibility,
    parameters: row.parameters,
    promptTemplate: row.prompt_template,
    sources: row.sources,
    memoryIds: row.memory_ids,
    policyVersion: row.policy_version,
    routing: row.routing,
    budget: row.budget,
    attempts: row.attempts,
    usage: row.usage,
    state: row.state,
    ...(row.answer === null ? {} : { answer: row.answer }),
    stepsRead: row.steps_read,
    ...(row.proposal === null ? {} : { proposal: row.proposal }),
  });
}
