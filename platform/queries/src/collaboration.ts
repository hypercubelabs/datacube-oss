import type {OntologyService} from '@datacube/ontology';
// Collaboration in queries and notebooks (DAT-93): comments on threads and presence per beat. Single piece per kind (query?notebook) and resourceId.
// Anyone who reads the resource (`read` foundation policy, same as /v1/permissions) comments and sees the threads; without `read`, or with the resource in the trash, everything answers
// 404 and no thread leaks. Edit comment is only from the author; delete is from the author or who has management (`grant` operation) and it is logical (the text stays, the API returns null).
// Refuse policy back as Denied: the route launches after commit, for the trail of denial to survive. All writing records audit in the same transaction.
import { randomUUID } from 'node:crypto';
import type { TenantSession } from '@datacube/db';
import { record } from '@datacube/audit';
import type { createFilesService } from '@datacube/catalog';
import { Denied, assetTrashInfo, beginIdempotent, finishIdempotent, hidden } from '@datacube/catalog';
import { Refusal, digest, isValid } from '@datacube/contracts-ts';
import type { Comment, CommentCounts, CommentThread, CommentThreadPage, PresenceCursor, PresenceList, ResourceRef } from '@datacube/contracts-ts';
import type { ResolvedIdentity } from '@datacube/identity';
import { currentPolicyVersion, decide, decideAndAudit } from '@datacube/policy';
import type { DecideOptions } from '@datacube/policy';
import { signCursor, verifyCursor } from '@datacube/search';
import { isInternalQuery, isPrivateQuery } from './model.ts';

export type CollaborationKind = 'query' | 'notebook' | 'object' | 'alert' | 'file';
/** Alerts owner port (DAT-277, ALR-17): Anyone who reads the alert comments; manage deletes someone else's comment. Injected to not create circular dependency. */
export interface AlertComments { readable(s: TenantSession, i: ResolvedIdentity, id: string, ctx: CollaborationContext): Promise<boolean>; manage(s: TenantSession, i: ResolvedIdentity, id: string, ctx: CollaborationContext): Promise<boolean> }
export interface CollaborationContext { requestId: string; traceId?: string }
export interface CollaborationOptions { policy: DecideOptions; cursorKey: Uint8Array; now?: () => Date; ontology?: Pick<OntologyService,'getObject'|'objectCommentManage'>; alerts?: AlertComments; files?: Pick<ReturnType<typeof createFilesService>, 'commentRevision'> }
export interface ThreadListQuery { state?: 'open' | 'resolved'; cursor?: string; limit?: number }

/** Window where a heartbeat counts as "it's open." */
export const presenceTtlSeconds = 45;
const maxCommentsPerThread = 200;
const maxThreadsPerResource = 1000;
// eslint-disable-next-line no-control-regex
const controlChars = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

interface ThreadRow { thread_id: string; kind: CollaborationKind; resource_id: string; anchor: CommentThread['anchor']; state: 'open' | 'resolved'; resolved_by: string | null; resolved_at: Date | null; created_by: string; created_at: Date }
interface CommentRow { comment_id: string; thread_id: string; author_id: string; body: string; created_at: Date; edited_at: Date | null; deleted_at: Date | null }
const threadColumns = 'thread_id, kind, resource_id, anchor, state, resolved_by, resolved_at, created_by, created_at';
const commentColumns = 'comment_id, thread_id, author_id, body, created_at, edited_at, deleted_at';
const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);
const invalid = (field: string): Refusal => new Refusal(400, 'invalid_schema', [{ field, reason: 'invalid' }]);

function cleanText(request: unknown, schema: 'CommentRequest' | 'CommentThreadRequest' | 'FileCommentThreadRequest'): { text: string; anchor: CommentThread['anchor'] } {
  if (!isValid(schema, request)) throw invalid('body');
  const body = request as { text: string; anchor?: NonNullable<CommentThread['anchor']> };
  const text = body.text.replace(/\r\n/g, '\n');
  if (!text.trim() || controlChars.test(text)) throw invalid('body.text');
  const anchor = body.anchor ?? null;
  if (anchor && anchor.startOffset !== undefined && anchor.endOffset !== undefined && anchor.endOffset < anchor.startOffset) throw invalid('body.anchor');
  return { text, anchor };
}

export function createCollaborationService(options: CollaborationOptions) {
  const { policy, cursorKey } = options;
  if (cursorKey.length < 32) throw new RangeError('Invalid cursorKey');
  const now = options.now ?? (() => new Date());
  const scope = (s: TenantSession, i: ResolvedIdentity) => [s.tenantId, i.principal.workspaceId] as const;
  const resourceRef = (s: TenantSession, i: ResolvedIdentity, kind: CollaborationKind, id: string): ResourceRef => ({ tenantId: s.tenantId, workspaceId: i.principal.workspaceId, kind, id, version: 'current' });
  const auditCtx = (c: CollaborationContext) => c.traceId ? { requestId: c.requestId, traceId: c.traceId } : { requestId: c.requestId };

  /** The feature exists, is outside the trash and is visible as common consulta/notebook (internal or private Tess consultation never gets comment). */
  async function exists(s: TenantSession, i: ResolvedIdentity, kind: CollaborationKind, id: string): Promise<boolean> {
    const [t, w] = scope(s, i);
    if (kind === 'query') {
      if (isInternalQuery(id) || isPrivateQuery(id)) return false;
      if (!(await s.query('SELECT 1 FROM transformacao.queries WHERE tenant_id=$1 AND workspace_id=$2 AND query_id=$3 LIMIT 1', [t, w, id])).rows[0]) return false;
    } else if (!(await s.query('SELECT 1 FROM transformacao.notebooks WHERE tenant_id=$1 AND workspace_id=$2 AND notebook_id=$3', [t, w, id])).rows[0]) return false;
    return (await assetTrashInfo(s, w, id)).state === 'none';
  }
  /** `read` in the feature: it is what commenting, seeing threads and crashing presence require. Unexistent and denied respond equal (404). */
  async function authorize(s: TenantSession, i: ResolvedIdentity, kind: CollaborationKind, id: string, operation: string, ctx: CollaborationContext, audited = true): Promise<Denied | null> {
    if (kind === 'file') {
      const revision = await options.files?.commentRevision(s, i, id, ctx);
      return typeof revision === 'number' ? null : hidden();
    }
    if(kind==='alert')return options.alerts&&await options.alerts.readable(s,i,id,ctx)?null:hidden();
    if(kind==='object'){
      if(!options.ontology)return hidden();
      const found=await options.ontology.getObject(s,i,id,ctx);
      return found instanceof Denied||found.state==='tombstone'||found.state==='inconsistent'?hidden():null;
    }
    if (!(await exists(s, i, kind, id))) return hidden();
    const check = { resource: resourceRef(s, i, kind, id), operation, purpose: i.principal.purpose };
    const decision = audited ? (await decideAndAudit(s, i, check, auditCtx(ctx), policy)).decision : await decide(s, i, check, policy);
    return decision.allow ? null : hidden();
  }
  async function audit(s: TenantSession, i: ResolvedIdentity, operation: string, kind: CollaborationKind, id: string, ctx: CollaborationContext, payload: Record<string, unknown>) {
    await record(s, {
      principal: i.principal, operation, resource: { kind, id }, decision: 'allowed', policyVersion: await currentPolicyVersion(s, i.principal.workspaceId, policy.versionKey),
      requestId: ctx.requestId, ...(ctx.traceId ? { traceId: ctx.traceId } : {}), payload,
    });
  }
  const toComment = (r: CommentRow): Comment => ({ id: r.comment_id, threadId: r.thread_id, authorSubjectId: r.author_id, text: r.deleted_at ? null : r.body, createdAt: r.created_at.toISOString(), editedAt: iso(r.edited_at), deletedAt: iso(r.deleted_at) });
  async function hydrate(s: TenantSession, i: ResolvedIdentity, rows: ThreadRow[]): Promise<CommentThread[]> {
    if (!rows.length) return [];
    const [t, w] = scope(s, i);
    const comments = (await s.query<CommentRow>(`SELECT ${commentColumns} FROM transformacao.comments WHERE tenant_id=$1 AND workspace_id=$2 AND thread_id = ANY($3::text[]) ORDER BY created_at, comment_id`, [t, w, rows.map(r => r.thread_id)])).rows;
    return rows.map(r => ({
      id: r.thread_id, kind: r.kind, resourceId: r.resource_id, anchor: r.anchor ?? null, state: r.state, resolvedBy: r.resolved_by, resolvedAt: iso(r.resolved_at),
      createdBy: r.created_by, createdAt: r.created_at.toISOString(), comments: comments.filter(c => c.thread_id === r.thread_id).map(toComment),
    }));
  }
  async function loadRow(s: TenantSession, i: ResolvedIdentity, kind: CollaborationKind, id: string, threadId: string, lock = false): Promise<ThreadRow | null> {
    const [t, w] = scope(s, i);
    return (await s.query<ThreadRow>(`SELECT ${threadColumns} FROM transformacao.comment_threads WHERE tenant_id=$1 AND workspace_id=$2 AND thread_id=$3 AND kind=$4 AND resource_id=$5${lock ? ' FOR UPDATE' : ''}`, [t, w, threadId, kind, id])).rows[0] ?? null;
  }
  async function thread(s: TenantSession, i: ResolvedIdentity, kind: CollaborationKind, id: string, threadId: string): Promise<CommentThread> {
    return (await hydrate(s, i, [(await loadRow(s, i, kind, id, threadId))!]))[0]!;
  }
  async function loadComment(s: TenantSession, i: ResolvedIdentity, threadId: string, commentId: string): Promise<CommentRow | null> {
    const [t, w] = scope(s, i);
    return (await s.query<CommentRow>(`SELECT ${commentColumns} FROM transformacao.comments WHERE tenant_id=$1 AND workspace_id=$2 AND thread_id=$3 AND comment_id=$4 FOR UPDATE`, [t, w, threadId, commentId])).rows[0] ?? null;
  }
  async function insertComment(s: TenantSession, i: ResolvedIdentity, threadId: string, text: string): Promise<string> {
    const [t, w] = scope(s, i);
    const commentId = randomUUID();
    await s.query('INSERT INTO transformacao.comments (tenant_id, workspace_id, comment_id, thread_id, author_id, body) VALUES ($1,$2,$3,$4,$5,$6)', [t, w, commentId, threadId, i.principal.subjectId, text]);
    return commentId;
  }
  async function counts(s: TenantSession, i: ResolvedIdentity, kind: CollaborationKind, id: string): Promise<CommentCounts> {
    const [t, w] = scope(s, i);
    const rows = (await s.query<{ state: string; n: string }>('SELECT state, count(*) AS n FROM transformacao.comment_threads WHERE tenant_id=$1 AND workspace_id=$2 AND kind=$3 AND resource_id=$4 GROUP BY state', [t, w, kind, id])).rows;
    const of = (state: string) => Number(rows.find(r => r.state === state)?.n ?? 0);
    return { open: of('open'), resolved: of('resolved') };
  }
  async function pagination(s: TenantSession, i: ResolvedIdentity, name: string, query: ThreadListQuery) {
    const limit = query.limit ?? 20;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw invalid('limit');
    const binding = { t: s.tenantId, w: i.principal.workspaceId, s: i.principal.subjectId, d: i.principal.delegatedSubjectId ?? null, purpose: i.principal.purpose, p: await currentPolicyVersion(s, i.principal.workspaceId, policy.versionKey), f: `comments:${name}`, l: String(limit) };
    const offset = query.cursor ? verifyCursor(cursorKey, 'workspace-cursor', query.cursor, binding, now().getTime(), { staleKeys: ['p'] }) : 0;
    return { limit, offset, next: (n: number) => signCursor(cursorKey, 'workspace-cursor', binding, n, now().getTime() + 600000) };
  }
  /** Who can delete the comment of another person: manage (`grant` operation), audited. */
  async function canManage(s: TenantSession, i: ResolvedIdentity, kind: CollaborationKind, id: string, ctx: CollaborationContext): Promise<boolean> {
    if(kind==='object')return options.ontology?.objectCommentManage(s,i,id,ctx)??false;
    if(kind==='alert')return options.alerts?.manage(s,i,id,ctx)??false;
    const { decision } = await decideAndAudit(s, i, { resource: resourceRef(s, i, kind, id), operation: 'grant', purpose: i.principal.purpose }, auditCtx(ctx), policy);
    return decision.allow;
  }
  async function presence(s: TenantSession, i: ResolvedIdentity, kind: CollaborationKind, id: string): Promise<PresenceList> {
    const [t, w] = scope(s, i);
    const rows = (await s.query<{ subject_id: string; session_id: string; last_seen_at: Date; cursor: PresenceCursor | null }>(
      'SELECT subject_id, session_id, last_seen_at, cursor FROM transformacao.resource_presence WHERE tenant_id=$1 AND workspace_id=$2 AND kind=$3 AND resource_id=$4 AND last_seen_at >= clock_timestamp() - make_interval(secs => $5) ORDER BY subject_id, session_id LIMIT 200',
      [t, w, kind, id, presenceTtlSeconds])).rows;
    return { items: rows.map(r => ({ subjectId: r.subject_id, lastSeenAt: r.last_seen_at.toISOString(), cursor: r.cursor ?? null, ...(r.session_id ? { sessionId: r.session_id } : {}) })), expiresInSeconds: presenceTtlSeconds };
  }

  return {
    async listThreads(s: TenantSession, i: ResolvedIdentity, kind: CollaborationKind, id: string, query: ThreadListQuery, ctx: CollaborationContext): Promise<CommentThreadPage | Denied> {
      const denied = await authorize(s, i, kind, id, 'read', ctx); if (denied) return denied;
      if (query.state !== undefined && query.state !== 'open' && query.state !== 'resolved') throw invalid('state');
      const p = await pagination(s, i, `${kind}:${id}:${query.state ?? 'all'}`, query);
      const [t, w] = scope(s, i);
      const rows = (await s.query<ThreadRow>(
        `SELECT ${threadColumns} FROM transformacao.comment_threads WHERE tenant_id=$1 AND workspace_id=$2 AND kind=$3 AND resource_id=$4 AND ($5::text IS NULL OR state=$5) ORDER BY created_at, thread_id LIMIT $6 OFFSET $7`,
        [t, w, kind, id, query.state ?? null, p.limit + 1, p.offset])).rows;
      const items = await hydrate(s, i, rows.slice(0, p.limit));
      // DAT-248 (OBJ-07): In the object, the screen only shows "Delete" in the comment of another person to whom it manages the type. The conference
      // (audited) only happens when the page has comments from someone else not yet deleted.
      const others = kind === 'object' && items.some(t => t.comments.some(c => c.text !== null && c.authorSubjectId !== i.principal.subjectId));
      return { items, nextCursor: rows.length > p.limit ? p.next(p.offset + p.limit) : null, counts: await counts(s, i, kind, id), ...(kind === 'object' ? { canModerate: others ? await canManage(s, i, kind, id, ctx) : false } : {}) };
    },
    async getThread(s: TenantSession, i: ResolvedIdentity, kind: CollaborationKind, id: string, threadId: string, ctx: CollaborationContext): Promise<CommentThread | Denied> {
      const denied = await authorize(s, i, kind, id, 'read', ctx); if (denied) return denied;
      return await loadRow(s, i, kind, id, threadId) ? thread(s, i, kind, id, threadId) : hidden();
    },
    async createThread(s: TenantSession, i: ResolvedIdentity, kind: CollaborationKind, id: string, request: unknown, key: string, ctx: CollaborationContext): Promise<CommentThread | Denied> {
      const { text, anchor } = cleanText(request, kind === 'file' ? 'FileCommentThreadRequest' : 'CommentThreadRequest');
      if(kind==='object'&&anchor!==null)throw invalid('body.anchor');
      const access = kind === 'file'
        ? await options.files?.commentRevision(s, i, id, ctx, true) ?? hidden()
        : await authorize(s, i, kind, id, 'read', ctx);
      if (access instanceof Denied) return access;
      const hash = digest({ w: i.principal.workspaceId, kind, id, text, anchor });
      const previous = await beginIdempotent<CommentThread>(s, i.principal.subjectId, 'comments.thread', key, hash);
      if (previous.replay) return kind === 'object' || kind === 'file' ? (await loadRow(s,i,kind,id,previous.replay.id) ? thread(s,i,kind,id,previous.replay.id) : hidden()) : previous.replay;
      if (typeof access === 'number' && access !== anchor?.version) throw new Refusal(409, 'revision_conflict', [{ field: 'anchor.version', reason: 'conflict' }]);
      const [t, w] = scope(s, i);
      if (Number((await s.query<{ n: string }>('SELECT count(*) AS n FROM transformacao.comment_threads WHERE tenant_id=$1 AND workspace_id=$2 AND kind=$3 AND resource_id=$4', [t, w, kind, id])).rows[0]!.n) >= maxThreadsPerResource) throw new Refusal(409, 'invalid_transition', [{ field: 'comment-threads', reason: 'conflict' }]);
      const threadId = randomUUID();
      await s.query('INSERT INTO transformacao.comment_threads (tenant_id, workspace_id, thread_id, kind, resource_id, anchor, created_by) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7)', [t, w, threadId, kind, id, anchor ? JSON.stringify(anchor) : null, i.principal.subjectId]);
      const commentId = await insertComment(s, i, threadId, text);
      await audit(s, i, 'comment.created', kind, id, ctx, { threadId, commentId, length: text.length, anchored: anchor !== null });
      const created = await thread(s, i, kind, id, threadId);
      await finishIdempotent(s, i.principal.subjectId, 'comments.thread', key, hash, created);
      return created;
    },
    async reply(s: TenantSession, i: ResolvedIdentity, kind: CollaborationKind, id: string, threadId: string, request: unknown, key: string, ctx: CollaborationContext): Promise<CommentThread | Denied> {
      const { text } = cleanText(request, 'CommentRequest');
      const denied = await authorize(s, i, kind, id, 'read', ctx); if (denied) return denied;
      const hash = digest({ w: i.principal.workspaceId, kind, id, threadId, text });
      const previous = await beginIdempotent<CommentThread>(s, i.principal.subjectId, 'comments.reply', key, hash);
      if (previous.replay) return kind === 'object' || kind === 'file' ? (await loadRow(s,i,kind,id,previous.replay.id) ? thread(s,i,kind,id,previous.replay.id) : hidden()) : previous.replay;
      const row = await loadRow(s, i, kind, id, threadId, true); if (!row) return hidden();
      const [t, w] = scope(s, i);
      if (Number((await s.query<{ n: string }>('SELECT count(*) AS n FROM transformacao.comments WHERE tenant_id=$1 AND workspace_id=$2 AND thread_id=$3', [t, w, threadId])).rows[0]!.n) >= maxCommentsPerThread) throw new Refusal(409, 'invalid_transition', [{ field: 'comments', reason: 'conflict' }]);
      const commentId = await insertComment(s, i, threadId, text);
      await audit(s, i, 'comment.created', kind, id, ctx, { threadId, commentId, length: text.length, reply: true });
      // Reply to a solved thread the reopen (behavior of interface replica; to be confirmed in reference, DAT-138).
      if (row.state === 'resolved') {
        await s.query("UPDATE transformacao.comment_threads SET state='open', resolved_by=NULL, resolved_at=NULL WHERE tenant_id=$1 AND workspace_id=$2 AND thread_id=$3", [t, w, threadId]);
        await audit(s, i, 'comment.reopened', kind, id, ctx, { threadId, byReply: true });
      }
      const result = await thread(s, i, kind, id, threadId);
      await finishIdempotent(s, i.principal.subjectId, 'comments.reply', key, hash, result);
      return result;
    },
    async edit(s: TenantSession, i: ResolvedIdentity, kind: CollaborationKind, id: string, threadId: string, commentId: string, request: unknown, ctx: CollaborationContext): Promise<CommentThread | Denied> {
      const { text } = cleanText(request, 'CommentRequest');
      const denied = await authorize(s, i, kind, id, 'read', ctx); if (denied) return denied;
      if (!await loadRow(s, i, kind, id, threadId, true)) return hidden();
      const found = await loadComment(s, i, threadId, commentId);
      if (!found || found.deleted_at) return hidden();
      if (found.author_id !== i.principal.subjectId) return new Denied(403, 'forbidden');
      if (found.body !== text) {
        const [t, w] = scope(s, i);
        await s.query('UPDATE transformacao.comments SET body=$5, edited_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND thread_id=$3 AND comment_id=$4', [t, w, threadId, commentId, text]);
        await audit(s, i, 'comment.edited', kind, id, ctx, { threadId, commentId, length: text.length });
      }
      return thread(s, i, kind, id, threadId);
    },
    async remove(s: TenantSession, i: ResolvedIdentity, kind: CollaborationKind, id: string, threadId: string, commentId: string, ctx: CollaborationContext): Promise<CommentThread | Denied> {
      const denied = await authorize(s, i, kind, id, 'read', ctx); if (denied) return denied;
      if (!await loadRow(s, i, kind, id, threadId, true)) return hidden();
      const found = await loadComment(s, i, threadId, commentId);
      if (!found) return hidden();
      if (!found.deleted_at) {
        const own = found.author_id === i.principal.subjectId;
        if (!own && !await canManage(s, i, kind, id, ctx)) return new Denied(403, 'forbidden');
        const [t, w] = scope(s, i);
        await s.query('UPDATE transformacao.comments SET deleted_at=clock_timestamp(), deleted_by=$5 WHERE tenant_id=$1 AND workspace_id=$2 AND thread_id=$3 AND comment_id=$4', [t, w, threadId, commentId, i.principal.subjectId]);
        await audit(s, i, 'comment.deleted', kind, id, ctx, { threadId, commentId, byAuthor: own });
      }
      return thread(s, i, kind, id, threadId);
    },
    async setResolved(s: TenantSession, i: ResolvedIdentity, kind: CollaborationKind, id: string, threadId: string, resolved: boolean, ctx: CollaborationContext): Promise<CommentThread | Denied> {
      const denied = await authorize(s, i, kind, id, 'read', ctx); if (denied) return denied;
      const row = await loadRow(s, i, kind, id, threadId, true); if (!row) return hidden();
      const [t, w] = scope(s, i);
      if ((row.state === 'resolved') !== resolved) {
        if (resolved) await s.query("UPDATE transformacao.comment_threads SET state='resolved', resolved_by=$4, resolved_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND thread_id=$3", [t, w, threadId, i.principal.subjectId]);
        else await s.query("UPDATE transformacao.comment_threads SET state='open', resolved_by=NULL, resolved_at=NULL WHERE tenant_id=$1 AND workspace_id=$2 AND thread_id=$3", [t, w, threadId]);
        await audit(s, i, resolved ? 'comment.resolved' : 'comment.reopened', kind, id, ctx, { threadId });
      }
      return thread(s, i, kind, id, threadId);
    },
    /** Beating: records that the person has the resource open and returns who is (without auditing each beat). */
    async beat(s: TenantSession, i: ResolvedIdentity, kind: CollaborationKind, id: string, ctx: CollaborationContext, request?: unknown): Promise<PresenceList | Denied> {
      if (kind === 'file') return hidden();
      const denied = await authorize(s, i, kind, id, 'read', ctx, false); if (denied) return denied;
      // Optional body: Only the cursor; those who do not send cursor delete the previous one (the cursor disappears when the person leaves the editor).
      const body = request === undefined || request === null || (typeof request === 'object' && Object.keys(request).length === 0) ? {} : request;
      if (!isValid('PresenceRequest', body)) throw invalid('body');
      const cursor = (body as { cursor?: PresenceCursor }).cursor ?? null;
      const sessionId = (body as { sessionId?: string }).sessionId ?? '';
      const [t, w] = scope(s, i);
      await s.query(
        `INSERT INTO transformacao.resource_presence (tenant_id, workspace_id, kind, resource_id, subject_id, session_id, last_seen_at, cursor) VALUES ($1,$2,$3,$4,$5,$7,clock_timestamp(),$6::jsonb)
         ON CONFLICT (tenant_id, workspace_id, kind, resource_id, subject_id, session_id) DO UPDATE SET last_seen_at = EXCLUDED.last_seen_at, cursor = EXCLUDED.cursor`, [t, w, kind, id, i.principal.subjectId, cursor === null ? null : JSON.stringify(cursor), sessionId]);
      await s.query('DELETE FROM transformacao.resource_presence WHERE tenant_id=$1 AND workspace_id=$2 AND kind=$3 AND resource_id=$4 AND last_seen_at < clock_timestamp() - make_interval(secs => $5)', [t, w, kind, id, presenceTtlSeconds]);
      return presence(s, i, kind, id);
    },
    async presence(s: TenantSession, i: ResolvedIdentity, kind: CollaborationKind, id: string, ctx: CollaborationContext): Promise<PresenceList | Denied> {
      if (kind === 'file') return hidden();
      const denied = await authorize(s, i, kind, id, 'read', ctx, false); if (denied) return denied;
      return presence(s, i, kind, id);
    },
  };
}
export type CollaborationService = ReturnType<typeof createCollaborationService>;

/** DAT-248 (ONT-05): comment conversations (open or resolved) on objects of a type (guarded by the object id). Platform code: only count comes out. */
export async function objectCommentThreads(s: TenantSession, workspaceId: string, typeId: string): Promise<number> {
  const { rows } = await s.query<{ n: number }>("SELECT count(*)::int AS n FROM transformacao.comment_threads WHERE tenant_id=$1 AND workspace_id=$2 AND kind='object' AND left(resource_id, length($3)) = $3", [s.tenantId, workspaceId, `${typeId}:`]);
  return rows[0]!.n;
}
