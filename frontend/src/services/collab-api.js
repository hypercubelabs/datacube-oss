// Comments, presence and version history of saved queries and notebooks through the real API
// (contracts: CommentThread, CommentThreadPage, PresenceList, QueryVersionPage). One client for both kinds.
import {phrase} from '../core/i18n.js';
import {request, change, pagePath, segment} from '../real/api.js';
import {personLabel} from './people.js';

// DAT-277 (ALR-17): the comments of an alert use the same routes under /v1/alerts/{id}.
const base = (kind, id) => `/v1/${kind === 'query' ? 'queries' : kind === 'alert' ? 'alerts' : kind === 'file' ? 'files' : 'notebooks'}/${segment(id)}`;
const threadUrl = (kind, id, threadId) => `${base(kind, id)}/comment-threads/${segment(threadId)}`;

// The panel's shape: the first live comment is the head, the others are replies. Deleted comments are not shown.
export function threadView(thread) {
  const live = (thread.comments || []).filter(entry => entry.deletedAt === null && entry.text !== null);
  if (!live.length) return null;
  const item = entry => ({id: entry.id, text: entry.text, author: personLabel(entry.authorSubjectId), authorId: entry.authorSubjectId, at: entry.createdAt, editedAt: entry.editedAt});
  const [head, ...replies] = live;
  return {
    ...item(head), kind: thread.kind, id: thread.id, commentId: head.id, resolved: thread.state === 'resolved', serverState: thread.state,
    resolvedAt: thread.resolvedAt, resolvedBy: thread.resolvedBy ? personLabel(thread.resolvedBy) : null,
    cell: thread.anchor?.cellId ?? null, anchor: thread.anchor, replies: replies.map(item),
  };
}

export const collabApi = {
  // Both states, newest data first; the counts of the server are not used (orphaned threads are settled on the screen).
  async threads(kind, id, signal) {
    const items = [];
    for (const state of ['open', 'resolved']) {
      let cursor;
      // The API allows up to 1,000 conversations per resource.
      for (let n = 0; n < 10; n++) {
        const page = (await request(`${pagePath(`${base(kind, id)}/comment-threads`, cursor, 100)}&state=${state}`, {signal})).body;
        if (!page || !Array.isArray(page.items)) throw new Error(phrase('The server returned an incompatible comment page.'));
        items.push(...page.items);
        cursor = page.nextCursor;
        if (!cursor) break;
      }
    }
    return items.map(threadView).filter(Boolean);
  },
  async create(kind, id, anchor, text) { return threadView((await change(`${base(kind, id)}/comment-threads`, {body: {anchor, text}, fresh: true})).body); },
  async reply(kind, id, threadId, text) { return threadView((await change(`${threadUrl(kind, id, threadId)}/comments`, {body: {text}, fresh: true})).body); },
  async edit(kind, id, threadId, commentId, text) { return threadView((await change(`${threadUrl(kind, id, threadId)}/comments/${segment(commentId)}`, {method: 'PATCH', body: {text}, fresh: true})).body); },
  async remove(kind, id, threadId, commentId) { return threadView((await change(`${threadUrl(kind, id, threadId)}/comments/${segment(commentId)}`, {method: 'DELETE', fresh: true})).body); },
  async setResolved(kind, id, threadId, resolved) { return threadView((await change(`${threadUrl(kind, id, threadId)}:${resolved ? 'resolve' : 'reopen'}`, {body: {}, fresh: true})).body); },
  // Heartbeat: says "I am here" (optionally where the cursor is) and returns who else is.
  async beat(kind, id, cursor, signal, sessionId) {
    // DAT-143: sessionId identifies the tab; each tab is a self-presence (the same person in two tabs appears twice for the other tab).
    const payload = {...(cursor ? {cursor} : {}), ...(sessionId ? {sessionId} : {})};
    const body = (await request(`${base(kind, id)}/presence`, {method: 'POST', body: payload, signal})).body;
    return Array.isArray(body?.items) ? body.items : [];
  },
  async queryVersions(id, signal) {
    const items = [];
    let cursor;
    for (let n = 0; n < 5; n++) {
      const page = (await request(pagePath(`/v1/queries/${segment(id)}/versions`, cursor, 100), {signal})).body;
      if (!page || !Array.isArray(page.items)) throw new Error(phrase('The server returned an incompatible version page.'));
      items.push(...page.items);
      cursor = page.nextCursor;
      if (!cursor) break;
    }
    return items.map(item => ({version: item.ref.version, sql: item.sql, at: item.lastEditedAt ?? null, by: item.lastEditedBy ?? null}));
  },
  // Restoring writes a new version with the old text (If-Match: the current revision).
  async restoreQuery(id, version, etag) { const done = await change(`/v1/queries/${segment(id)}/versions/${segment(String(version))}/restore`, {etag, fresh: true, body: {}}); return {saved: done.body, etag: done.etag}; },
};
