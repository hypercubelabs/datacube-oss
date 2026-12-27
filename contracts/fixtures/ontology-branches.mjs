const time = '2026-10-30T12:00:00Z';
const D = `sha256:${'1'.repeat(64)}`;
export function ontologyBranchFixtures(e, reject) {
  const scope = { tenantId: 'tenant-fixture', workspaceId: 'workspace-fixture' };
  const change = { resourceKind: 'object-type', resourceId: 'exhibit', change: 'update', baseVersion: 1, headVersion: 1, conflict: false, updatedBy: 'ana', updatedAt: time, draftDigest: D };
  const field = { path: 'displayName', before: '"Exhibit"', after: '"Exhibit (test)"' };
  e.OntologyBranchRequest = { name: 'Add collection field', description: 'Test a new field before everyone sees it.' };
  e.OntologyBranchSettingsRequest = { autoApproveProposals: false, expectedRevision: 1 };
  e.OntologyBranchDraft = structuredClone(e.ObjectTypeRequest);
  e.OntologyBranchChange = change;
  e.OntologyBranch = {
    ref: { ...scope, kind: 'ontology-branch', id: 'br-1', version: 'r1' }, name: 'Add collection field', description: '', state: 'in_review', revision: 3,
    createdBy: 'ana', createdAt: time, updatedAt: time,
    proposal: { title: 'Add collection field', description: '', openedBy: 'ana', openedAt: time }, approvals: [], closedBy: null, closedAt: null, changes: [change], conflictCount: 0,
  };
  e.OntologyBranchPage = { items: [e.OntologyBranch], nextCursor: null };
  e.OntologyBranchResource = { resourceKind: 'object-type', resourceId: 'exhibit', headVersion: 1, change, draft: null, view: null };
  e.OntologyBranchDiff = { ref: e.OntologyBranch.ref, state: 'in_review', resources: [{ resourceKind: 'object-type', resourceId: 'exhibit', change: 'update', baseVersion: 1, headVersion: 1, conflict: false, fields: [field], mainChanges: [], check: { ok: true, message: null } }], mergeable: true };
  e.OntologyBranchRebaseRequest = { resolutions: [{ resourceKind: 'object-type', resourceId: 'exhibit', choice: 'keep-branch' }] };
  e.OntologyBranchProposalRequest = { title: 'Add collection field' };
  e.OntologyBranchReviewRequest = { decision: 'approve', message: 'Looks right.' };
  e.OntologyBranchCommentRequest = { message: 'Should this be required?', resourceKind: 'object-type', resourceId: 'exhibit' };
  e.OntologyBranchActivity = { id: 'a-1', kind: 'comment', subjectId: 'ana', message: 'Should this be required?', resourceKind: 'object-type', resourceId: 'exhibit', createdAt: time };
  e.OntologyBranchActivityPage = { items: [e.OntologyBranchActivity], nextCursor: null };
  e.OntologyBranchMergeReceipt = { ref: e.OntologyBranch.ref, mergedAt: time, versions: [{ resourceKind: 'object-type', resourceId: 'exhibit', version: 2 }] };
  e.OntologyBranchPreviewRequest = { typeId: 'exhibit', limit: 10 };
  e.OntologyBranchPreview = { typeId: 'exhibit', total: 1, truncated: false, columns: [{ name: 'code', owner: 'source' }], rows: [{ key: 'E-1', properties: { code: { type: 'string', value: 'E-1' } } }], issues: [] };
  e.OntologySuggestionRequest = { catalog: 'main', schema: 'vendas', tables: ['clientes', 'pedidos'], sendSamples: true, useSavedQueries: true, branchName: 'tess-vendas' };
  e.OntologySuggestion = {
    id: 'sg-1', state: 'ready', catalog: 'main', schema: 'vendas', tables: ['clientes', 'pedidos'], branchName: 'tess-vendas', branchId: 'br-1', createdBy: 'ana', createdAt: time, updatedAt: time,
    steps: ['read', 'measure', 'name', 'link', 'write'].map(key => ({ key, state: 'done', detail: null })), counts: { tables: 2, columns: 9, probes: 1 },
    result: {
      types: [{ typeId: 'cliente', displayName: 'Cliente', table: 'main.vendas.clientes', rows: 1840, key: 'id_cliente', keyDeclared: false, titleProperty: 'nome', properties: 5, sensitiveColumns: ['cpf'], omittedColumns: [] }],
      links: [{ id: 'link-1', kind: 'many-to-one', from: { typeId: 'pedido', table: 'main.vendas.pedidos', column: 'id_cliente' }, to: { typeId: 'cliente', table: 'main.vendas.clientes', column: 'id_cliente' }, relationName: 'cliente', via: null, confidence: 'high', evidence: { matched: 1802, childDistinct: 1802, matchedPct: 100, declared: false, queries: 0, nameScore: 1 }, alternatives: [], excluded: null }],
      skipped: [{ table: 'main.vendas.log_integracao', reason: 'technical_name' }],
    },
    error: null,
  };
  reject('OntologySuggestionRequest', 'Sugestão: nenhuma tabela', v => { v.tables = []; });
  reject('OntologySuggestionRequest', 'Sugestão: identidade no corpo', v => { v.subjectId = 'intruso'; });
  reject('OntologySuggestion', 'Sugestão: amostras nunca saem no relatório', v => { v.result.types[0].samples = ['123.456.789-00']; });
  for (const schema of ['OntologyBranch', 'OntologyBranchRequest', 'OntologyBranchReviewRequest', 'OntologyBranchProposalRequest', 'OntologyBranchCommentRequest', 'OntologyBranchChange', 'OntologyBranchPage', 'OntologyBranchResource', 'OntologyBranchDiff', 'OntologyBranchActivityPage', 'OntologyBranchMergeReceipt', 'OntologyBranchPreview']) reject(schema, `${schema}: recusa identidade no corpo`, v => { v.subjectId = 'intruso'; });
  reject('OntologyBranchActivity', 'Tipo de atividade desconhecido', v => { v.kind = 'gossip'; });
  reject('OntologyBranchSettingsRequest', 'Não aceita identidade na configuração', v => { v.subjectId = 'intruso'; });
  reject('OntologyBranchSettingsRequest', 'Exige booleano explícito', v => { v.autoApproveProposals = 'true'; });
  reject('OntologyBranchDraft', 'Rascunho sem identificador do recurso', v => { delete v.typeId; });
  reject('OntologyBranchRebaseRequest', 'Escolha desconhecida', v => { v.resolutions[0].choice = 'both'; });
  reject('OntologyBranchPreviewRequest', 'Mais de 50 linhas', v => { v.limit = 51; });
  reject('OntologyBranch', 'Estado desconhecido', v => { v.state = 'half-merged'; });
  reject('OntologyBranchChange', 'Tipo de recurso desconhecido', v => { v.resourceKind = 'dataset'; });
}
