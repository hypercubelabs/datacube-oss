// F0 oracles about reliable SYNTHETIC evidence, never middleware production.
// The observation fields below are neither DTOs nor new sources of policy.
import { protocol } from '../../contracts/src/protocols.mjs';

const accepted = { accepted: true, code: 'accepted' };
const denied = code => ({ accepted: false, code });
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const resourceKey = r => JSON.stringify([r.tenantId, r.workspaceId, r.kind, r.id, r.version]);
const unexpired = (expiresAt, now) => Number.isFinite(Date.parse(now)) && Date.parse(expiresAt) > Date.parse(now);
const subset = (actual, permitted) => actual.every(value => permitted.includes(value));

// Uses PolicyAccess of the contract; does not create another tenant/policy rule.
export function access(evidence) {
  if (!evidence.authenticated || !unexpired(evidence.principal.sessionExpiresAt, evidence.now)) return denied('session_invalid');
  if (!unexpired(evidence.decision.expiresAt, evidence.now)) return denied('policy_invalid');
  if (evidence.decision.purpose !== evidence.principal.purpose) return denied('purpose_mismatch');
  return protocol('PolicyAccess', evidence);
}

export function disclosure(evidence) {
  const authorization = access(evidence.access);
  if (!authorization.accepted) return authorization;
  const { decision } = evidence.access;
  // Allowed line IDs represent the previous filter evaluation by the owner.
  // There is no SQL parser or execution of rowFilterDigest in this oracle.
  if (!subset(evidence.rowIds, evidence.authorizedRowIds) || !subset(evidence.columns, decision.allowedColumns)) return denied('data_scope');
  if (evidence.appliedRowFilterDigest !== decision.rowFilterDigest) return denied('row_filter_missing');
  if (evidence.exporting && decision.obligations.includes('no_export')) return denied('export_forbidden');
  if (evidence.count !== undefined && evidence.count !== evidence.authorizedRowIds.length) return denied('count_leak');
  return accepted;
}

export function cacheReuse(evidence) {
  const authorization = access(evidence.access);
  if (!authorization.accepted) return authorization;
  // Metadata from a synthetic cache; does not create cursor format or public cache.
  const dimensions = ['tenantId', 'workspaceId', 'subjectId', 'delegatedSubjectId', 'purpose', 'policyVersion', 'rowFilterDigest', 'allowedColumns', 'snapshotId', 'filterDigest', 'order'];
  const { principal, decision, currentPolicy } = evidence.access;
  const authority = { tenantId: principal.tenantId, workspaceId: principal.workspaceId, subjectId: principal.subjectId, delegatedSubjectId: principal.delegatedSubjectId ?? null, purpose: principal.purpose, policyVersion: currentPolicy, rowFilterDigest: decision.rowFilterDigest, allowedColumns: decision.allowedColumns };
  if (!Object.entries(authority).every(([key, value]) => equal(evidence.requested[key], value))) return denied('cache_authority');
  if (!dimensions.every(key => Object.hasOwn(evidence.stored, key) && Object.hasOwn(evidence.requested, key) && equal(evidence.stored[key], evidence.requested[key]))) return denied('cache_binding');
  if (!unexpired(evidence.expiresAt, evidence.access.now)) return denied('cache_expired');
  return accepted;
}

export function egress(evidence) {
  const authorization = access(evidence.access);
  if (!authorization.accepted) return authorization;
  const { decision } = evidence.access;
  if (decision.obligations.includes('no_external_egress') && evidence.external) return denied('egress_forbidden');
  if (evidence.context && !evidence.externalContextAllowed && evidence.external) return denied('context_forbidden');
  if (evidence.region !== evidence.approvedRegion || evidence.retention !== evidence.approvedRetention) return denied('provider_boundary');
  // Chain includes initial destination and all redirects. Addresses already resolved
  // are test observations; this does not solve DNS or detect networked SSRF.
  if (!evidence.hops.length || evidence.hops.some(hop => !evidence.allowedOrigins.includes(hop.origin) || hop.addressClass !== 'public')) return denied('destination_forbidden');
  return accepted;
}

export function secretResolution(evidence) {
  const authorization = access(evidence.access);
  if (!authorization.accepted) return authorization;
  if (!evidence.brokerAuthenticated || evidence.callerRunId !== evidence.access.runId || evidence.boundRunId !== evidence.access.runId || !equal(evidence.capabilityPrincipal, evidence.access.principal) || evidence.capabilityPolicy !== evidence.access.currentPolicy || !unexpired(evidence.expiresAt, evidence.access.now)) return denied('secret_capability');
  if (resourceKey(evidence.resource) !== resourceKey(evidence.access.resource)) return denied('secret_resource');
  if (!evidence.permittedSecrets.some(ref => equal(ref, evidence.secret))) return denied('secret_scope');
  if (!evidence.permittedResources.some(ref => resourceKey(ref) === resourceKey(evidence.resource))) return denied('secret_resource');
  return accepted;
}

export function workerBoundary(evidence) {
  const authorization = access(evidence.access);
  if (!authorization.accepted) return authorization;
  // execution is reliable evidence of ExecutionSpec and current Attempt on
  // the server. granted/approved/receipt are observed worker statements;
  // agreement between them does not create authority. It is not a new public DTO.
  const execution = evidence.access.execution;
  if (!execution || !Array.isArray(execution.inputs) || !Array.isArray(execution.outputs) || !execution.attemptId) return denied('execution_authority');
  if (!evidence.separateProcess || evidence.hostAdminMount || evidence.hostSocket || !evidence.filesystemRestricted || !evidence.networkRestricted || !evidence.resourceLimits) return denied('sandbox_boundary');
  if (evidence.tokenRunId !== evidence.access.runId || evidence.runId !== evidence.access.runId || evidence.commit.lease.runId !== evidence.access.runId || !equal(evidence.capabilityPrincipal, evidence.access.principal) || evidence.capabilityPolicy !== evidence.access.currentPolicy || !unexpired(evidence.tokenExpiresAt, evidence.access.now)) return denied('worker_capability');
  if ([evidence.capabilityAttemptId, evidence.commit.lease.attemptId, evidence.commit.receipt.attemptId].some(id => id !== execution.attemptId) || evidence.commit.currentFencingToken !== execution.fencingToken) return denied('worker_attempt');
  const contains = (refs, candidate) => refs.some(ref => resourceKey(ref) === resourceKey(candidate));
  const authorizedResources = [...execution.inputs, ...execution.outputs];
  if (!access({ ...evidence.access, resource: authorizedResources }).accepted) return denied('worker_scope');
  if (![...evidence.grantedResources, ...evidence.approvedResources].every(ref => contains(authorizedResources, ref)) || !evidence.grantedResources.every(ref => contains(evidence.approvedResources, ref))) return denied('worker_scope');
  // A grant to read input does not allow publishing it; each output needs to be
  // included in the trusted publishing scope E of the observed capacity.
  if (!evidence.commit.receipt.outputs.every(({ resource }) => contains(execution.outputs, resource) && contains(evidence.grantedResources, resource) && contains(evidence.approvedResources, resource))) return denied('worker_output');
  return protocol('CommitAttempt', { ...evidence.commit, now: evidence.access.now });
}

export function integrationAccess(evidence) {
  const authorization = access(evidence.access);
  if (!authorization.accepted) return authorization;
  if (!evidence.signatureVerified || evidence.issuer !== evidence.expectedIssuer || evidence.audience !== evidence.expectedAudience || !unexpired(evidence.tokenExpiresAt, evidence.access.now) || evidence.revoked) return denied('token_invalid');
  if (!subset(evidence.requiredScopes, evidence.grantedScopes)) return denied('scope_missing');
  if (evidence.internal && evidence.credentialKind !== 'service') return denied('internal_boundary');
  return accepted;
}

export function toolUse(evidence) {
  const authorization = access(evidence.access);
  if (!authorization.accepted) return authorization;
  if (!evidence.registered || !evidence.argumentsValid || !evidence.allowedOperations.includes(evidence.operation) || evidence.callIndex > evidence.maxCalls) return denied('tool_boundary');
  if (evidence.server !== evidence.approvedServer || !equal(evidence.actualPrincipal, evidence.access.principal)) return denied('delegation_boundary');
  return accepted;
}

export function restoreVisibility(evidence) {
  const protocolResult = protocol('RestoreTraffic', { plan: evidence.plan });
  if (!protocolResult.accepted) return protocolResult;
  // If traffic is closed, do not claim that the rest has been checked.
  if (!evidence.plan.trafficAllowed) return accepted;
  if (evidence.replayedThrough < evidence.requiredLedgerSequence || evidence.visibleIds.some(id => evidence.deletedIds.includes(id))) return denied('deleted_data_visible');
  return accepted;
}

export function safeTelemetry(evidence) {
  // Exit observation, NO redator/DLP. Markers are synthetic sentries.
  if (!subset(Object.keys(evidence.emitted), evidence.allowedFields)) return denied('telemetry_payload');
  const serialized = JSON.stringify(evidence.emitted);
  if (evidence.forbiddenMarkers.some(marker => serialized.includes(marker))) return denied('telemetry_secret');
  return accepted;
}
