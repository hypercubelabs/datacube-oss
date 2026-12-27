import type { CommentThread, CommentThreadRequest, PresenceList } from '../generated/types.ts';
import type { ListOptions } from '../pagination.ts';
import { Service, seg } from './base.ts';

/** Where are the comments: `query` (saved query) or `notebook`. */
export type CommentTarget = 'query' | 'notebook';
type IdempotencyOption = { idempotencyKey?: string | undefined };

const base = (kind: CommentTarget, id: string): string => `/v1/${kind === 'query' ? 'queries' : 'notebooks'}/${seg(id)}`;

/** `w.comments`: comments conversations in queries and notebooks (open, respond, edit, delete, resolve, reopen). */
export class CommentsService extends Service {
  listThreads(kind: CommentTarget, id: string, options: ListOptions & { state?: 'open' | 'resolved' | undefined } = {}): AsyncGenerator<CommentThread, void, undefined> {
    return this.paged<CommentThread>(`${base(kind, id)}/comment-threads`, options, { state: options.state });
  }

  async getThread(kind: CommentTarget, id: string, threadId: string): Promise<CommentThread> {
    return this.call<CommentThread>('GET', `${base(kind, id)}/comment-threads/${seg(threadId)}`);
  }

  /** Open a conversation with the first comment (`anchor` connects to a cell or snippet). */
  async createThread(kind: CommentTarget, id: string, body: CommentThreadRequest, options: IdempotencyOption = {}): Promise<CommentThread> {
    return this.call<CommentThread>('POST', `${base(kind, id)}/comment-threads`, { body, idempotencyKey: options.idempotencyKey });
  }

  async reply(kind: CommentTarget, id: string, threadId: string, text: string, options: IdempotencyOption = {}): Promise<CommentThread> {
    return this.call<CommentThread>('POST', `${base(kind, id)}/comment-threads/${seg(threadId)}/comments`, { body: { text }, idempotencyKey: options.idempotencyKey });
  }

  /** Only the author edits his own comment. */
  async editComment(kind: CommentTarget, id: string, threadId: string, commentId: string, text: string): Promise<CommentThread> {
    return this.call<CommentThread>('PATCH', `${base(kind, id)}/comment-threads/${seg(threadId)}/comments/${seg(commentId)}`, { body: { text } });
  }

  async deleteComment(kind: CommentTarget, id: string, threadId: string, commentId: string): Promise<CommentThread> {
    return this.call<CommentThread>('DELETE', `${base(kind, id)}/comment-threads/${seg(threadId)}/comments/${seg(commentId)}`);
  }

  async resolve(kind: CommentTarget, id: string, threadId: string): Promise<CommentThread> {
    return this.call<CommentThread>('POST', `${base(kind, id)}/comment-threads/${seg(threadId)}:resolve`);
  }

  async reopen(kind: CommentTarget, id: string, threadId: string): Promise<CommentThread> {
    return this.call<CommentThread>('POST', `${base(kind, id)}/comment-threads/${seg(threadId)}:reopen`);
  }
}

/** `w.presence`: Who has the query or notebook open now. `heartbeat` is present for 45 seconds. */
export class PresenceService extends Service {
  async list(kind: CommentTarget, id: string): Promise<PresenceList> {
    return this.call<PresenceList>('GET', `${base(kind, id)}/presence`);
  }

  async heartbeat(kind: CommentTarget, id: string): Promise<PresenceList> {
    return this.call<PresenceList>('POST', `${base(kind, id)}/presence`);
  }
}
