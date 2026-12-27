const at = '2026-10-29T12:00:00Z';
const anchor = { cellId: 'cell-1', startOffset: 0, endOffset: 12, quote: 'SELECT 1', version: 2 };
const comment = { id: 'comment-1', threadId: 'thread-1', authorSubjectId: 'ana', text: 'Revisar o filtro de data.', createdAt: at, editedAt: null, deletedAt: null };
const thread = { id: 'thread-1', kind: 'query', resourceId: 'q-1', anchor, state: 'open', resolvedBy: null, resolvedAt: null, createdBy: 'ana', createdAt: at, comments: [comment] };
const cursor = { cellId: 'cell-1', offset: 4, tab: 'tab-1' };
const entry = { subjectId: 'ana', lastSeenAt: at, cursor, sessionId: 'tab-1' };
export const collaborationExamples = {
  CommentAnchor: anchor, Comment: comment, CommentThread: thread, CommentCounts: { open: 1, resolved: 0 },
  CommentThreadPage: { items: [thread], nextCursor: null, counts: { open: 1, resolved: 0 } },
  CommentThreadRequest: { anchor, text: 'Revisar o filtro de data.' }, CommentRequest: { text: 'Corrigido.' },
  PresenceCursor: cursor, PresenceRequest: { cursor, sessionId: 'tab-1' }, PresenceEntry: entry, PresenceList: { items: [entry], expiresInSeconds: 45 },
  QueryVersionPage: { items: [], nextCursor: null },
};
const bad = (schema, name, mutate) => { const data = structuredClone(collaborationExamples[schema]); mutate(data); return { schema, name: `${schema}: ${name}`, data }; };
export const collaborationRejected = [
  ...Object.entries(collaborationExamples).map(([schema, data]) => ({ name: `${schema}: objeto fechado`, schema, data: { ...data, unexpected: true } })),
  bad('Comment', 'texto acima de 2.000 caracteres', d => { d.text = 'a'.repeat(2001); }),
  bad('CommentRequest', 'texto vazio', d => { d.text = ''; }),
  bad('CommentRequest', 'texto ausente', d => { delete d.text; }),
  bad('CommentThreadRequest', 'texto acima de 2.000 caracteres', d => { d.text = 'a'.repeat(2001); }),
  bad('CommentThreadRequest', 'âncora com campo desconhecido', d => { d.anchor.foo = 1; }),
  bad('CommentThread', 'kind fora de query e notebook', d => { d.kind = 'dashboard'; }),
  bad('CommentThread', 'estado desconhecido', d => { d.state = 'deleted'; }),
  bad('CommentThread', 'sem comentários', d => { d.comments = []; }),
  bad('CommentAnchor', 'deslocamento negativo', d => { d.startOffset = -1; }),
  bad('CommentCounts', 'contagem negativa', d => { d.open = -1; }),
  bad('CommentThreadPage', 'contagens ausentes', d => { delete d.counts; }),
  bad('PresenceList', 'expiração diferente de 45 s', d => { d.expiresInSeconds = 60; }),
  bad('PresenceEntry', 'sujeito ausente', d => { delete d.subjectId; }),
  bad('PresenceCursor', 'deslocamento negativo', d => { d.offset = -1; }),
  bad('PresenceCursor', 'aba ausente', d => { delete d.tab; }),
  bad('QueryVersionPage', 'item que não é consulta salva', d => { d.items = [{ x: 1 }]; }),
];
