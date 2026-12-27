const time = '2026-10-30T12:00:00Z';
export function approvalInboxFixtures(e, reject) {
  e.ApprovalInboxItem = {
    origin: 'action', ref: { tenantId: 'tenant-fixture', workspaceId: 'workspace-fixture', kind: 'action-proposal', id: 'proposal-1', version: 'r1' }, revision: 1, state: 'pending',
    title: 'inspect-item', summary: 'status: Needs inspection',
    requestedBy: { kind: 'automation', subjectId: 'ana', automation: { id: 'automation-1', name: 'High humidity: propose inspection' } },
    requestedAt: time, expiresAt: time,
    changes: [{ typeId: 'climate_reading', objectId: 'climate_reading:R-8', property: 'status', proposed: { type: 'string', value: 'Needs inspection' }, text: null }],
    objects: [{ typeId: 'climate_reading', objectId: 'climate_reading:R-8' }],
    previewDigest: `sha256:${'1'.repeat(64)}`, inputDigest: `sha256:${'2'.repeat(64)}`, canDecide: true, decision: null,
  };
  e.ApprovalInboxPage = { items: [e.ApprovalInboxItem], nextCursor: null, counts: { action: 1, memory: 0, total: 1 }, partial: false };
  for (const schema of ['ApprovalInboxItem', 'ApprovalInboxPage']) reject(schema, `${schema}: recusa identidade no corpo`, v => { v.subjectId = 'intruso'; });
  reject('ApprovalInboxItem', 'Origem desconhecida', v => { v.origin = 'invoice'; });
  reject('ApprovalInboxPage', 'Contadores obrigatórios', v => { delete v.counts; });
}
