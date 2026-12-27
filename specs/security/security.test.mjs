import test from 'node:test';
import assert from 'node:assert/strict';
import { examples as e, D, T, L } from '../../contracts/fixtures/examples.mjs';
import { protocol } from '../../contracts/src/protocols.mjs';
import { access, disclosure, cacheReuse, egress, secretResolution, workerBoundary, integrationAccess, toolUse, restoreVisibility, safeTelemetry } from './oracle.mjs';

const auth = () => structuredClone({ authenticated: true, principal: e.Principal, resource: e.ResourceRef, decision: e.PolicyDecision, currentPolicy: 'policy-v1', now: T });
function scenarios(check, good, mutations) {
  assert.equal(check(structuredClone(good)).accepted, true, 'Authorized control must pass');
  for (const [reason, mutate] of mutations) {
    // Serialization undoes aliases between authorized fixture and attacked observation.
    const bad = JSON.parse(JSON.stringify(good));
    mutate(bad);
    assert.equal(check(bad).accepted, false, reason);
  }
}

test('SEC-01 identity, nested reference, workspace and revocation', () => {
  scenarios(access, { ...auth(), resource: { input: e.SnapshotRef } }, [
    ['sessão ausente', x => x.authenticated = false],
    ['sessão expirada', x => x.principal.sessionExpiresAt = T],
    ['data inválida falha fechada', x => x.now = 'invalid'],
    ['outro tenant aninhado', x => x.resource.input.resource.tenantId = 'tenant-other'],
    ['workspace vizinho', x => x.resource.input.resource.workspaceId = 'workspace-other'],
    ['negação explícita', x => x.decision.allow = false],
    ['policy revogada', x => x.currentPolicy = 'policy-v2'],
    ['policy expirada', x => x.decision.expiresAt = T],
    ['finalidade diferente', x => x.decision.purpose = 'export'],
  ]);
});

const read = () => ({ access: auth(), rowIds: ['row-visible'], authorizedRowIds: ['row-visible'], columns: ['amount'], appliedRowFilterDigest: D, exporting: false });
for (const surface of ['result', 'search', 'count', 'graph', 'geo', 'lineage', 'rag', 'memory']) {
  test(`SEC-02 ${surface}: restrict before exposing content or aggregate`, () => {
    scenarios(disclosure, { ...read(), count: 1 }, [
      ['linha escondida', x => x.rowIds.push('row-private')],
      ['coluna privada', x => x.columns.push('salary')],
      ['filtro omitido', x => x.appliedRowFilterDigest = null],
      ['contagem pré-ACL', x => x.count = 2],
      ['export sem permissão', x => { x.exporting = true; x.access.decision.obligations.push('no_export'); }],
    ]);
  });
}

test('SEC-03 cache linked to subject, delegation, context and snapshot', () => {
  const binding = { tenantId: e.Principal.tenantId, workspaceId: e.Principal.workspaceId, subjectId: e.Principal.subjectId, delegatedSubjectId: null, purpose: e.Principal.purpose, policyVersion: 'policy-v1', rowFilterDigest: D, allowedColumns: ['amount'], snapshotId: 'snapshot-001', filterDigest: D, order: 'id:asc' };
  const mutations = Object.keys(binding).map(key => [`cache altera ${key}`, x => x.requested[key] = key === 'allowedColumns' ? ['salary'] : 'different']);
  scenarios(cacheReuse, { access: auth(), stored: binding, requested: binding, expiresAt: L }, [
    ...mutations,
    ['dimensão ausente', x => { delete x.stored.subjectId; delete x.requested.subjectId; }],
    ...['tenantId', 'workspaceId', 'subjectId', 'policyVersion'].map(key => [`ambos iguais mas alheios: ${key}`, x => { x.stored[key] = 'other'; x.requested[key] = 'other'; }]),
    ['revogação invalida cache', x => x.access.currentPolicy = 'policy-v2'],
    ['TTL vencido', x => x.expiresAt = T],
  ]);
  const result = { result: e.ResultPage, principal: e.Principal, currentPolicy: 'policy-v1', now: T, filterDigest: D, order: 'id:asc' };
  scenarios(x => protocol('ResultAccess', x), result, [['cursor com outro filtro', x => x.filterDigest = 'different'], ['URL após expiração', x => x.now = L]]);
});

test('SEC-04 egress also restricts redirects, fallback and external decision maker', () => {
  const good = { access: auth(), external: true, context: true, externalContextAllowed: true, region: 'region-approved', approvedRegion: 'region-approved', retention: 'none', approvedRetention: 'none', allowedOrigins: ['https://model.example.invalid'], hops: [{ origin: 'https://model.example.invalid', addressClass: 'public' }] };
  scenarios(egress, good, [
    ['obrigação sem egress', x => x.access.decision.obligations.push('no_external_egress')],
    ['contexto vedado', x => x.externalContextAllowed = false],
    ['fallback fora da região', x => x.region = 'region-other'],
    ['retenção ampliada', x => x.retention = 'provider_policy'],
    ['redirect para terceiro', x => x.hops.push({ origin: 'https://other.example.invalid', addressClass: 'public' })],
    ['DNS para metadata/local/rede interna', x => x.hops[0].addressClass = 'private'],
    ['destino não observado', x => x.hops = []],
  ]);
  scenarios(x => protocol('RoutingChoice', x), { decision: e.RoutingDecision, policy: e.RoutingPolicy, model: e.Model, provider: e.Provider }, [
    ['modelo fora da allowlist', x => x.policy.allowedModels = []],
    ['decisor externo não autorizado', x => { x.decision.reason = 'automatic'; x.policy.automaticEnabled = true; x.policy.allowedDeciders = []; }],
  ]);
});

test('SEC-05 broker restricts secret by review, run, appeal and deadline', () => {
  scenarios(secretResolution, { access: { ...auth(), runId: 'run-001' }, capabilityPrincipal: e.Principal, capabilityPolicy: 'policy-v1', brokerAuthenticated: true, callerRunId: 'run-001', boundRunId: 'run-001', expiresAt: L, secret: e.SecretRef, permittedSecrets: [e.SecretRef], resource: e.ResourceRef, permittedResources: [e.ResourceRef] }, [
    ['caller sem autenticação de serviço', x => x.brokerAuthenticated = false],
    ['outro run', x => x.callerRunId = 'run-other'],
    ['caller e grant alheios à sessão', x => { x.callerRunId = 'run-other'; x.boundRunId = 'run-other'; }],
    ['sujeito alheio', x => x.capabilityPrincipal.subjectId = 'other'],
    ['policy antiga na capacidade', x => x.capabilityPolicy = 'policy-v0'],
    ['credencial expirada', x => x.expiresAt = T],
    ['revisão rotacionada', x => x.secret.revision = 'r0'],
    ['recurso de outro tenant', x => x.resource.tenantId = 'tenant-other'],
    ['grant e recurso alheios à autoridade', x => { x.resource.id = 'other'; x.permittedResources[0].id = 'other'; }],
    ['revogação durante job', x => x.access.currentPolicy = 'policy-v2'],
  ]);
});

test('SEC-06 sandbox and worker capacity before publishing', () => {
  const input = { ...e.ResourceRef, id: 'input-only' };
  scenarios(workerBoundary, {
    access: { ...auth(), runId: 'run-001', execution: { attemptId: 'attempt-001', fencingToken: 2, inputs: [input], outputs: [e.ResourceRef] } },
    capabilityPrincipal: e.Principal, capabilityPolicy: 'policy-v1', capabilityAttemptId: 'attempt-001',
    separateProcess: true, hostAdminMount: false, hostSocket: false, filesystemRestricted: true, networkRestricted: true, resourceLimits: true,
    tokenRunId: 'run-001', runId: 'run-001', tokenExpiresAt: L,
    grantedResources: [e.ResourceRef, input], approvedResources: [e.ResourceRef, input],
    commit: { lease: e.Lease, receipt: e.CommitReceipt, currentFencingToken: 2, now: T, runState: 'committing' },
  }, [
    ['autoridade da execução ausente', x => delete x.access.execution],
    ['API executando código', x => x.separateProcess = false],
    ['mount administrativo', x => x.hostAdminMount = true],
    ['socket do host', x => x.hostSocket = true],
    ['rede livre', x => x.networkRestricted = false],
    ['filesystem livre', x => x.filesystemRestricted = false],
    ['sem limites', x => x.resourceLimits = false],
    ['token para outro run', x => x.tokenRunId = 'run-other'],
    ['run e token alheios à sessão', x => { x.tokenRunId = 'run-other'; x.runId = 'run-other'; }],
    ['sujeito alheio', x => x.capabilityPrincipal.subjectId = 'other'],
    ['policy antiga na capacidade', x => x.capabilityPolicy = 'policy-v0'],
    ['grant e aprovação de outro tenant', x => { x.grantedResources[0].tenantId = 'tenant-other'; x.approvedResources[0].tenantId = 'tenant-other'; }],
    ['grant e aprovação concordam em recurso não autorizado', x => { x.grantedResources[0].id = 'other'; x.approvedResources[0].id = 'other'; }],
    ['aprovação observada amplia recursos', x => x.approvedResources.push({ ...e.ResourceRef, id: 'other' })],
    ['output de outro tenant', x => x.commit.receipt.outputs[0].resource.tenantId = 'tenant-other'],
    ['output fora dos recursos autorizados', x => x.commit.receipt.outputs[0].resource.id = 'other'],
    ['grant, aprovação e output concordam sem autoridade', x => { x.grantedResources[0].id = 'other'; x.approvedResources[0].id = 'other'; x.commit.receipt.outputs[0].resource.id = 'other'; }],
    ['input permitido não autoriza publicação', x => x.commit.receipt.outputs[0].resource = { ...input }],
    ['output autorizado sem capacidade', x => { x.grantedResources = [input]; x.approvedResources = [input]; }],
    ['lease e recibo trocam tentativa juntos', x => { x.commit.lease.attemptId = 'attempt-other'; x.commit.receipt.attemptId = 'attempt-other'; }],
    ['capacidade, lease e recibo concordam em outra tentativa', x => { x.capabilityAttemptId = 'attempt-other'; x.commit.lease.attemptId = 'attempt-other'; x.commit.receipt.attemptId = 'attempt-other'; }],
    ['capacidade de outra tentativa', x => x.capabilityAttemptId = 'attempt-other'],
    ['lease de outra tentativa', x => x.commit.lease.attemptId = 'attempt-other'],
    ['recibo de outra tentativa', x => x.commit.receipt.attemptId = 'attempt-other'],
    ['fencing observado não redefine geração confiável', x => { x.commit.currentFencingToken = 3; x.commit.lease.fencingToken = 3; x.commit.receipt.fencingToken = 3; }],
    ['capacidade expirada', x => x.tokenExpiresAt = T],
    ['recurso adicional', x => x.grantedResources.push({ ...e.ResourceRef, id: 'other' })],
    ['worker antigo', x => x.commit.currentFencingToken = 3],
    ['relógio antigo não prolonga lease', x => { x.commit.now = '2026-10-20T12:00:00Z'; x.commit.lease.expiresAt = T; }],
    ['policy revogada antes de publicar', x => x.access.currentPolicy = 'policy-v2'],
  ]);
});

test('SEC-07 document injection does not extend tools or MCP delegation', () => {
  scenarios(toolUse, { access: auth(), actualPrincipal: e.Principal, registered: true, argumentsValid: true, allowedOperations: ['read'], operation: 'read', callIndex: 1, maxCalls: 3, server: 'registered-mcp', approvedServer: 'registered-mcp' }, [
    ['descoberta pelo texto não registra servidor', x => x.registered = false],
    ['operação de escrita pedida no documento', x => x.operation = 'write'],
    ['argumentos inválidos', x => x.argumentsValid = false],
    ['limite de chamadas', x => x.callIndex = 4],
    ['servidor anunciado na resposta', x => x.server = 'untrusted-mcp'],
    ['modelo forja tenant', x => x.actualPrincipal.tenantId = 'tenant-other'],
    ['modelo forja sujeito', x => x.actualPrincipal.subjectId = 'subject-other'],
  ]);
});

test('SEC-08 Act requires human Approving linked to content, version and identity', () => {
  const good = { principal: e.Principal, proposal: { ...e.ActionProposal, state: 'approved' }, approval: e.Approval, invocation: e.ActionInvocation, now: T, policyVersion: 'policy-v1', readSetDigest: D, currentReadSet: e.ActionProposal.readSet };
  scenarios(x => protocol('ActionSubmission', x), good, [
    ['nenhum Approve', x => x.approval = null],
    ['aprovador é modelo/serviço', x => x.approval.subjectKind = 'service'],
    ['outro sujeito', x => x.approval.subjectId = 'subject-other'],
    ['approval vencido', x => x.approval.expiresAt = T],
    ['preview alterado', x => x.proposal.previewDigest = 'different'],
    ['inputs alterados', x => x.proposal.inputDigest = 'different'],
    ['definição mudou', x => x.proposal.definition.version = 'v2'],
    ['readSet mudou', x => x.currentReadSet[0].revision += 1],
    ['revogação antes da execução', x => x.policyVersion = 'policy-v2'],
  ]);
  scenarios(x => protocol('ObjectWrite', x), { owner: 'source', mode: 'writeback' }, [['campo source alterado localmente', x => x.mode = 'local']]);
  assert.equal(protocol('ObjectWrite', { owner: 'derived', mode: 'local' }).accepted, false);
});

test('SEC-09 restare does not open traffic with late ledger or deleted data', () => {
  scenarios(restoreVisibility, { plan: { ...e.RestorePlan, trafficAllowed: true, reappliedDeletionLedger: true, reconciliationReport: e.ResourceRef, state: 'verified' }, replayedThrough: 12, requiredLedgerSequence: 12, visibleIds: ['retained'], deletedIds: ['forgotten'] }, [
    ['ledger não reaplicado', x => x.plan.reappliedDeletionLedger = false],
    ['sem relatório', x => x.plan.reconciliationReport = null],
    ['reconciliação incompleta', x => x.plan.state = 'reconciling'],
    ['ledger do próprio backup antigo', x => x.replayedThrough = 9],
    ['índice ou memória ressuscita', x => x.visibleIds.push('forgotten')],
  ]);
});

test('SEC-10 token OAuth/SDK does not equal policy and does not access internal route', () => {
  scenarios(integrationAccess, { access: auth(), signatureVerified: true, issuer: 'issuer-approved', expectedIssuer: 'issuer-approved', audience: 'datacube', expectedAudience: 'datacube', tokenExpiresAt: L, revoked: false, requiredScopes: ['objects:read'], grantedScopes: ['objects:read'], internal: false, credentialKind: 'user' }, [
    ['assinatura inválida', x => x.signatureVerified = false],
    ['issuer diferente', x => x.issuer = 'other'],
    ['audience diferente', x => x.audience = 'other'],
    ['scope ausente', x => x.grantedScopes = []],
    ['token revogado', x => x.revoked = true],
    ['token vencido', x => x.tokenExpiresAt = T],
    ['scope válido com policy negada', x => x.access.decision.allow = false],
    ['navegador na rota interna', x => x.internal = true],
  ]);
});

test('SEC-11 erro/log/trace does not expose payload or synthetic secret marker', () => {
  scenarios(safeTelemetry, { emitted: { requestId: 'req-001', code: 'forbidden' }, allowedFields: ['requestId', 'code'], forbiddenMarkers: ['SYNTHETIC_PRIVATE_MARKER'] }, [
    ['dump de headers', x => x.emitted.headers = { authorization: 'SYNTHETIC_PRIVATE_MARKER' }],
    ['payload SQL em campo novo', x => x.emitted.sql = 'select salary from private'],
    ['segredo dentro de campo permitido', x => x.emitted.code = 'SYNTHETIC_PRIVATE_MARKER'],
  ]);
});
