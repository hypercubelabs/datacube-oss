import {actionState,lockActionAdmissions,ownsAction,actionLifecycleView} from './action-lifecycle-state.ts';
// Action settings (ActionDefinition): Immutable per version. Register (service operation or `POST /v1/action-definitions`, DAT-50) requires `create`
// policy over `action/<id>`. The record checks against the current version of the type in ontology that the property exists, is OPERACIONAL and has the type
// the parameter: derivative and origin are rejected here (and again in writing). External effect, writeback and approval without person do not exist in F2.
import { mediaReadable } from './media-access.ts';
import { checkRulesDefinition, isRulesRequest } from './rules.ts';
import type { RulesSpec } from './rules-model.ts';
import type { PolicyDecision } from '@datacube/contracts-ts';
import { NO_POLICY } from '@datacube/audit';
import { Denied, beginIdempotent, finishIdempotent, hidden } from '@datacube/catalog';
import { Refusal, digest } from '@datacube/contracts-ts';
import { publishPolicy } from '@datacube/policy';
import { indexUpsert } from '@datacube/search';
import type { ActionDefinition } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { actionColumns, definitionView, parseVersionLabel, specDigestOf } from './model.ts';
import type { ActionRow, ActionSpec, Versioned } from './model.ts';
import { audit, authorize, isHumanSession } from './runtime.ts';
import { isFunctionRule } from './function-rules.ts';
import { isRulesSpec } from './rules-model.ts';
import type { ActionsContext, Runtime } from './runtime.ts';
import { checkSpecInput } from './spec.ts';

/** The current version of the action (largest number) or the requested one; null if it does not exist. */
export async function loadAction(session: TenantSession, workspaceId: string, actionId: string, versionNo?: number): Promise<ActionRow | null> {
  const { rows } = await session.query<ActionRow>(
    `SELECT ${actionColumns} FROM acoes.actions WHERE tenant_id = $1 AND workspace_id = $2 AND action_id = $3 ${versionNo === undefined ? '' : 'AND version_no = $4'} ORDER BY version_no DESC LIMIT 1`,
    versionNo === undefined ? [session.tenantId, workspaceId, actionId] : [session.tenantId, workspaceId, actionId, versionNo],
  );
  return rows[0] ?? null;
}

/**
 * * Registers the next version of the action, with the `create` policy on the action. `expected` (only the route passes): null = the action cannot exist yet (creates
 * v1); N = the current version needs to be N (creates N+1); absent = no conference (installation by operator and tests).
 */
export async function registerDefinition(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, request: unknown, context: ActionsContext, expected?: number | null): Promise<Versioned<ActionDefinition> | Denied> {
  const { principal } = identity;
  const workspaceId = principal.workspaceId;
  if (isRulesRequest(request)) {
    const checked = await checkRulesDefinition(rt,session,identity,request,context);
    if (checked instanceof Denied) return checked;
    const decision = await authorize(rt,session,identity,request.actionId,'create',context,()=>new Denied(403,'forbidden'));
    if (decision instanceof Denied) return decision;
    return saveDefinition(rt,session,identity,request.actionId,checked,decision,context,expected);
  }
  const { actionId, spec } = checkSpecInput(request);
  const decision = await authorize(rt, session, identity, actionId, 'create', context, () => new Denied(403, 'forbidden'));
  if (decision instanceof Denied) return decision;
  // The property must exist in the current version of the type (read with the registrer's own policy), be operational and have the parameter type.
  const type = await rt.ontology.getTypeVersion(session, identity, spec.step.target.typeId, 'current', trailOf(context));
  if (type instanceof Denied) return type;
  const property = type.properties.find(candidate => candidate.column.name === spec.step.property);
  const valueColumn = spec.input.columns.find(column => column.name === spec.step.value.parameter)!;
  if (!property || property.owner !== 'operational' || property.column.name === type.identifierProperty) throw new Refusal(400, 'invalid_schema', [{ field: 'step.property', reason: 'denied' }]);
  if (property.column.type !== valueColumn.type || (valueColumn.nullable && !property.column.nullable)) throw new Refusal(400, 'invalid_schema', [{ field: 'step.value', reason: 'invalid' }]);
  return saveDefinition(rt,session,identity,actionId,{...spec,typeVersion:type.ref.version},decision,context,expected);
}

async function saveDefinition(rt: Runtime,session:TenantSession,identity:ResolvedIdentity,actionId:string,full:ActionSpec | RulesSpec,decision:PolicyDecision,context:ActionsContext,expected?:number|null):Promise<Versioned<ActionDefinition>|Denied> {
  const {principal}=identity; const workspaceId=principal.workspaceId;
  if (!(await mediaReadable(rt, session, identity, full, context))) return hidden();
  // Serializes the records of the same action until the end of the transaction; the primary key is the compare-and-swap of the version number.
  await lockActionAdmissions(session,workspaceId,[actionId]);
  if((await actionState(session,workspaceId,actionId)).archived_at)return hidden();
  const head = await loadAction(session, workspaceId, actionId);
  if (expected !== undefined && (head?.version_no ?? null) !== expected) throw new Refusal(409, 'revision_conflict', [{ field: expected === null ? 'actionId' : 'if-match', reason: 'conflict' }]);
  const versionNo = head ? head.version_no + 1 : 1;
  const inserted = await session.query<ActionRow>(
    `INSERT INTO acoes.actions (tenant_id, workspace_id, action_id, version_no, spec, spec_digest, policy_version, created_by, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING ${actionColumns}`,
    [session.tenantId, workspaceId, actionId, versionNo, JSON.stringify(full), specDigestOf(full), decision.policyVersion, principal.subjectId, rt.now()],
  ).catch((error: unknown) => {
    if ((error as { code?: string }).code === '23505') throw new Refusal(409, 'revision_conflict', [{ field: 'actionId', reason: 'conflict' }]);
    throw error;
  });
  const row = inserted.rows[0]!;
  // Consumer registered in the same transaction as the definition (item "use in Actions" of the Functions): Function starts showing this Action and is protected from exclusion.
  if (rt.functions) {
    const used = (spec: ActionRow['spec'] | undefined) => new Map(spec && isRulesSpec(spec) ? spec.rules.flatMap(r => isFunctionRule(r) ? [[r.functionId, r.version] as const] : []) : []);
    const now = used(full), before = used(head?.spec);
    for (const [functionId, version] of now) await rt.functions.bind(session, workspaceId, functionId, { id: actionId, name: ('displayName' in full && full.displayName) || actionId, version });
    for (const functionId of before.keys()) if (!now.has(functionId)) await rt.functions.unbind(session, workspaceId, functionId, actionId);
  }
  await indexUpsert(session, {
    workspaceId, kind: 'action', id: actionId, version: `v${versionNo}`, title: ('displayName' in full && full.displayName) || actionId,
    snippet: 'action definition', ownerSubjectId: row.created_by, path: '/Actions', updatedAt: row.created_at,
    sourceRevision: versionNo, authorization: { revalidateCheck: 'action-definition' },
  });
  await audit(session, identity, context, { operation: 'actions.definition.register', resource: { kind: 'action', id: actionId, version: `v${versionNo}` }, decision: 'allowed', policyVersion: decision.policyVersion, payload: { spec: row.spec_digest, from: head?.version_no ?? 0, separationOfDuties: full.invariants.includes('separation-of-duties') } });
  return actionLifecycleView(session,identity,actionId,{ value: definitionView({ tenantId: session.tenantId, workspaceId }, row), revision: row.version_no });
}

/** The creator's canonical rule about action: read, propose, approve and invoke. `create`'s comes from the workspace policy, not from the creator. */
export const ownerActionPolicyId = (actionId: string): string => `owner-action-${actionId}`;
const ownerOperations = ['read', 'propose', 'approve', 'invoke'];

/**
 * * POST /v1/action-definitions. Only person in their own session (Tess and any delegation are refused, with the attempt on the trail). With `expected` null creates v1 (409
 * if already exists); with N creates N+1 (409 if the current is not N). In v1 the creator wins, in the same transaction, the `owner-action-<id>` rules; the following
 * versions and the replay do not republish, so as not to resurrect rule that someone has revoked. Impotent by key.
 */
export async function createDefinition(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, request: unknown, expected: number | null, idempotencyKey: string, context: ActionsContext): Promise<Versioned<ActionDefinition> | Denied> {
  const { principal } = identity;
  const { actionId } = isRulesRequest(request) ? request : checkSpecInput(request);
  if (!isHumanSession(identity)) {
    await audit(session, identity, context, { operation: 'actions.definition.register', resource: { kind: 'action', id: actionId }, decision: 'denied', policyVersion: NO_POLICY, payload: { reason: identity.delegate !== null ? 'delegated' : 'not_human' } });
    return new Denied(403, 'forbidden', [{ field: 'subject', reason: 'denied' }]);
  }
  const payloadDigest = digest({ workspaceId: principal.workspaceId, request, expected });
  await lockActionAdmissions(session,principal.workspaceId,[actionId]);
  if((await actionState(session,principal.workspaceId,actionId)).archived_at)return hidden();
  const started = await beginIdempotent<Versioned<ActionDefinition>>(session, principal.subjectId, 'action.definition.create', idempotencyKey, payloadDigest);
  if (started.replay) {
    const allowed = await authorize(rt, session, identity, actionId, 'read', context);
    if (allowed instanceof Denied) return allowed;
    return await mediaReadable(rt, session, identity, started.replay.value, context) ? getDefinition(rt,session,identity,actionId,started.replay.value.ref.version,context) : hidden();
  }
  const created = await registerDefinition(rt, session, identity, request, context, expected);
  if (created instanceof Denied) return created;
  if (created.revision === 1) {
    await publishPolicy(session, { actor: principal, requestId: context.requestId }, {
      policyId: ownerActionPolicyId(actionId), workspaceId: principal.workspaceId, subject: { kind: principal.subjectKind, id: principal.subjectId },
      resource: { kind: 'action', id: actionId }, operations: ownerOperations,
    });
  }
  await finishIdempotent(session, principal.subjectId, 'action.definition.create', idempotencyKey, payloadDigest, created);
  return created;
}

const trailOf = (context: ActionsContext) => (context.traceId ? { requestId: context.requestId, traceId: context.traceId } : { requestId: context.requestId });

/** GET /v1/action-definitions/{id}: the current version (or the requested one, in internal call). Those who cannot read and the nonexistent action respond equal (404). */
export async function getDefinition(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, actionId: string, version: string | undefined, context: ActionsContext,includeArchived=false): Promise<Versioned<ActionDefinition> | Denied> {
  const workspaceId = identity.principal.workspaceId;
  const versionNo = version === undefined || version === 'current' ? undefined : parseVersionLabel(version);
  if (versionNo === null) return hidden();
  const row = await loadAction(session, workspaceId, actionId, versionNo);
  if (!row) return hidden();
  const life=await actionState(session,workspaceId,actionId);if(life.archived_at&&(!includeArchived||!await ownsAction(session,identity,actionId)))return hidden();
  const decision = await authorize(rt, session, identity, actionId, 'read', context);
  if (decision instanceof Denied) return decision;
  if (!(await mediaReadable(rt, session, identity, row.spec, context))) return hidden();
  await audit(session, identity, context, { operation: 'actions.definition.read', resource: { kind: 'action', id: actionId, version: `v${row.version_no}` }, decision: 'allowed', policyVersion: decision.policyVersion, payload: { spec: row.spec_digest } });
  return actionLifecycleView(session,identity,actionId,{ value: definitionView({ tenantId: session.tenantId, workspaceId }, row), revision: row.version_no });
}
