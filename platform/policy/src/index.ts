// Policy (DAT-30, A04): Deny by default. The only answer is the PolicyDecision of the v1 contract.
// The rules live in fundacao.policies (immutable per version); "vigid" is the latest version of each policy_id
// (fundacao.effective_policies view). Nothing is cached between requests: revoking is publishing a new version of
// the rule (or repealing membership) and the next decision already reflects.
import { createHmac } from 'node:crypto';
import {denied,loadRules,verdictOf} from './rules.ts';
import type {PolicySubject,Verdict} from './rules.ts';
import {openSharingReadState,resourceUsesOpenSharing} from './open-sharing-access.ts';
export {subjectClause} from './rules.ts';
export {openSharingReadState,openSharingSourceAuthority} from './open-sharing-access.ts';
export type {OpenSharingSource} from './open-sharing-access.ts';
export {openSharingNotebookAuthority} from './open-sharing-notebooks.ts';
export type {OpenSharingNotebookSource} from './open-sharing-notebooks.ts';
export {openSharingResourceAuthority} from './open-sharing-resources.ts';
export type {OpenSharingResourceSource} from './open-sharing-resources.ts';
import { expandNestedGroups } from './nested-groups.ts';
import type { TenantSession } from '@datacube/db';
import { freshReads, idPattern, sessionScope } from '@datacube/db';
import { NO_POLICY, record } from '@datacube/audit';
import { assertValid } from '@datacube/contracts-ts';
import type { AuditEvent, PolicyCheck, PolicyDecision, Principal,ResourceRef } from '@datacube/contracts-ts';
import type { ResolvedIdentity } from '@datacube/identity';
import { catalogPolicyScope } from './catalog-scope.ts';
import { operationsFor as catalogAdminOperations } from './permission-levels.ts';
import { findMemberships } from '@datacube/identity';
import { abacGrantAllows } from './abac-access.ts';
import { markingsAllow } from './markings.ts';
import { checkpointActionOf, checkpointStatus } from './checkpoints.ts';
import type { CheckpointAction } from './checkpoints.ts';
export { heldMarkings, requiredMarkings, markingsAllow, hiddenByMarkings, markingKey, markedKinds, liveSourcesByType, liveSourcesSql } from './markings.ts';
export type { MarkingRole, MarkingSearchItem } from './markings.ts';
export { applicableCheckpoint, checkpointStatus, checkpointActionOf } from './checkpoints.ts';
export type { CheckpointAction, CheckpointPrompt, AppliedCheckpoint, CheckpointStatus } from './checkpoints.ts';
export { resolveCanonicalCatalog, catalogOfResource, catalogBindingAllows } from './catalog-scope.ts';
export type { CanonicalCatalog } from './catalog-scope.ts';
/** Required before shortcuts of dono/admin; does not grant grants. */
export async function catalogBindingAccess(session:TenantSession,identity:ResolvedIdentity,resource:PolicyCheck['resource'],operation:string):Promise<boolean>{
  return (await catalogPolicyScope(session,identity,{resource,operation,purpose:identity.principal.purpose},true)).allowed;
}
export { createPermissionsService, PermissionDenied, ownsPermissionTarget, ownsPermissionTargetAt,isItemAdmin, restrictedSharingGroups, privilegePolicyId, hostedAppResourcePolicyId, expireHostedAppResourceGrant,hostedAppCatalogResourcePolicyId,expireHostedAppCatalogResourceGrant,grantHostedAppSemanticIndex,grantHostedAppJob,grantHostedAppLakebase,grantHostedAppExperiment,hostedAppExperimentGrant } from './permissions.ts';
export type { PermissionPorts, PermissionTarget } from './permissions.ts';
export { operationsFor, levelFor } from './permission-levels.ts';
export { abacAncestors, abacDeniesAccessControl, abacGrantAllows, evalTagCondition, principalApplies, isInstallationAdmin } from './abac-access.ts';
export type { TagCondition } from './abac-access.ts';
export type { PermissionKind, PermissionLevel } from './permission-levels.ts';

export type Reason = PolicyDecision['reason'];

/** Subject whose rules are consulted: the own (human or service) and its groups. */
export interface DecideOptions {
  /** HMAC key of the policy version: installation secret, at least 32 bytes. */
  versionKey: Uint8Array;
  now?: () => Date;
  /** Validity of the decision in seconds (1 to 300). Standard 30. */
  ttlSeconds?: number;
  /** In replace_snapshot, you also accept writing directed to id. Each subject of the delegation needs to have one of the alternatives. */
  allowExplicitSnapshotWrite?: boolean;
  /** Checkpoints (DAT-124): action to check beyond the default (read = view); export passes export with operation 'read'. */
  checkpointAction?: CheckpointAction;
  /** Just to know if the access would be valid without justification (requirement screen and recording of justification). */
  ignoreCheckpoints?: boolean;
}

function assertVersionKey(key: Uint8Array): void {
  if (!(key instanceof Uint8Array) || key.length < 32) throw new RangeError('versionKey needs to have at least 32 bytes');
}

/**
 * * Workspace rule set version identifier: HMAC-SHA256 (with the secrecy of installation) of tenant, workspace and
 * number of policy lines. The lines are only-insertion (the application does not delete or change), so the quantity
 * identifies the current set and changes with each publication. Without the secret there is no way to recover the quantity
 * from the identifier (a simple hash of the same three values would be enumerable).
 */
export function policyVersionOf(versionKey: Uint8Array, tenantId: string, workspaceId: string, count: number): string {
  assertVersionKey(versionKey);
  return `pv${createHmac('sha256', versionKey).update(`${tenantId}\n${workspaceId}\n${count}`).digest('hex').slice(0, 16)}`;
}

export async function currentPolicyVersion(session: TenantSession, workspaceId: string, versionKey: Uint8Array): Promise<string> {
  assertVersionKey(versionKey);
  const { rows } = await session.query<{ n: number }>(`SELECT ((SELECT count(*) FROM fundacao.policies WHERE tenant_id=$1 AND workspace_id=ANY(ARRAY[$2,'metastore']))+coalesce((SELECT sum(revision) FROM fundacao.policy_epochs WHERE tenant_id=$1 AND workspace_id=ANY(ARRAY[$2,'metastore'])),0))::float8 AS n`, [session.tenantId, workspaceId]);
  return policyVersionOf(versionKey, session.tenantId, workspaceId, rows[0]!.n);
}

/** Execution version includes all shared origins without changing run workspace. */
export async function catalogExecutionPolicyVersion(s:TenantSession,i:ResolvedIdentity,resources:readonly ResourceRef[],key:Uint8Array):Promise<string>{
 const consumer=i.principal.workspaceId;
 const remote=[...new Set(resources.filter(r=>r.tenantId===s.tenantId&&r.workspaceId!==consumer).map(r=>r.workspaceId))].sort();
 const local=await currentPolicyVersion(s,consumer,key);
 // Delegation does not read open share and openSharingReadState returns a carimbo-sentinela: it does not enter the version, otherwise the internal submission
 // spec differs from the session version and the owner does not read the result of the delegated run (the intersection already limits the delegate).
 const delegated=!!i.delegate||!!i.principal.delegatedSubjectId;
 const sharingStampOf=async(ws:string)=>delegated?'':(await openSharingReadState(s,i,ws)).stamp;
 const localSharing={stamp:await sharingStampOf(consumer)};
 if(!remote.length&&!localSharing.stamp)return local;
 const member=(await findMemberships(s,i.principal.subjectId,consumer)).find(m=>m.state==='active'&&m.subjectKind===i.principal.subjectKind);
 const versions:unknown[]=[consumer,local,member?.revision??null];
 if(localSharing.stamp)versions.push(['open-sharing',consumer,localSharing.stamp]);
 for(const ws of remote){
  const member=(await findMemberships(s,i.principal.subjectId,ws)).find(m=>m.state==='active'&&m.subjectKind===i.principal.subjectKind);
  versions.push([ws,await currentPolicyVersion(s,ws,key),member?.revision??null]);
  const sharing=await sharingStampOf(ws);if(sharing)versions.push(['open-sharing',ws,sharing]);
 }
 return `pv${createHmac('sha256',key).update(JSON.stringify(versions)).digest('hex').slice(0,16)}`;
}

const severity: Reason[] = ['revoked', 'expired', 'scope_missing', 'default_deny'];

/** Intersection of two permissions (real subject and delegated service): only passes what both allow. */
function intersect(a: Verdict, b: Verdict): Verdict {
  if (!a.allow || !b.allow) {
    const reasons = [a, b].filter(verdict => !verdict.allow).map(verdict => verdict.reason);
    return denied(severity.find(reason => reasons.includes(reason)) ?? 'default_deny');
  }
  let rowFilterDigest: string | null;
  if (a.rowFilterDigest === b.rowFilterDigest) rowFilterDigest = a.rowFilterDigest;
  else if (a.rowFilterDigest === null) rowFilterDigest = b.rowFilterDigest;
  else if (b.rowFilterDigest === null) rowFilterDigest = a.rowFilterDigest;
  else return denied('default_deny'); // two different filters do not combine in one digest only
  const allowedColumns = a.allowedColumns.filter(column => b.allowedColumns.includes(column));
  const times = [a.ruleExpiresAt, b.ruleExpiresAt].filter((value): value is Date => value !== null).map(date => date.getTime());
  return { allow: true, reason: 'allowed', rowFilterDigest, allowedColumns, ruleExpiresAt: times.length ? new Date(Math.min(...times)) : null };
}

/**
 * * Decides PolicyCheck for the solved subject. Resource of another tenant/workspace is never decided here (who calls
 * refusal before). With delegation, it is worth the intersection between the real subject and the service.
 */
export async function decide(session: TenantSession, identity: ResolvedIdentity, check: PolicyCheck, options: DecideOptions): Promise<PolicyDecision> {
  return decideScoped(session,identity,check,options,false);
}

/**
 * * DAT-241: a composite reading (the lineage graph) asks for the same check dozens of times in the same transaction. After
 * shareDecisions(session), the decision of each check equal (even subject, appeal, operation, purpose and options) is calculated once
 * and reused until the end of the transaction, and audited once (the repeated line would be identical: same request, appeal,
 * operation, decision and version of the policy). Only for read requests: within them no rule changes, and the decision of each
 * request is already valid for seconds (ttlSeconds); the decision won in the watch of those who ask is calculated again.
 */
const sharedDecisions = new WeakMap<TenantSession, WeakMap<ResolvedIdentity, Map<string, Promise<PolicyDecision>>>>();
export function shareDecisions(session: TenantSession): void {
  const scope = sessionScope(session);
  if (!sharedDecisions.has(scope)) sharedDecisions.set(scope, new WeakMap());
}

async function decideScoped(session: TenantSession, identity: ResolvedIdentity, check: PolicyCheck, options: DecideOptions, resolvedCatalog:boolean,bindingAdministration=false): Promise<PolicyDecision> {
  // Share provenance is alive even within a composite reading; do not reuse decision prior to revocation.
  if(await resourceUsesOpenSharing(session,identity,check.resource))return evaluate(session,identity,check,options,resolvedCatalog,bindingAdministration);
  const shared = sharedDecisions.get(sessionScope(session));
  if (!shared) return evaluate(session, identity, check, options, resolvedCatalog, bindingAdministration);
  let byIdentity = shared.get(identity);
  if (!byIdentity) shared.set(identity, byIdentity = new Map());
  const { resource } = check;
  // The version of the feature does not enter the evaluation (rules, catalogs, markings and checkpoints look like id), and the resolved
  // catalog only changes something to another workspace resource: in these two cases the same decision is valid.
  const local = resource.tenantId === identity.principal.tenantId && resource.workspaceId === identity.principal.workspaceId;
  const key = JSON.stringify([local || resolvedCatalog, bindingAdministration, resource.tenantId, resource.workspaceId, resource.kind, resource.id, check.operation, check.purpose,
    options.ttlSeconds ?? 30, options.allowExplicitSnapshotWrite ?? false, options.checkpointAction ?? null, options.ignoreCheckpoints ?? false, Buffer.from(options.versionKey).toString('base64')]);
  const earlier = byIdentity.get(key);
  // Decision already won on the clock of those who ask is not reused: calculate again.
  if (earlier) {
    const decision = await earlier;
    if (Date.parse(decision.expiresAt) > (options.now ?? (() => new Date()))().getTime()) return decision;
  }
  const pending = evaluate(session, identity, check, options, resolvedCatalog, bindingAdministration);
  byIdentity.set(key, pending);
  pending.catch(() => { if (byIdentity!.get(key) === pending) byIdentity!.delete(key); });
  return pending;
}

async function evaluate(session: TenantSession, identity: ResolvedIdentity, check: PolicyCheck, options: DecideOptions, resolvedCatalog:boolean,bindingAdministration:boolean): Promise<PolicyDecision> {
  const { principal } = identity;
  // The Main comes from the transaction of the tenant itself; context exchanged is bug of who calls, not a decision.
  if (principal.tenantId !== session.tenantId) throw new RangeError('main of other tenant than the session');
  assertVersionKey(options.versionKey);
  const now = (options.now ?? (() => new Date()))();
  const ttl = options.ttlSeconds ?? 30;
  if (!Number.isInteger(ttl) || ttl < 1 || ttl > 300) throw new RangeError('ttlSeconds off 1.300');
  const scope=await catalogPolicyScope(session,identity,check,resolvedCatalog,bindingAdministration);
  const subjects: PolicySubject[] = [{ kind: principal.subjectKind, id: principal.subjectId, groups: scope.groups }];
  if (identity.delegate) subjects.push({ kind: 'service', id: identity.delegate.subjectId, groups: identity.delegate.groups });
  // Resource of another tenant/workspace never marries the Main rule: denies without looking for rules.
  const localScope = check.resource.tenantId === principal.tenantId && check.resource.workspaceId === principal.workspaceId;
  const inScope = scope.allowed && (localScope || resolvedCatalog);
  const loaded = await loadRules(session, scope.workspaceId, inScope ? subjects : [], check, options.allowExplicitSnapshotWrite);
  const count=loaded.count;let rules=loaded.rules,sharingStamp='';
  const shareIds=[...new Set(rules.filter(r=>r.share_derived).map(r=>r.policy_id))];
  if(shareIds.length){
    const sharing=await openSharingReadState(session,identity,scope.workspaceId,{policyIds:shareIds});
    const fresh=await openSharingReadState(freshReads(session),identity,scope.workspaceId,{policyIds:shareIds});
    const stable=sharing.stamp===fresh.stamp;
    rules=rules.filter(r=>!r.share_derived||stable&&sharing.policies.has(r.policy_id));
    sharingStamp=fresh.stamp;
  }
  // Without acquiring locks after the callers' asset locks: double collect detects revocation/reassignment
  // between binding reading and the unique rule snapshot+epoch. A change can only result in denial.
  const stable=!['catalog','schema','dataset','column','volume','function'].includes(check.resource.kind)||(await catalogPolicyScope(freshReads(session),identity,check,resolvedCatalog,bindingAdministration)).generation===scope.generation;
  let verdict = inScope&&stable ? verdictOf(rules.filter(rule => rule.who === 0)) : denied('default_deny');
  // With delegation, the intersection of permissions of the person and the service is worth.
  if (identity.delegate) verdict = intersect(verdict, inScope ? verdictOf(rules.filter(rule => rule.who === 1)) : denied('default_deny'));
  // GRANT ABAC per tag (models, services, agents): only grants where no direct rule has granted.
  if (!verdict.allow && inScope && stable && await abacGrantAllows(session, identity, scope.workspaceId, check.resource.kind, check.resource.id, check.operation)) verdict = { allow: true, reason: 'allowed', rowFilterDigest: null, allowedColumns: [], ruleExpiresAt: null };
  // Markings (DAT-117): Mandatory control, is valid over any concession (direct rule, ABAC) and is opaque denial.
  const controlsSession=shareIds.length?freshReads(session):session;
  if (verdict.allow && !(await markingsAllow(controlsSession, identity, scope.workspaceId, check.resource.kind, check.resource.id))) verdict = denied('default_deny');
  // Checkpoints (DAT-124): justification for ver/exportar; without it denial is opaque as marking, and the decision is not worth beyond justification.
  let justifiedUntil: Date | null = null;
  const checkpointAction = options.checkpointAction ?? checkpointActionOf(check.resource.kind, check.operation);
  if (verdict.allow && checkpointAction && !options.ignoreCheckpoints) {
    const status = await checkpointStatus(controlsSession, identity, scope.workspaceId, check.resource.kind, check.resource.id, checkpointAction, now);
    if (!status.satisfied) verdict = denied('default_deny');
    else justifiedUntil = status.validUntil;
  }
  if (options.allowExplicitSnapshotWrite && check.operation === 'replace_snapshot' && verdict.rowFilterDigest !== null) verdict = denied('default_deny');
  const limits = [now.getTime() + ttl * 1000, Date.parse(principal.sessionExpiresAt)];
  if (verdict.allow && verdict.ruleExpiresAt) limits.push(verdict.ruleExpiresAt.getTime());
  if (verdict.allow && justifiedUntil) limits.push(justifiedUntil.getTime());
  const expiresAt = new Date(Math.min(...limits));
  return assertValid<PolicyDecision>('PolicyDecision', {
    allow: verdict.allow,
    policyVersion: policyVersionOf(options.versionKey, session.tenantId, sharingStamp?`${scope.workspaceId}:${scope.stamp}:open-sharing:${sharingStamp}`:scope.stamp?`${scope.workspaceId}:${scope.stamp}`:principal.workspaceId, count),
    evaluatedAt: now.toISOString(),
    // The decision is never worth more than the sitting; it is never worth after the end of a rule that has granted it.
    expiresAt: (expiresAt.getTime() > now.getTime() ? expiresAt : now).toISOString(),
    rowFilterDigest: verdict.allow ? verdict.rowFilterDigest : null,
    // Empty with allow=true means NENHUMA column (closed failure): Those who read tabular data do not infer "all".
    allowedColumns: verdict.allow ? verdict.allowedColumns : [],
    purpose: check.purpose,
    obligations: ['audit'],
    reason: verdict.reason,
  });
}

export interface AuditContext {
  requestId: string;
  traceId?: string;
}

/**
 * * decide() + audit in the same transaction. If the audit fails, the exception goes up and the transaction (including the decision
 * already calculated) is undone: there is no decision delivered without trailing.
 */
export async function decideAndAudit(session: TenantSession, identity: ResolvedIdentity, check: PolicyCheck, context: AuditContext, options: DecideOptions): Promise<{ decision: PolicyDecision; audit: AuditEvent }> {
  const decision = await decide(session, identity, check, options);
  return auditDecision(session,identity,check,context,decision);
}

/** Indoor to canonical catalog: reconfirms object, binding and memberships, maintaining the original Main. */
export async function decideCatalogAndAudit(session:TenantSession,identity:ResolvedIdentity,check:PolicyCheck,context:AuditContext,options:DecideOptions):Promise<{decision:PolicyDecision;audit:AuditEvent}>{
  const decision=await decideScoped(session,identity,check,options,true);
  return auditDecision(session,identity,check,context,decision);
}

/** Exception limited to binding configuration; never delivers access to data. */
export async function decideCatalogBindingAdmin(session:TenantSession,identity:ResolvedIdentity,resource:PolicyCheck['resource'],context:AuditContext,options:DecideOptions,operation='grant',audit=true):Promise<PolicyDecision>{
  const check={resource,operation,purpose:identity.principal.purpose};
  if(resource.kind!=='catalog'||!catalogAdminOperations('catalog','manage').includes(operation))throw new RangeError('binding administration requires catalog management');
  const decision=await decideScoped(session,identity,check,options,true,true);
  // audit=false only for DIZER if the person could edit (field `editable` of Workspaces tab): nothing is granted or recorded by this reading.
  if(audit)await auditDecision(session,identity,check,context,decision);
  return decision;
}

/** Re-use decision (shareDecisions) already audited in this request: the repeated line would be identical, so it is worth the first. */
const auditedDecisions = new WeakMap<PolicyDecision, Map<string, Promise<AuditEvent>>>();

async function auditDecision(session:TenantSession,identity:ResolvedIdentity,check:PolicyCheck,context:AuditContext,decision:PolicyDecision):Promise<{decision:PolicyDecision;audit:AuditEvent}>{
  if (!sharedDecisions.has(sessionScope(session))) return { decision, audit: await recordDecision(session, identity, check, context, decision) };
  // The line is only the same with the same request and the same version of the feature (shared decision can serve different versions).
  const key = JSON.stringify([context.requestId, context.traceId ?? null, check.resource.version]);
  let byLine = auditedDecisions.get(decision);
  if (!byLine) auditedDecisions.set(decision, byLine = new Map());
  let pending = byLine.get(key);
  if (!pending) {
    pending = recordDecision(session, identity, check, context, decision);
    byLine.set(key, pending);
    const settled = pending;
    settled.catch(() => { if (byLine!.get(key) === settled) byLine!.delete(key); });
  }
  return { decision, audit: await pending };
}

async function recordDecision(session:TenantSession,identity:ResolvedIdentity,check:PolicyCheck,context:AuditContext,decision:PolicyDecision):Promise<AuditEvent>{
  return record(session, {
    principal: { ...identity.principal, purpose: check.purpose },
    operation: 'policy.check',
    resource: { kind: check.resource.kind, id: check.resource.id, version: check.resource.version },
    decision: decision.allow ? 'allowed' : 'denied',
    policyVersion: decision.policyVersion,
    requestId: context.requestId,
    ...(context.traceId ? { traceId: context.traceId } : {}),
    payload: { operation: check.operation, purpose: check.purpose, reason: decision.reason, rowFilterDigest: decision.rowFilterDigest, allowedColumns: decision.allowedColumns },
  });
}

/** Full replacement: own permission or explicit write in this dataset, including for the delegate. */
export async function decideSnapshotWrite(session: TenantSession, identity: ResolvedIdentity, resource: PolicyCheck['resource'], operation: 'append' | 'replace_snapshot', context: AuditContext, options: DecideOptions): Promise<PolicyDecision> {
  const purpose = identity.principal.purpose;
  if (operation === 'append') return (await decideAndAudit(session, identity, { resource, operation: 'write', purpose }, context, options)).decision;
  return (await decideAndAudit(session, identity, { resource, operation: 'replace_snapshot', purpose }, context, { ...options, allowExplicitSnapshotWrite: true })).decision;
}

// --- publication of rules (administrative use: installation and future console; no public route) ---

export interface PolicyRuleInput {
  policyId: string;
  workspaceId: string;
  subject: { kind: 'human' | 'service' | 'group'; id: string };
  resource: { kind: string; id?: string };
  operations: string[];
  allowedColumns?: string[];
  rowFilterDigest?: string | null;
  purpose?: string | null;
  /** End of validity; in the past, the version repeals the rule. */
  expiresAt?: Date | null;
}

/**
 * * Posts the next version of the rule (policy_id) and audits in the same transaction. Versions do not change:
 * to revoke, publish another with `expiresAt` in the past.
 */
export async function publishPolicy(session: TenantSession, context: { actor: Principal; requestId: string }, rule: PolicyRuleInput): Promise<{ policyId: string; policyVersion: number }> {
  if (!idPattern.test(rule.policyId) || rule.operations.length === 0) throw new RangeError('invalid rule');
  await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`policies\n${session.tenantId}\nmetastore`]);
  await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`policies\n${session.tenantId}\n${rule.workspaceId}`]);
  const { rows } = await session.query<{ policy_version: number }>(
    `INSERT INTO fundacao.policies (tenant_id, workspace_id, policy_id, policy_version, subject_kind, subject_id, resource_kind, resource_id, operations, allowed_columns, row_filter_digest, purpose, expires_at)
     SELECT $1::text, $2::text, $3::text, coalesce(max(policy_version), 0) + 1, $4::text, $5::text, $6::text, $7::text, $8::text[], $9::text[], $10::text, $11::text, $12::timestamptz
       FROM fundacao.policies WHERE tenant_id = $1 AND workspace_id = $2 AND policy_id = $3
     RETURNING policy_version`,
    [
      session.tenantId, rule.workspaceId, rule.policyId, rule.subject.kind, rule.subject.id, rule.resource.kind, rule.resource.id ?? null,
      [...new Set(rule.operations)].sort(), [...new Set(rule.allowedColumns ?? [])].sort(), rule.rowFilterDigest ?? null, rule.purpose ?? null, rule.expiresAt ?? null,
    ],
  );
  const version = rows[0]!.policy_version;
  await record(session, {
    principal: context.actor,
    operation: 'policy.publish',
    resource: { kind: 'policy', id: rule.policyId },
    decision: 'allowed',
    policyVersion: NO_POLICY,
    requestId: context.requestId,
    payload: { workspaceId: rule.workspaceId, subject: rule.subject, resource: rule.resource, operations: rule.operations, version, revoking: rule.expiresAt != null },
  });
  return { policyId: rule.policyId, policyVersion: version };
}

// --- dataset owner reading (real installation: who creates the table by real flow needs to be able to read it) ---

/** Owner read rule identifier; one per dataset, versioned (never changed) by publishPolicy. */
export const ownerReadPolicyId = (datasetId: string): string => `owner-read-${datasetId}`;

/**
 * * Ensures that the dataset owner reads the columns that are informed (and can replace its content, `replace_snapshot`), without wildcard: grant is explicit (column the column) and only applies to that dataset.
 * Only ACRESCENTA columns (union with what the current rule already gave) and publishes new version audited by the normal path. Repealed rule
 * (expires_at filled) is a deliberate decision of someone and is never reopened here. Impotent: without new column does not publish anything.
 */
export async function ensureOwnerRead(
  session: TenantSession,
  context: { actor: Principal; requestId: string },
  input: { workspaceId: string; datasetId: string; subject: { kind: 'human' | 'service' | 'group'; id: string }; columns: string[] },
): Promise<'granted' | 'extended' | 'unchanged' | 'revoked'> {
  await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`policies\n${session.tenantId}\nmetastore`]);
  await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`policies\n${session.tenantId}\n${input.workspaceId}`]);
  const actual=(await session.query<{owner_subject_id:string;owner_kind:string|null}>('SELECT owner_subject_id,owner_kind FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3',[session.tenantId,input.workspaceId,input.datasetId])).rows[0];
  if(actual&&(actual.owner_subject_id!==input.subject.id||actual.owner_kind!==null&&actual.owner_kind!==input.subject.kind))return 'revoked';
  const policyId = ownerReadPolicyId(input.datasetId);
  const { rows } = await session.query<{ allowed_columns: string[]; operations: string[]; expires_at: Date | null; subject_id: string;subject_kind:string }>(
    'SELECT allowed_columns, operations, expires_at, subject_id,subject_kind FROM fundacao.effective_policies WHERE tenant_id = $1 AND workspace_id = $2 AND policy_id = $3',
    [session.tenantId, input.workspaceId, policyId]);
  const current = rows[0];
  if (current?.expires_at || current && (current.subject_id!==input.subject.id||current.subject_kind!==input.subject.kind)) return 'revoked';
  const have = new Set(current?.allowed_columns ?? []);
  const missing = input.columns.filter(column => !have.has(column));
  // Owner can also replace the contents of the OWN table (`replace_snapshot`, ADR-26): old rule only with `read` wins the operation in this pass.
  const hasReplace = current?.operations.includes('replace_snapshot') ?? false;
  if (current && missing.length === 0 && hasReplace) return 'unchanged';
  if (!current && input.columns.length === 0) return 'unchanged';
  await publishPolicy(session, context, {
    policyId, workspaceId: input.workspaceId, subject: input.subject, resource: { kind: 'dataset', id: input.datasetId },
    operations: ['read', 'replace_snapshot'], allowedColumns: [...have, ...input.columns],
  });
  return current ? 'extended' : 'granted';
}

// --- reading of the object type creator (same semantics as the dataset owner; object-type administrative grant does not bring properties) ---

/** Type creator read rule identifier; one per type, versioned by publishPolicy. */
export const ownerTypeReadPolicyId = (typeId: string): string => `owner-read-type-${typeId}`;

/**
 * * Ensures that the creator of the type reads the informed properties (explicit grant, property ownership, only of that type). Only ACRESCENTA properties
 * (union with the current rule), publishes new version audited, is idempotent and never reopens repealed rule.
 */
export async function ensureOwnerTypeRead(
  session: TenantSession,
  context: { actor: Principal; requestId: string },
  input: { workspaceId: string; typeId: string; subject: { kind: 'human' | 'service'; id: string }; properties: string[] },
): Promise<'granted' | 'extended' | 'unchanged' | 'revoked'> {
  const policyId = ownerTypeReadPolicyId(input.typeId);
  const { rows } = await session.query<{ allowed_columns: string[]; expires_at: Date | null }>(
    'SELECT allowed_columns, expires_at FROM fundacao.effective_policies WHERE tenant_id = $1 AND workspace_id = $2 AND policy_id = $3',
    [session.tenantId, input.workspaceId, policyId]);
  const current = rows[0];
  if (current?.expires_at) return 'revoked';
  const have = new Set(current?.allowed_columns ?? []);
  if (input.properties.every(property => have.has(property)) && (current || input.properties.length === 0)) return 'unchanged';
  await publishPolicy(session, context, {
    policyId, workspaceId: input.workspaceId, subject: input.subject, resource: { kind: 'object-type', id: input.typeId },
    operations: ['read'], allowedColumns: [...have, ...input.properties],
  });
  return current ? 'extended' : 'granted';
}

/** Type creator's writing rule identifier; one by type. */
export const ownerTypeWritePolicyId = (typeId: string): string => `owner-write-type-${typeId}`;

/**
 * * Ensures that the creator of the type writes the informed properties, the same as the Editor role (this is what allows seeing, proposing, approving and invoking an
 * action on them without a workspace rule; ontology decides which action can even change). Same semantics as ensureOwnerTypeRead: only ACRESCENTA, is idempotent, audited and never reopens repealed rule.
 */
export async function ensureOwnerTypeWrite(
  session: TenantSession,
  context: { actor: Principal; requestId: string },
  input: { workspaceId: string; typeId: string; subject: { kind: 'human' | 'service'; id: string }; properties: string[] },
): Promise<'granted' | 'extended' | 'unchanged' | 'revoked'> {
  const policyId = ownerTypeWritePolicyId(input.typeId);
  const { rows } = await session.query<{ allowed_columns: string[]; expires_at: Date | null }>(
    'SELECT allowed_columns, expires_at FROM fundacao.effective_policies WHERE tenant_id = $1 AND workspace_id = $2 AND policy_id = $3',
    [session.tenantId, input.workspaceId, policyId]);
  const current = rows[0];
  if (current?.expires_at) return 'revoked';
  const have = new Set(current?.allowed_columns ?? []);
  if (input.properties.every(property => have.has(property))) return 'unchanged';
  await publishPolicy(session, context, {
    policyId, workspaceId: input.workspaceId, subject: input.subject, resource: { kind: 'object-type', id: input.typeId },
    operations: ['write'], allowedColumns: [...have, ...input.properties],
  });
  return current ? 'extended' : 'granted';
}

/**
 * * The roles of the Security tab (`share-*` rules over object-type/<id>, Viewer, Editor and Owner) are valid for the entire type. When a new version
 * adds properties, each role that already covered all properties of the previous version wins the new ones, in a new version of the rule (audited by
 * publishPolicy, for purpose, filter and validity of the rule). Rule restricted to some properties and rule expired stay as they are.
 */
export async function extendObjectTypeRoles(
  session: TenantSession,
  context: { actor: Principal; requestId: string },
  input: { workspaceId: string; typeId: string; previous: string[]; current: string[] },
): Promise<number> {
  const added = input.current.filter(column => !input.previous.includes(column));
  if (added.length === 0) return 0;
  const { rows } = await session.query<{ policy_id: string; subject_kind: 'human' | 'service' | 'group'; subject_id: string; operations: string[]; allowed_columns: string[]; row_filter_digest: string | null; purpose: string | null; expires_at: Date | null }>(
    `SELECT policy_id, subject_kind, subject_id, operations, allowed_columns, row_filter_digest, purpose, expires_at FROM fundacao.effective_policies
      WHERE tenant_id = $1 AND workspace_id = $2 AND resource_kind = 'object-type' AND resource_id = $3 AND policy_id LIKE 'share-%'
        AND (expires_at IS NULL OR expires_at > clock_timestamp()) ORDER BY policy_id`,
    [session.tenantId, input.workspaceId, input.typeId]);
  let extended = 0;
  for (const row of rows) {
    if (!input.previous.every(column => row.allowed_columns.includes(column)) || added.every(column => row.allowed_columns.includes(column))) continue;
    await publishPolicy(session, context, {
      policyId: row.policy_id, workspaceId: input.workspaceId, subject: { kind: row.subject_kind, id: row.subject_id }, resource: { kind: 'object-type', id: input.typeId },
      operations: row.operations, allowedColumns: [...row.allowed_columns, ...added], rowFilterDigest: row.row_filter_digest, purpose: row.purpose, expiresAt: row.expires_at,
    });
    extended += 1;
  }
  return extended;
}

export { createObjectMetadataService } from './object-metadata.ts';
export type { MetadataSection, MetadataTarget, MetadataTargetPort } from './object-metadata.ts';
export { createAccessRequestDestinationsService } from './access-request-destinations.ts';
export { expandNestedGroups } from './nested-groups.ts';
