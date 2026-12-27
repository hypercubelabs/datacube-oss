// Dependencies shared by the operations of the actions, the policy decision that each guard and the audit trail. Each operation runs in the transaction
// of the tenant (withTenant) that the caller has already opened, with the Main resolved by identity.
import { record } from '@datacube/audit';
import { Denied, hidden } from '@datacube/catalog';
import type { TenantSession } from '@datacube/db';
import type { FunctionOutput, FunctionParameter, OntologyFunctionExecution, PolicyDecision, ResourceRef } from '@datacube/contracts-ts';
import type { ResolvedIdentity } from '@datacube/identity';
import type { OntologyService } from '@datacube/ontology';
import { decideAndAudit } from '@datacube/policy';
import type { DecideOptions } from '@datacube/policy';

export interface ActionsContext {
  requestId: string;
  traceId?: string;
}

/** Edit returned by a Function (Functions contract format). */
export interface FunctionEdit { op: 'createObject' | 'modifyObject' | 'deleteObject' | 'addLink' | 'removeLink'; typeId: string; objectId?: string; properties?: Record<string, import('@datacube/contracts-ts').TypedValue>; relation?: string; targetObjectId?: string }
export interface FunctionCallResult { execution: OntologyFunctionExecution; arguments: Record<string, unknown> }
/**
 * * Door to owner Functions (DAT-126). Actions never read Function tables nor run code: they ask for executions by the owner API and register the consumer in the
 * transaction of the definition itself.
 */
export interface ActionFunctionsPort {
  /** Published version fixed: signature and output. null when not existing, has been deleted or the person cannot execute it. */
  inspect(s: TenantSession, who: ResolvedIdentity, functionId: string, version: string, ctx: ActionsContext): Promise<{ parameters: FunctionParameter[]; output: FunctionOutput; deprecated: boolean } | null>;
  /** Ask for the call of the fixed version with these arguments; return the execution id (dempotent by key). */
  start(s: TenantSession, who: ResolvedIdentity, functionId: string, version: string, args: Record<string, unknown>, key: string, ctx: ActionsContext): Promise<string>;
  /** Execution and arguments of a call from the person himself; null if it is not of him or her. */
  result(s: TenantSession, who: ResolvedIdentity, executionId: string, ctx: ActionsContext): Promise<FunctionCallResult | null>;
  bind(s: TenantSession, workspaceId: string, functionId: string, binding: { id: string; name: string; version: string }): Promise<void>;
  unbind(s: TenantSession, workspaceId: string, functionId: string, consumerId: string): Promise<void>;
}
export interface DeliveryStatus { state: 'queued' | 'sending' | 'delivered' | 'failed'; attempts: number; lastError: string | null }
/** Port for the notification gateway (DAT-82): the only output of Actions out. */
export interface ActionNotificationsPort {
  /** Type of destination if the person can use it; null otherwise. */
  destinationType(s: TenantSession, who: ResolvedIdentity, destinationId: string, ctx: ActionsContext): Promise<'email' | 'slack' | 'webhook' | 'teams' | 'pagerduty' | null>;
  /** Line the warning of the invocation; cast Refusal when it cannot. */
  enqueue(s: TenantSession, who: ResolvedIdentity, destinationId: string, invocationId: string, key: string, ctx: ActionsContext): Promise<string>;
  status(s: TenantSession, workspaceId: string, deliveryIds: string[]): Promise<Map<string, DeliveryStatus>>;
}

export interface ActionLifecycleDependent {beforeArchive(s:TenantSession,workspaceId:string,id:string):Promise<void>}
export interface Runtime {
  actionLifecycleDependents?:Map<string,ActionLifecycleDependent>;
  ontology: OntologyService;
  policy: DecideOptions;
  now: () => Date;
  functions?: ActionFunctionsPort;
  notifications?: ActionNotificationsPort;
}

/** Policy operations on the `action/<id>` resource. */
export type ActionOperation = 'create' | 'read' | 'propose' | 'approve' | 'invoke';

export const trail = (context: ActionsContext): { requestId: string; traceId?: string } => (context.traceId ? { requestId: context.requestId, traceId: context.traceId } : { requestId: context.requestId });

export function actionResource(session: TenantSession, workspaceId: string, actionId: string): ResourceRef {
  return { tenantId: session.tenantId, workspaceId, kind: 'action', id: actionId, version: 'current' };
}

/**
 * * Audited policy decision (in the same transaction) on the action. Returns the decision when allowed; otherwise `Denied`, by default 404 of who cannot
 * even know that the action exists.
 */
export async function authorize(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, actionId: string, operation: ActionOperation, context: ActionsContext, onDeny: () => Denied = hidden): Promise<PolicyDecision | Denied> {
  const { decision } = await decideAndAudit(
    session,
    identity,
    { resource: actionResource(session, identity.principal.workspaceId, actionId), operation, purpose: identity.principal.purpose },
    trail(context),
    { ...rt.policy, now: rt.now },
  );
  if (decision.allow) return decision;
  // Role in object type (type Security tab, as in Palantir Foundry): Editor and Owner of a type that the action uses read the action and proposals,
  // propose, approve and apply. Only these roles give `propose` in object-type, so reading the type (Viewer or read rule) does not open the action.
  // Create the definition continues to require the rule of workspace. Each effect still passes by reading and writing properties in type
  // (proposals.ts, approvals.ts and ontology), and the four eyes continue to be valid.
  if (operation !== 'create') {
    for (const typeId of await actionTypeIds(session, identity.principal.workspaceId, actionId)) {
      const onType = async (op: string) => (await decideAndAudit(
        session,
        identity,
        { resource: { tenantId: session.tenantId, workspaceId: identity.principal.workspaceId, kind: 'object-type', id: typeId, version: 'current' }, operation: op, purpose: identity.principal.purpose },
        trail(context),
        { ...rt.policy, now: rt.now },
      )).decision;
      const editor = await onType('propose');
      if (!editor.allow) continue;
      const role = operation === 'propose' ? editor : await onType(operation);
      if (role.allow) return role;
    }
  }
  return onDeny();
}

/** Types of object that the current version of the action uses: all `typeId` of the specification (target, object parameters and rules) and those of `typeVersions`, in order. */
async function actionTypeIds(session: TenantSession, workspaceId: string, actionId: string): Promise<string[]> {
  const row = (await session.query<{ spec: unknown }>('SELECT spec FROM acoes.actions WHERE tenant_id = $1 AND workspace_id = $2 AND action_id = $3 ORDER BY version_no DESC LIMIT 1', [session.tenantId, workspaceId, actionId])).rows[0];
  const found = new Set<string>();
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) { value.forEach(walk); return; }
    if (typeof value !== 'object' || value === null) return;
    for (const [key, item] of Object.entries(value)) {
      if (key === 'typeId' && typeof item === 'string') found.add(item);
      else walk(item);
    }
  };
  walk(row?.spec);
  // Actions on interfaces: the types that implemented the interface when publishing (typeVersions) are also types of action.
  const versions = (row?.spec as { typeVersions?: Record<string, string> } | undefined)?.typeVersions;
  if (versions && typeof versions === 'object') for (const typeId of Object.keys(versions)) found.add(typeId);
  return [...found].sort();
}

/** Person session: human subject and unservice acting on his behalf (Tess always acts by delegation). */
export const isHumanSession = (identity: ResolvedIdentity): boolean => identity.principal.subjectKind === 'human' && identity.delegate === null;

export interface AuditInput {
  operation: string;
  resource: { kind: string; id: string; version?: string };
  decision: 'allowed' | 'denied';
  policyVersion: string;
  payload: unknown;
}

/** Saves the stock operation audit event (only digests and codes; never values). */
export async function audit(session: TenantSession, identity: ResolvedIdentity, context: ActionsContext, input: AuditInput) {
  return record(session, { principal: identity.principal, operation: input.operation, resource: input.resource, decision: input.decision, policyVersion: input.policyVersion, ...trail(context), payload: input.payload });
}

/**
 * * Weapon the maximum TRANSACTION time (`transaction_timeout`, PostgreSQL 17+) to `seconds` (1 to 30) counted since BEGIN, and not since this call: discount what the transaction
 * has already spent (identity is resolved before service). Calling a new timeout: PostgreSQL only sets the clock when there is no asset, so the previous one is unarmed before.
 * It burst, PostgreSQL closes the session, everything is broken and the connection is discarded by withTenant.
 */
export async function armTransactionTimeout(session: TenantSession, seconds: number): Promise<void> {
  const budgetMs = Math.min(Math.max(1, Math.trunc(seconds)), 30) * 1000;
  await session.query("SELECT set_config('transaction_timeout', '0', true)");
  await session.query(
    "SELECT set_config('transaction_timeout', greatest(1, $1::int - floor(extract(epoch FROM clock_timestamp() - transaction_timestamp()) * 1000)::int)::text, true)",
    [budgetMs],
  );
}
