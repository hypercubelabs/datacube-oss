import {lockActionAdmissions,actionState} from './action-lifecycle-state.ts';
import { actionLocationAccess } from './location.ts';
import {setActionArchived} from './action-lifecycle.ts';
import type {ActionLifecycleDependent} from './runtime.ts';
import {setProposalArchived} from './proposal-lifecycle.ts';
// Actions of the Actions group (DAT-42, A09): definition immutable by version, proposed with preview and readSet by review, approval only of person and invocation that re-authenticates,
// revalidates writing and reading policy, confers the reviews read and records change in the object, audit, outbox and receipt in a transaction, with idempotence by
// key and limited retry. External effect (writeback) and automation do not exist: they are closed in F2. Each operation runs in the transaction of the tenant
// (withTenant) already opened by caller, with Main solved by identity. See README.md and ADR-23.
import type { ActionDefinition, ActionDefinitionPage, ActionExecutionPage, ActionInvocation, ActionProcess, ActionProposal, ActionProposalPage, Approval, ApprovalPage } from '@datacube/contracts-ts';
import type { Denied } from '@datacube/catalog';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import type { OntologyService } from '@datacube/ontology';
import type { DecideOptions } from '@datacube/policy';
import { validateInterfaceAction,readableInterfaceAction,createInterfaceProposal } from './interface-actions.ts';
import { decideProposal, getApproval, revokeApproval } from './approvals.ts';
import { createDefinition, getDefinition, registerDefinition } from './definitions.ts';
import { applyApproval, getInvocation, invoke, recordApplyFailure } from './invocations.ts';
import { listApprovals, listDefinitions, listExecutions, listProposals } from './lists.ts';
import { actionProcess } from './process.ts';
import type { ProcessQuery } from './process.ts';
import type { ActionListQuery, ExecutionListQuery, ProposalListQuery } from './lists.ts';
import type { Versioned } from './model.ts';
import { createProposal, getProposal } from './proposals.ts';
import type { ActionFunctionsPort, ActionNotificationsPort, ActionsContext, Runtime } from './runtime.ts';
import { resendEffect, invocationEvent } from './effects.ts';
import { functionRunsState, startFunctionRuns } from './function-rules.ts';
import type { FunctionRunsState } from './function-rules.ts';
import { loadAction } from './definitions.ts';
import { isRulesSpec } from './rules-model.ts';
import { authorize } from './runtime.ts';
import { branchActionPort } from './branch-port.ts';
import { Denied as DeniedClass, hidden as hiddenResult } from '@datacube/catalog';
import { Refusal } from '@datacube/contracts-ts';
import type { ActionEffectReceipt, ActionProposalRequest } from '@datacube/contracts-ts';

export { Denied, hidden, unwrap } from '@datacube/catalog';
export type { ActionsContext, ActionFunctionsPort, ActionNotificationsPort, FunctionEdit, FunctionCallResult, DeliveryStatus } from './runtime.ts';
export type { FunctionRunsState } from './function-rules.ts';
export type { ActionListQuery, ExecutionListQuery, ProposalListQuery } from './lists.ts';
export type { ProcessQuery } from './process.ts';
export { processModel, PROCESS_EXECUTION_LIMIT } from './process.ts';
export { armTransactionTimeout } from './runtime.ts';
export type { Versioned } from './model.ts';
export { actionIdPattern, limits, previewDigestOf, inputDigestOf, readSetDigestOf } from './model.ts';
export type { ActionSpec, ReadEntry } from './model.ts';
export type { ActionSpecInput } from './spec.ts';
export { rebuildSearchIndex } from './search-rebuild.ts';
export { actionSubmission, approver } from './protocols.ts';
export type { ActionSubmissionCode, ActionSubmissionInput, ApproverCode, Verdict } from './protocols.ts';
export { isTransient, maxAttempts, retryTransient } from './retry.ts';
export type { RetryOptions } from './retry.ts';
export { effectiveApprovalState, effectiveProposalState } from './views.ts';

export interface ActionsServiceOptions {
  /** Service of ontology: reading objects, operational writing with If-Match and type version (actions never read or write the schema of ontology). */
  ontology: OntologyService;
  /** Policy decision options (the same version key as the session, search, catalog and ontology). */
  policy: DecideOptions;
  now?: () => Date;
  /** Owner Functions port (rules calculated by Function). Without it, these rules are refused. */
  functions?: ActionFunctionsPort;
  /** Gateway port of notifications (effects after Approv). Without it, effects are refused. */
  notifications?: ActionNotificationsPort;
}

export interface ActionsService {
  /** Before proposing: asks for the execution of the Functions of the rules (fixed version) and returns `entry:rule` -> execution. Empty when Action does not use Function. */
  startFunctionRuns(session: TenantSession, identity: ResolvedIdentity, request: unknown, idempotencyKey: string, context: ActionsContext): Promise<Record<string, string> | Denied>;
  functionRunsState(session: TenantSession, identity: ResolvedIdentity, runs: Record<string, string>, context: ActionsContext): Promise<FunctionRunsState>;
  /** DAT-132. Can the person propose this action (`propose` policy, audited)? It serves to validate automations; it does not reveal whether the action exists. */
  admitActions(s:TenantSession,workspaceId:string,ids:readonly string[]):Promise<void>;
  registerActionLifecycleDependent(name:string,port:ActionLifecycleDependent):void;
  setActionArchived(s:TenantSession,i:ResolvedIdentity,id:string,body:unknown,expected:number,key:string,c:ActionsContext):Promise<Versioned<ActionDefinition>|Denied>;
  getArchivedDefinition(s:TenantSession,i:ResolvedIdentity,id:string,c:ActionsContext):Promise<Versioned<ActionDefinition>|Denied>;
  canPropose(session: TenantSession, identity: ResolvedIdentity, actionId: string, context: ActionsContext): Promise<boolean>;
  /** DAT-248. Workspace Action Location: read requires reading Action; change (`change`) requires a person in own session and `create` to publish. Returns the item name. */
  locationAccess(session: TenantSession, identity: ResolvedIdentity, actionId: string, change: boolean, context: ActionsContext): Promise<{ name: string } | Denied>;
  /** POST /v1/action-effects/{id}/resend. */
  resendEffect(session: TenantSession, identity: ResolvedIdentity, effectId: string, context: ActionsContext): Promise<ActionEffectReceipt | Denied>;
  /** Name and status of the invocation for the notification gateway (`action` origin). null = no reading. */
  invocationEvent(session: TenantSession, identity: ResolvedIdentity, invocationId: string, context: ActionsContext): Promise<{ name: string; state: string; actionId: string } | null>;
  createInterfaceProposal(session:TenantSession,identity:ResolvedIdentity,request:unknown,key:string,context:ActionsContext):Promise<Versioned<ActionProposal>|Denied>;
  listDefinitions(session: TenantSession, identity: ResolvedIdentity, query: ActionListQuery&{archived?:boolean}, context: ActionsContext): Promise<ActionDefinitionPage>;
  listProposals(session: TenantSession, identity: ResolvedIdentity, query: ProposalListQuery, context: ActionsContext): Promise<ActionProposalPage>;
  listApprovals(session: TenantSession, identity: ResolvedIdentity, query: ActionListQuery, context: ActionsContext): Promise<ApprovalPage>;
  /** Registers the next version of an action (internal service: the v1 contract reads only the definition). Requires `create` policy over `action/<id>`. */
  registerDefinition(session: TenantSession, identity: ResolvedIdentity, request: unknown, context: ActionsContext): Promise<Versioned<ActionDefinition> | Denied>;
  /** POST /v1/action-definitions. Only person in own session. `ifMatch` null creates v1 (409 if already exists); N creates N+1 (409 if current is not N). V1 gives the creator the canonical rules of action. */
  createDefinition(session: TenantSession, identity: ResolvedIdentity, request: unknown, ifMatch: number | null, idempotencyKey: string, context: ActionsContext): Promise<Versioned<ActionDefinition> | Denied>;
  /** GET /v1/action-definitions/{id}: the current version. ETag is the version number. */
  getDefinitionVersion(session: TenantSession, identity: ResolvedIdentity, actionId: string, version: string, context: ActionsContext): Promise<Versioned<ActionDefinition> | Denied>;
  getDefinition(session: TenantSession, identity: ResolvedIdentity, actionId: string, context: ActionsContext): Promise<Versioned<ActionDefinition> | Denied>;
  /** POST /v1/action-proposals. Person, or service in person name (Tess). Never changes object. */
  createProposal(session: TenantSession, identity: ResolvedIdentity, request: unknown, idempotencyKey: string, context: ActionsContext): Promise<Versioned<ActionProposal> | Denied>;
  /** GET /v1/action-proposals/{id}: ETag is the revision of the proposal (If-Match of approval). */
  setProposalArchived(session:TenantSession,identity:ResolvedIdentity,id:string,body:unknown,expected:number,key:string,context:ActionsContext):Promise<Versioned<ActionProposal>|Denied>;
  getProposal(session: TenantSession, identity: ResolvedIdentity, proposalId: string, context: ActionsContext): Promise<Versioned<ActionProposal> | Denied>;
  /** POST /v1/action-proposals/{id}/applicable. Only person session. `ifMatch` is the revision of the proposal that the person saw. */
  decideProposal(session: TenantSession, identity: ResolvedIdentity, proposalId: string, request: unknown, ifMatch: number, idempotencyKey: string, context: ActionsContext): Promise<Versioned<Approval> | Denied>;
  /** Repeats approval before invocation (only the approveer).Internal service: contract v1 has no route. */
  revokeApproval(session: TenantSession, identity: ResolvedIdentity, approvalId: string, context: ActionsContext): Promise<Versioned<Approval> | Denied>;
  /** GET /v1/approvals/{id}. */
  getApproval(session: TenantSession, identity: ResolvedIdentity, approvalId: string, context: ActionsContext): Promise<Versioned<Approval> | Denied>;
  /** DAT-187. Apply Action immediately after approval (the same person, same invocation locks; idempotent by approval). */
  applyApproval(session: TenantSession, identity: ResolvedIdentity, approvalId: string, context: ActionsContext): Promise<Versioned<ActionInvocation> | Denied>;
  /** DAT-187. Saves the short reason for application refused in approval, for the approval box to show "failed". */
  recordApplyFailure(session: TenantSession, identity: ResolvedIdentity, approvalId: string, reason: string): Promise<void>;
  /** POST /v1/action-invocations. Only the person who approved, in his own session. */
  invoke(session: TenantSession, identity: ResolvedIdentity, request: unknown, idempotencyKey: string, context: ActionsContext): Promise<Versioned<ActionInvocation> | Denied>;
  /**
   * * Actions whose current version uses the object type (any `typeId` of the specification). Platform code, without policy: serves ontology to refuse to delete
   * a type in use (DAT-111) and returns only ids, which do not come out in the answer.
   */
  actionsUsingType(session: TenantSession, workspaceId: string, typeId: string): Promise<string[]>;
  /** DAT-248 (ONT-05): proposals (from any state) that read or change objects of the type. Platform code, without policy: only count leaves here. */
  proposalsOnType(session: TenantSession, workspaceId: string, typeId: string): Promise<number>;
  /** GET /v1/action-invocations/{id}. */
  getInvocation(session: TenantSession, identity: ResolvedIdentity, invocationId: string, context: ActionsContext): Promise<Versioned<ActionInvocation> | Denied>;
  /** GET /v1/action-invocations lists applied actions with actor, timestamp and before/after values for action logs, object history and type usage. */
  listExecutions(session: TenantSession, identity: ResolvedIdentity, query: ExecutionListQuery, context: ActionsContext): Promise<ActionExecutionPage | Denied>;
  /** GET /v1/action-process (DAT-270): steps, passages and variants of Actions applied to objects of a type, from the same reading of executions. */
  actionProcess(session: TenantSession, identity: ResolvedIdentity, query: ProcessQuery, context: ActionsContext): Promise<ActionProcess | Denied>;
}

/** Is any `typeId` of the specification (step, rules, parameters) the type? */
function usesType(value: unknown, typeId: string): boolean {
  if (Array.isArray(value)) return value.some(item => usesType(item, typeId));
  if (typeof value !== 'object' || value === null) return false;
  return Object.entries(value).some(([key, item]) => (key === 'typeId' && item === typeId) || usesType(item, typeId));
}

export function createActionsService(options: ActionsServiceOptions): ActionsService {
  const rt: Runtime = { ontology: options.ontology, policy: options.policy, now: options.now ?? (() => new Date()), ...(options.functions ? { functions: options.functions } : {}), ...(options.notifications ? { notifications: options.notifications } : {}) };
  rt.actionLifecycleDependents=new Map([['ontology',{beforeArchive:(s,ws,id)=>options.ontology.beforeArchiveActionDefinition(s,ws,id)}]]);
  options.ontology.setInterfaceActionPort({admit:lockActionAdmissions,validate:(s,i,t,c,b,ctx)=>validateInterfaceAction(rt,s,i,t,c,b,ctx),readable:(s,i,b,ctx)=>readableInterfaceAction(rt,s,i,b,ctx)});
  options.ontology.setBranchActionPort(branchActionPort(rt));
  return {
    admitActions:lockActionAdmissions,registerActionLifecycleDependent:(name,port)=>{rt.actionLifecycleDependents!.set(name,port);},
    setActionArchived:(s,i,id,b,e,k,c)=>setActionArchived(rt,s,i,id,b,e,k,c),
    getArchivedDefinition:(s,i,id,c)=>getDefinition(rt,s,i,id,undefined,c,true),
    async startFunctionRuns(session, identity, request, key, context) {
      const body = request as ActionProposalRequest;
      const id = body?.definition?.id;
      if (typeof id !== 'string' || !Array.isArray(body.inputs)) return {};
      await lockActionAdmissions(session,identity.principal.workspaceId,[id]);if((await actionState(session,identity.principal.workspaceId,id)).archived_at)return hiddenResult();
      const action = await loadAction(session, identity.principal.workspaceId, id);
      if (!action || !isRulesSpec(action.spec) || !action.spec.rules.some(rule => rule.kind === 'function')) return {};
      const decision = await authorize(rt, session, identity, id, 'propose', context);
      if (decision instanceof DeniedClass) return decision;
      return startFunctionRuns(rt, session, identity, action.spec, body.inputs, key, context);
    },
    async canPropose(session, identity, actionId, context) { if((await actionState(session,identity.principal.workspaceId,actionId)).archived_at)return false;return !((await authorize(rt, session, identity, actionId, 'propose', context)) instanceof DeniedClass); },
    locationAccess: (s, i, id, change, c) => actionLocationAccess(rt, s, i, id, change, c),
    functionRunsState: (session, identity, runs, context) => functionRunsState(rt, session, identity, runs, context),
    resendEffect: (session, identity, effectId, context) => resendEffect(rt, session, identity, effectId, context),
    invocationEvent: (session, identity, invocationId, context) => invocationEvent(rt, session, identity, invocationId, context),
    createInterfaceProposal:(s,i,b,k,c)=>createInterfaceProposal(rt,s,i,b,k,c),
    listDefinitions: (session, identity, query, context) => listDefinitions(rt, session, identity, query, context),
    async actionsUsingType(session, workspaceId, typeId) {
      const { rows } = await session.query<{ action_id: string }>(
        `SELECT action_id, spec FROM acoes.actions WHERE tenant_id = $1 AND workspace_id = $2 ORDER BY action_id, version_no DESC`, [session.tenantId, workspaceId]);
      // Archived versions remain restored and maintain their dependencies.
      return [...new Set(rows.filter(row => usesType((row as unknown as { spec: unknown }).spec, typeId)).map(row => row.action_id))];
    },
    async proposalsOnType(session, workspaceId, typeId) {
      const { rows } = await session.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM acoes.proposals p WHERE p.tenant_id = $1 AND p.workspace_id = $2
           AND (EXISTS (SELECT 1 FROM jsonb_array_elements(p.read_set) r WHERE left(r->>'objectId', length($3)) = $3)
             OR EXISTS (SELECT 1 FROM jsonb_array_elements(p.effects) e WHERE left(e->'target'->>'objectId', length($3)) = $3))`, [session.tenantId, workspaceId, `${typeId}:`]);
      return rows[0]!.n;
    },
    listProposals: (session, identity, query, context) => listProposals(rt, session, identity, query, context),
    listApprovals: (session, identity, query, context) => listApprovals(rt, session, identity, query, context),
    registerDefinition: (session, identity, request, context) => registerDefinition(rt, session, identity, request, context),
    createDefinition: (session, identity, request, ifMatch, key, context) => createDefinition(rt, session, identity, request, ifMatch, key, context),
    getDefinitionVersion:(s,i,id,version,c)=>getDefinition(rt,s,i,id,version,c),
    getDefinition: (session, identity, actionId, context) => getDefinition(rt, session, identity, actionId, undefined, context),
    createProposal: (session, identity, request, key, context) => createProposal(rt, session, identity, request, key, context),
    setProposalArchived:(s,i,id,b,e,k,c)=>setProposalArchived(rt,s,i,id,b,e,k,c),
    getProposal: (session, identity, proposalId, context) => getProposal(rt, session, identity, proposalId, context),
    decideProposal: (session, identity, proposalId, request, ifMatch, key, context) => decideProposal(rt, session, identity, proposalId, request, ifMatch, key, context),
    revokeApproval: (session, identity, approvalId, context) => revokeApproval(rt, session, identity, approvalId, context),
    getApproval: (session, identity, approvalId, context) => getApproval(rt, session, identity, approvalId, context),
    invoke: (session, identity, request, key, context) => invoke(rt, session, identity, request, key, context),
    applyApproval: (session, identity, approvalId, context) => applyApproval(rt, session, identity, approvalId, context),
    recordApplyFailure: (session, identity, approvalId, reason) => recordApplyFailure(session, identity, approvalId, reason),
    getInvocation: (session, identity, invocationId, context) => getInvocation(rt, session, identity, invocationId, context),
    listExecutions: (session, identity, query, context) => listExecutions(rt, session, identity, query, context),
    actionProcess: (session, identity, query, context) => actionProcess(rt, session, identity, query, context),
  };
}
