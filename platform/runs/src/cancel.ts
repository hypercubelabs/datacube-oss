// POST /v1/runs/{id}/cancel. Request for cancellation is a transition from the contract (`cancel_requested`); without
// worker holding the attempt it already ends in `canceled`, with worker the dispatcher confirms when the process
// stops (or the reconciler confirms if the worker is gone). Commit in progress and closed run do not cancel: 409.
import type { TenantSession } from '@datacube/db';
import { record } from '@datacube/audit';
import type { ResolvedIdentity } from '@datacube/identity';
import { currentPolicyVersion } from '@datacube/policy';
import { digest } from '@datacube/contracts-ts';
import type { CancelRequest, Run, Principal } from '@datacube/contracts-ts';
import { executionIdentity } from './identity.ts';
import { canAccessRun } from './access.ts';
import { accept, refuse, systemPrincipal } from './deps.ts';
import type { Deps, Outcome, RequestContext } from './deps.ts';
import { replayOrConflict, storeReceipt } from './idempotency.ts';
import { terminalRunStates } from './states.ts';
import { closeAttempt, liveAttempt, runRef, selectAttempts, selectRun, toRun, transitionRun } from './store.ts';

export interface CancelContext extends RequestContext {
  /** Idempotency-Key Header. */
  key: string;
  /** Revision of the If-Match header (run read EEP). */
  ifMatch: number;
}

/** Internal cleaning of work admitted by a coordinator. Just cancels the exact run captured;
 * does not renew identity, does not read data and does not grant execution. */
export async function cancelBoundRun(deps:Deps,s:TenantSession,ws:string,id:string,expected:{subjectId:string;specDigest:string;poolId:string},ctx:RequestContext):Promise<Run['state']|null>{
  const row=await selectRun(s,ws,id,true);
  if(!row||row.spec.principal.subjectKind!=='service'||row.spec.principal.delegatedSubjectId||row.spec.principal.subjectId!==expected.subjectId||row.spec_digest!==expected.specDigest||row.pool_id!==expected.poolId)return null;
  if(terminalRunStates.has(row.state)||row.state==='committing')return row.state;
  let current=row;
  if(row.state!=='cancel_requested')current=await transitionRun(s,deps.now(),row,'cancel_requested',ctx.requestId,{cancelReason:'policy_revoked'});
  const live=liveAttempt(await selectAttempts(s,ws,id));
  if(!live||live.worker_id===null){if(live)await closeAttempt(s,deps.now(),live,'canceled','canceled');current=await transitionRun(s,deps.now(),current,'canceled',ctx.requestId);}
  await record(s,{principal:systemPrincipal(s.tenantId,ws,'bound-run-cleanup',deps.now()),operation:'run.cancel.bound',resource:{kind:'run',id},decision:'allowed',policyVersion:await currentPolicyVersion(s,ws,deps.policy.versionKey),requestId:ctx.requestId,payload:{state:current.state}});
  return current.state;
}

/** Internal cleaning door: only ends run of already revoked executor, never admits work
 * or returns parameters, results or spec. The coordinator provides the captured link. */
export async function cancelRevokedRun(deps:Deps,s:TenantSession,workspace:string,id:string,expected:Pick<Principal,'subjectId'|'subjectKind'>,ctx:RequestContext):Promise<Run['state']|null>{
  const row=await selectRun(s,workspace,id,true);
  if(!row||row.spec.principal.subjectId!==expected.subjectId||row.spec.principal.subjectKind!==expected.subjectKind)return null;
  if(await executionIdentity(s,{...row.spec.principal,sessionExpiresAt:new Date(deps.now().getTime()+60000).toISOString()},{refreshPrincipal:true}))return null;
  if(terminalRunStates.has(row.state)||row.state==='committing')return row.state;
  let current=row;
  if(row.state!=='cancel_requested')current=await transitionRun(s,deps.now(),row,'cancel_requested',ctx.requestId,{cancelReason:'policy_revoked'});
  const live=liveAttempt(await selectAttempts(s,workspace,id));
  if(!live||live.worker_id===null){if(live)await closeAttempt(s,deps.now(),live,'canceled','canceled');current=await transitionRun(s,deps.now(),current,'canceled',ctx.requestId);}
  await record(s,{principal:systemPrincipal(s.tenantId,workspace,'revoked-run-cleanup',deps.now()),operation:'run.cancel.revoked',resource:{kind:'run',id},decision:'allowed',policyVersion:await currentPolicyVersion(s,workspace,deps.policy.versionKey),requestId:ctx.requestId,payload:{state:current.state}});
  return current.state;
}

export async function cancelRun(deps: Deps, session: TenantSession, identity: ResolvedIdentity, runId: string, body: CancelRequest, ctx: CancelContext): Promise<Outcome<{ run: Run; replay: boolean }>> {
  const { principal } = identity;
  const now = deps.now();
  const workspaceId = principal.workspaceId;
  // The run line serializes cancellations, heartbeats and commits of the same run.
  const row = await selectRun(session, workspaceId, runId, true);
  if (!row) return refuse(404, 'not_found');
  if (!(await canAccessRun(deps, session, identity, row, 'cancel', ctx))) return refuse(404, 'not_found');

  const payloadDigest = digest({ runId, body });
  const previous = await replayOrConflict(session, principal.subjectId, 'run.cancel', ctx.key, payloadDigest, now);
  if (previous) return accept({ run: toRun(session.tenantId, row, await selectAttempts(session, workspaceId, runId)), replay: true });

  if (ctx.ifMatch !== row.revision || body.expectedRevision !== row.revision) return refuse(409, 'revision_conflict');
  if (terminalRunStates.has(row.state) || row.state === 'committing') return refuse(409, 'invalid_transition');

  let current = row;
  if (row.state !== 'cancel_requested') {
    const live = liveAttempt(await selectAttempts(session, workspaceId, runId));
    current = await transitionRun(session, now, row, 'cancel_requested', ctx.requestId, { cancelReason: body.reason });
    // No one is running (row, or retry yet without worker): there is no process to confirm.
    if (!live || live.worker_id === null) {
      if (live) await closeAttempt(session, now, live, 'canceled', 'canceled');
      current = await transitionRun(session, now, current, 'canceled', ctx.requestId);
    }
  }
  await storeReceipt(session, principal.subjectId, 'run.cancel', ctx.key, payloadDigest, { runId, result: runRef(session.tenantId, current) }, now, deps.config.idempotencyHours);
  await record(session, {
    principal, operation: 'run.cancel', resource: { kind: 'run', id: runId }, decision: 'allowed', policyVersion: await currentPolicyVersion(session, workspaceId, deps.policy.versionKey),
    requestId: ctx.requestId, ...(ctx.traceId ? { traceId: ctx.traceId } : {}), payload: { runId, reason: body.reason, state: current.state },
  });
  return accept({ run: toRun(session.tenantId, current, await selectAttempts(session, workspaceId, runId)), replay: false });
}
