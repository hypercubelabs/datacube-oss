const at = '2026-11-01T12:00:00.000Z';
const dig = 'sha256:' + 'a'.repeat(64);
const server = { catalog: 'main', schema: 'agents', fullName: 'main.agents.chamados', ownerSubjectId: 'alice', comment: null, canExecute: true, canManage: true, serverId: 'mcp0123456789', name: 'Chamados', url: 'https://mcp.exemplo.invalid/mcp', authKind: 'service_credential', egressDomains: ['mcp.exemplo.invalid'], state: 'active', lastSyncAt: at, lastSyncStatus: 'ok', lastSyncError: null, credentialConfigured: true, tools: { total: 2, pendingReview: 1, reviewed: 1, enabled: 1, schemaChanged: 0 }, version: 1, updatedBy: 'alice', updatedAt: at };
const review = { description: 'Busca chamados pelo número', risk: 'low', mode: 'read', approvalRequired: false, classification: 'internal' };
const tool = { name: 'buscar_chamado', capabilityId: 'mcp0123456789_buscar_chamado', version: 1, schemaDigest: dig, description: 'Descrição do servidor', inputSchema: { type: 'object', properties: { numero: { type: 'string' } } }, state: 'reviewed', enabled: true, review, reviewedDigest: dig, reviewedBy: 'alice', reviewedAt: at, changedAt: at };
const call = { callId: 'mcpc-001', serverId: 'mcp0123456789', tool: 'abrir_chamado', capabilityId: 'mcp0123456789_abrir_chamado', mode: 'write', state: 'proposed', schemaDigest: dig, inputDigest: dig, failureCode: null, receipt: null, requiresApproval: true, createdAt: at, finishedAt: null };
const service = { type: 'mcp_service', id: 'mcp0123456789', catalog: 'main', schema: 'agents', name: 'chamados', fullName: 'main.agents.chamados', ownerSubjectId: 'alice', comment: null, state: 'active', createdAt: at, updatedAt: at, canExecute: true, canManage: true };
export const tessMcpExamples = {
  TessMcpServerRequest: { name: 'Chamados', url: 'https://mcp.exemplo.invalid/mcp', authKind: 'service_credential', egressDomains: ['mcp.exemplo.invalid'], credential: 'valor-sintetico' },
  ServiceItem: service,
  ServicePage: { items: [service] },
  TessMcpCredentialRequest: { credential: 'valor-sintetico' },
  TessMcpServerStateRequest: { state: 'disabled' },
  TessMcpServer: server,
  TessMcpServerList: { items: [server], canRegister: true },
  TessMcpTool: tool,
  TessMcpServerDetail: { ...server, toolList: [tool] },
  TessMcpToolReviewRequest: { digest: dig, description: 'Busca chamados pelo número', risk: 'low', mode: 'read', approvalRequired: false, classification: 'internal', enabled: true },
  TessMcpToolEnabledRequest: { enabled: false },
  TessMcpConnection: { serverId: 'mcp0123456789', connected: true },
  TessMcpCall: call,
  TessMcpCallList: { items: [call] },
  TessMcpCallDecisionRequest: {},
  TessMcpReconcileRequest: { outcome: 'applied' },
};
export const tessMcpRejected = [
  ...Object.entries(tessMcpExamples).map(([schema, data]) => ({ name: `${schema}: propriedade desconhecida`, schema, data: { ...data, untrusted: true } })),
  { name: 'TessMcpServerRequest: catálogo com maiúscula', schema: 'TessMcpServerRequest', data: { ...tessMcpExamples.TessMcpServerRequest, catalog: 'Main', schema: 'agents' } },
  { name: 'ServiceItem: tipo ainda não suportado', schema: 'ServiceItem', data: { ...service, type: 'model_service' } },
  { name: 'ServiceItem: nome com maiúscula', schema: 'ServiceItem', data: { ...service, name: 'Chamados' } },
  { name: 'TessMcpToolReviewRequest: risco inválido', schema: 'TessMcpToolReviewRequest', data: { ...tessMcpExamples.TessMcpToolReviewRequest, risk: 'critical' } },
  { name: 'TessMcpToolReviewRequest: sem digest', schema: 'TessMcpToolReviewRequest', data: { description: 'x', risk: 'low', mode: 'read', approvalRequired: false, classification: 'internal', enabled: true } },
  { name: 'TessMcpServerRequest: sem domínio', schema: 'TessMcpServerRequest', data: { ...tessMcpExamples.TessMcpServerRequest, egressDomains: [] } },
  { name: 'TessMcpReconcileRequest: desfecho inválido', schema: 'TessMcpReconcileRequest', data: { outcome: 'maybe' } },
];
