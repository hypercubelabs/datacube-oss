// Pure oracle of compliance for fixtures. It does not authenticate or implement backend.
// Context here is reliable synthetic evidence; in production comes from session/DB/worker.
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const identity = r => [r?.tenantId,r?.workspaceId,r?.kind,r?.id,r?.version].join('/');
const failure = code => ({ accepted: false, code });
const ok = { accepted: true, code: 'accepted' };
export const runTransitions = {
  accepted: ['queued','cancel_requested','failed','expired'],
  queued: ['preparing','cancel_requested','failed','expired'],
  preparing: ['running','cancel_requested','failed','expired'],
  running: ['committing','cancel_requested','failed','expired'],
  committing: ['succeeded','failed'],
  cancel_requested: ['canceled','expired'],
  succeeded: [], failed: [], canceled: [], expired: [],
};
function checkScope(value, scope) {
  if (!value || typeof value !== 'object') return true;
  if ('tenantId' in value && value.tenantId !== scope.tenantId) return false;
  if ('workspaceId' in value && value.workspaceId !== scope.workspaceId) return false;
  return Object.values(value).every(v => checkScope(v, scope));
}
export function protocol(name, input) {
  switch (name) {
    case 'LogicalColumn': return input.type === 'decimal' && input.scale > input.precision ? failure('scale_exceeds_precision') : ok;
    case 'PolicyAccess':
      if (!checkScope(input.resource, input.principal)) return failure('forbidden');
      if (!input.decision.allow || input.decision.policyVersion !== input.currentPolicy || Date.parse(input.decision.expiresAt) <= Date.parse(input.now)) return failure('policy_revoked');
      return ok;
    case 'IdempotentMutation': {
      const { previous, incoming, now } = input;
      if (Date.parse(previous.expiresAt) <= Date.parse(now)) return failure('expired');
      if (!['tenantId','subjectId','operation','key'].every(k => previous[k] === incoming[k])) return failure('idempotency_scope_mismatch');
      return previous.payloadDigest === incoming.payloadDigest ? { accepted: true, code: 'replay_receipt' } : failure('idempotency_conflict');
    }
    case 'RevisionWrite': return input.ifMatch === input.currentRevision ? ok : failure('revision_conflict');
    case 'RunTransition': return runTransitions[input.from]?.includes(input.to) ? ok : failure('invalid_transition');
    case 'CommitAttempt': {
      const { lease, receipt, currentFencingToken, now } = input;
      if (Date.parse(lease.expiresAt) <= Date.parse(now)) return failure('lease_expired');
      if (receipt.fencingToken !== currentFencingToken || lease.fencingToken !== currentFencingToken) return failure('fence_stale');
      if (receipt.runId !== lease.runId || receipt.attemptId !== lease.attemptId) return failure('attempt_mismatch');
      if (input.runState !== 'committing') return failure('invalid_transition');
      return ok;
    }
    case 'SnapshotPublish': return input.expectedSnapshotId === input.currentSnapshotId ? ok : failure('snapshot_conflict');
    case 'ActionSubmission': {
      const { principal, proposal, approval, invocation, now, policyVersion, readSetDigest } = input;
      if (!checkScope([proposal, approval, invocation], principal)) return failure('forbidden');
      if (proposal.state !== 'approved') return failure('proposal_not_submittable');
      if (!approval || approval.subjectKind !== 'human' || approval.state !== 'approved') return failure('approval_required');
      if (approval.subjectId !== principal.subjectId || Date.parse(approval.expiresAt) <= Date.parse(now) || Date.parse(proposal.expiresAt) <= Date.parse(now)) return failure('approval_expired_or_subject');
      if ([approval,proposal,invocation].some(x => x.policyVersion !== policyVersion)) return failure('policy_revoked');
      if (identity(invocation.approval) !== identity(approval.ref) || identity(invocation.proposal) !== identity(proposal.ref) || identity(approval.proposal) !== identity(proposal.ref)) return failure('approval_binding');
      if (approval.previewDigest !== proposal.previewDigest || invocation.expectedPreviewDigest !== proposal.previewDigest || approval.inputDigest !== proposal.inputDigest || approval.definitionVersion !== proposal.definition.version || approval.readSetDigest !== readSetDigest) return failure('approval_binding');
      if (!same(proposal.readSet, input.currentReadSet)) return failure('revision_conflict');
      return ok;
    }
    case 'ObjectWrite':
      return input.owner === 'operational' && input.mode === 'local' || input.owner === 'source' && input.mode === 'writeback' ? ok : failure('field_ownership');
    case 'RoutingChoice': {
      const { decision, policy, model, provider } = input;
      if (!policy.allowedModels.some(r => identity(r) === identity(decision.selected)) || identity(model.ref) !== identity(decision.selected) || identity(model.provider) !== identity(provider.ref) || !model.allowed || !provider.allowed) return failure('model_not_allowed');
      if (!provider.regions.some(r => policy.regions.includes(r)) || policy.retention === 'none' && provider.retention !== 'none') return failure('provider_policy');
      if (decision.reason === 'automatic' && (!policy.automaticEnabled || !policy.allowedDeciders.some(r => identity(r) === identity(decision.decider)))) return failure('decider_not_allowed');
      return ok;
    }
    case 'ResultAccess':
      if (!checkScope(input.result, input.principal)) return failure('forbidden');
      if (input.result.policyVersion !== input.currentPolicy || Date.parse(input.result.expiresAt) <= Date.parse(input.now)) return failure('expired_or_revoked');
      if (input.filterDigest !== input.result.page.filterDigest || input.order !== input.result.page.order) return failure('cursor_binding');
      return ok;
    case 'RestoreTraffic': return input.plan.trafficAllowed && (!input.plan.reappliedDeletionLedger || !input.plan.reconciliationReport || input.plan.state !== 'verified') ? failure('restore_not_reconciled') : ok;
    case 'ImmutablePublication': return input.previous.state === 'published' && !same(input.previous, input.next) ? failure('immutable_version') : ok;
    case 'IndexActivation': return input.modelDigest === input.indexModelDigest && input.dimensions === input.indexDimensions && input.validationPassed ? ok : failure('index_incompatible');
    default: throw new Error(`Unknown protocol: ${name}`);
  }
}
