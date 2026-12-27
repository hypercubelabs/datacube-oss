import { ref, str, en, arr, int, obj, id, time, nullable, literal } from './common.mjs';

// DAT-93: collaboration in queries and notebooks. A single piece of comments by kind (query?notebook) and resourceId;
// who reads the resource (`read` permission, foundation) comments; who loses access no longer sees the threads.
// The text is plain text (up to 2.000 characters): whoever displays needs to escape. Delete is logical: the comment continues in the
// thread with full text null and deletedAt.
const anchorProperties = {
    cellId: id,
    startOffset: int(0, 100000), endOffset: int(0, 100000),
    quote: { type: 'string', maxLength: 500, description: 'Commented Excerpt, to reposition anchor when text changes.' },
    version: { ...int(1), description: 'Version of the feature in which the comment was created.' },
};
export const collaboration = {
  CommentAnchor: obj(anchorProperties, ['cellId', 'startOffset', 'endOffset', 'quote', 'version']),
  Comment: obj({
    id, threadId: id, authorSubjectId: id,
    text: { ...nullable(str(2000)), description: 'Pure text, without HTML; null when comment was deleted ( logical delete).' },
    createdAt: time, editedAt: nullable(time), deletedAt: nullable(time),
  }),
  CommentThread: obj({
    id, kind: en('query', 'notebook', 'object', 'alert', 'file'), resourceId: id,
    anchor: nullable(ref('CommentAnchor')),
    state: en('open', 'resolved'), resolvedBy: nullable(id), resolvedAt: nullable(time),
    createdBy: id, createdAt: time,
    comments: arr(ref('Comment'), 1, 200),
  }),
  CommentCounts: obj({ open: int(0), resolved: int(0) }),
  // DAT-248 (OBJ-07): canModerate (only in objects) says if the person can delete comments from other people (manage the type of object).
  CommentThreadPage: obj({ items: arr(ref('CommentThread'), 0, 100), nextCursor: nullable(str(2048)), counts: ref('CommentCounts'), canModerate: { type: 'boolean', description: 'Only in objects: true when the page has comments from another person and who reads manages the type of object (can delete it); false in other cases. The author always deletes his own.' } }, ['canModerate']),
  CommentThreadRequest: obj({ anchor: nullable(ref('CommentAnchor')), text: str(2000) }, ['anchor']),
  FileCommentThreadRequest: obj({
    anchor: obj({ ...anchorProperties, cellId: literal('primary') }, ['startOffset', 'endOffset', 'quote']),
    text: str(2000),
  }),
  CommentRequest: obj({ text: str(2000) }),
  PresenceCursor: obj({ cellId: id, offset: int(0, 100000), endOffset: int(0, 100000), tab: str(64) }, ['endOffset']),
  PresenceRequest: obj({ cursor: ref('PresenceCursor'), sessionId: str(64) }, ['cursor', 'sessionId']),
  // DAT-143: sessionId separates the tabs from the same person (one line per person and tab); absent in those who do not.
  PresenceEntry: obj({ subjectId: id, lastSeenAt: time, cursor: nullable(ref('PresenceCursor')), sessionId: str(64) }, ['sessionId']),
  PresenceList: obj({ items: arr(ref('PresenceEntry'), 0, 200), expiresInSeconds: literal(45) }),
  QueryVersionPage: obj({ items: arr(ref('SavedQuery'), 0, 100), nextCursor: nullable(str(2048)) }),
};

const comments = k => {
  const p = `/v1/${k}/{id}`;
  return [
    ['get', `${p}/comment-threads`, 'transformacao', 'CommentThreadPage'],
    ['post', `${p}/comment-threads`, 'transformacao', 'CommentThread', k === 'files' ? 'FileCommentThreadRequest' : 'CommentThreadRequest'],
    ['get', `${p}/comment-threads/{threadId}`, 'transformacao', 'CommentThread'],
    ['post', `${p}/comment-threads/{threadId}/comments`, 'transformacao', 'CommentThread', 'CommentRequest'],
    ['patch', `${p}/comment-threads/{threadId}/comments/{commentId}`, 'transformacao', 'CommentThread', 'CommentRequest'],
    ['delete', `${p}/comment-threads/{threadId}/comments/{commentId}`, 'transformacao', 'CommentThread'],
    ['post', `${p}/comment-threads/{threadId}:resolve`, 'transformacao', 'CommentThread'],
    ['post', `${p}/comment-threads/{threadId}:reopen`, 'transformacao', 'CommentThread'],
    ['post', `${p}/presence`, 'transformacao', 'PresenceList', 'PresenceRequest'],
    ['get', `${p}/presence`, 'transformacao', 'PresenceList'],
  ];
};
export const collaborationEndpoints = [
  ...comments('queries'), ...comments('notebooks'), ...comments('objects').filter(endpoint=>!endpoint[1].endsWith('/presence')),
  // DAT-277 (ALR-17): Comments from the alert editor; those who read the alert comment (without presence).
  ...comments('alerts').filter(endpoint=>!endpoint[1].endsWith('/presence')),
  ...comments('files').filter(endpoint => !endpoint[1].endsWith('/presence')),
  ['get', '/v1/queries/{id}/versions', 'transformacao', 'QueryVersionPage'],
  ['get', '/v1/queries/{id}/versions/{version}', 'transformacao', 'SavedQuery'],
  ['post', '/v1/queries/{id}/versions/{version}/restore', 'transformacao', 'SavedQuery'],
];

const descriptions = {
  'comment-threads': 'Resource comments. Requires read in resource (foundation permission); no read, or in resource in trash, the answer is 404 and no thread appears. Pure text up to 2.000 characters.',
  presence: 'Presence per beat (every ~20 s); anyone who does not beat for 45 s is off the list. Only those who have read in the feature hit and list.',
};

export function collaborationPaths(paths) {
  for (const [method, path] of collaborationEndpoints) {
    const op = paths[path][method];
    const keyed = (method === 'post' && (path.endsWith('/comment-threads') || path.endsWith('/comments'))) || path.endsWith('/restore');
    const matched = ref => ref.$ref?.endsWith('/IdempotencyKey') ? keyed : ref.$ref?.endsWith('/IfMatch') ? path.endsWith('/restore') : true;
    op.parameters = op.parameters.filter(matched);
    if (path.endsWith('/comment-threads') && method === 'get') op.parameters.push(
      { name: 'state', in: 'query', schema: en('open', 'resolved') }, { $ref: '#/components/parameters/Cursor' },
      { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } });
    if (path === '/v1/queries/{id}/versions') op.parameters.push({ $ref: '#/components/parameters/Cursor' }, { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } });
    if (path.endsWith('/restore')) {
      op.responses['201'] = op.responses['200']; delete op.responses['200'];
      op.description = 'Restore creates a new version with the content of the specified version (nothing is rewritten); If-Match is the current version, 409 revision_conflict has changed.';
    }
    if (path.includes(':resolve') || path.includes(':reopen') || method === 'delete') {
      op.responses['200'] = op.responses['201'] ?? op.responses['204'] ?? op.responses['200']; delete op.responses['201']; delete op.responses['204'];
      if (op.responses['200']?.content === undefined) op.responses['200'] = { description: 'Thread atualizado.', content: { 'application/json': { schema: { $ref: './datacube.schema.json#/$defs/CommentThread' } } } };
    }
    if (path.endsWith('/presence') && method === 'post') { op.responses['200'] = op.responses['201']; delete op.responses['201']; }
    if (method === 'delete') op.description = 'Logical delete: the author or those with management deletes; the comment is left in the thread with text null. 404 if the thread or comment does not exist.';
    if (path.includes('/comment-threads') && !op.description.startsWith('Apagar')) op.description = descriptions['comment-threads'];
    if (path.startsWith('/v1/files/')) {
      op['x-implementation-status'] = 'implemented';
      const response = op.responses['200'] ?? op.responses['201'];
      delete response.headers;
      response.description = 'Authorized file comments.';
      if (method === 'post' && path.endsWith('/comment-threads')) {
        op.description += 'Use the current revision of the anchor.version file and primary anchor.cellId. The divergent revision returns 409 revision_conflict.';
      }
    }
    if (path.endsWith('/presence')) op.description = descriptions.presence;
  }
}
