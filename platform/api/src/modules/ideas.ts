// DAT-248 (E6-20): Ideas Portal of workspace, such as the reference ideas portal (Help › Feedback; Settings › Advanced turns on and off).
// Who is from workspace sends ideas and votes (one vote per person); only the workspace administrator changes the state. With the
// ideasPortal option off, all routes refuse with 403. The final three states close the vote.
import { randomUUID } from 'node:crypto';
import { Refusal, isValid, digest } from '@datacube/contracts-ts';
import type { Idea, IdeaPage, IdeaRequest, IdeaUpdate } from '@datacube/contracts-ts';
import { assertIdempotencyKey, beginIdempotent, finishIdempotent } from '@datacube/catalog';
import { record, NO_POLICY } from '@datacube/audit';
import { workspaceAdminIdentity, workspacePrincipalEmail } from '@datacube/identity';
import { workspaceOption } from '@datacube/settings';
import type { TenantSession } from '@datacube/db';
import type { ApiModule } from '../module.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';
import type { IdentityScope } from '../auth.ts';

export const closedIdeaStates: ReadonlySet<string> = new Set(['shipped', 'will_not_implement', 'already_exists']);
const sorts = { trending: 'recent_votes DESC, votes DESC, i.created_at DESC, i.idea_id DESC', popular: 'votes DESC, i.created_at DESC, i.idea_id DESC', recent: 'i.created_at DESC, i.idea_id DESC' } as const;
type Sort = keyof typeof sorts;
type Row = { idea_id: string; title: string; description: string; state: Idea['state']; created_by: string; created_at: Date; updated_at: Date; state_changed_at: Date | null; revision: number; votes: number; recent_votes: number; voted: boolean };

const select = `SELECT i.idea_id, i.title, i.description, i.state, i.created_by, i.created_at, i.updated_at, i.state_changed_at, i.revision,
  (SELECT count(*) FROM fundacao.idea_votes v WHERE v.tenant_id=i.tenant_id AND v.workspace_id=i.workspace_id AND v.idea_id=i.idea_id)::int AS votes,
  (SELECT count(*) FROM fundacao.idea_votes v WHERE v.tenant_id=i.tenant_id AND v.workspace_id=i.workspace_id AND v.idea_id=i.idea_id AND v.created_at > clock_timestamp() - interval '30 days')::int AS recent_votes,
  EXISTS (SELECT 1 FROM fundacao.idea_votes v WHERE v.tenant_id=i.tenant_id AND v.workspace_id=i.workspace_id AND v.idea_id=i.idea_id AND v.subject_id=$3) AS voted
  FROM fundacao.ideas i WHERE i.tenant_id=$1 AND i.workspace_id=$2`;

/** List cursor: the position in the order requested (voting orders change over time, so there is no stable key). */
function encodeCursor(sort: Sort, offset: number): string { return Buffer.from(`ideas:${sort}:${offset}`).toString('base64url'); }
function decodeCursor(raw: string, sort: Sort): number {
  const match = /^ideas:(trending|popular|recent):([0-9]{1,6})$/.exec(Buffer.from(raw, 'base64url').toString('utf8'));
  if (!match || match[1] !== sort) throw new Refusal(400, 'invalid_schema', [{ field: 'cursor', reason: 'invalid' }]);
  return Number(match[2]);
}

function revisionFrom(header: unknown): number {
  if (typeof header !== 'string') throw new Refusal(400, 'invalid_schema', [{ field: 'if-match', reason: 'required' }]);
  const match = /^"([1-9][0-9]{0,8})"$/.exec(header);
  if (!match) throw new Refusal(400, 'invalid_schema', [{ field: 'if-match', reason: 'invalid' }]);
  return Number(match[1]);
}

/** Off Portal: the refusal returns as value (the route launches after transaction), for auditing denial to be recorded. */
async function portalClosed(scope: IdentityScope, requestId: string, operation: string, id: string): Promise<Refusal | null> {
  const { session, identity } = scope;
  if (await workspaceOption(session, identity.principal.workspaceId, 'ideasPortal')) return null;
  await record(session, { principal: identity.principal, operation, resource: { kind: 'idea', id }, decision: 'denied', policyVersion: NO_POLICY, requestId, payload: { reason: 'ideas_portal_disabled' } });
  return new Refusal(403, 'forbidden', [{ field: 'ideasPortal', reason: 'denied' }]);
}
const settle = <T>(value: T | Refusal): T => { if (value instanceof Refusal) throw value; return value; };

/** Send and vote is the person of workspace acting for themselves (without delegation or service account). */
function assertPerson(scope: IdentityScope): void {
  const p = scope.identity.principal;
  if (p.subjectKind !== 'human' || scope.identity.delegate || p.delegatedSubjectId) throw new Refusal(403, 'forbidden');
}

async function shape(session: TenantSession, ws: string, rows: Row[], admin: boolean): Promise<Idea[]> {
  const names = new Map<string, string | null>();
  for (const row of rows) if (!names.has(row.created_by)) names.set(row.created_by, await workspacePrincipalEmail(session, ws, row.created_by));
  return rows.map(row => ({ id: row.idea_id, title: row.title, description: row.description, state: row.state, votes: row.votes, voted: row.voted, createdBy: row.created_by,
    createdByName: names.get(row.created_by) ?? null, createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString(),
    stateChangedAt: row.state_changed_at?.toISOString() ?? null, revision: row.revision, canChangeState: admin }));
}

async function loadIdea(scope: IdentityScope, id: string, lock = false): Promise<Row> {
  const { session, identity } = scope, p = identity.principal;
  if (lock) await session.query('SELECT 1 FROM fundacao.ideas WHERE tenant_id=$1 AND workspace_id=$2 AND idea_id=$3 FOR UPDATE', [session.tenantId, p.workspaceId, id]);
  const row = (await session.query<Row>(`${select} AND i.idea_id=$4`, [session.tenantId, p.workspaceId, p.subjectId, id])).rows[0];
  if (!row) throw new Refusal(404, 'not_found');
  return row;
}

async function isAdmin(scope: IdentityScope): Promise<boolean> {
  return (await workspaceAdminIdentity(scope.session, scope.identity, scope.identity.principal.workspaceId)) !== null;
}

const ideas: ApiModule = {
  name: 'ideas',
  register(app, context) {
    const auth = { onRequest: authenticate(context) };
    const idParams = { type: 'object', required: ['id'], properties: { id: { type: 'string', minLength: 1, maxLength: 128 } } };

    app.get<{ Querystring: { limit?: string; cursor?: string; sort?: Sort; state?: Idea['state']; mine?: 'ideas' | 'votes'; q?: string } }>('/v1/ideas', { ...auth, schema: { querystring: {
      type: 'object', additionalProperties: false, properties: {
        limit: { type: 'string', pattern: '^[0-9]{1,3}$' }, cursor: { type: 'string', minLength: 1, maxLength: 512 },
        sort: { type: 'string', enum: Object.keys(sorts) }, state: { type: 'string', enum: ['needs_review', 'future_consideration', 'planned', 'shipped', 'will_not_implement', 'already_exists'] },
        mine: { type: 'string', enum: ['ideas', 'votes'] }, q: { type: 'string', maxLength: 200 },
      } } } }, async (request, reply) => {
      const sort: Sort = request.query.sort ?? 'trending';
      const limit = request.query.limit === undefined ? 50 : Number(request.query.limit);
      if (limit < 1 || limit > 100) throw new Refusal(400, 'invalid_schema', [{ field: 'limit', reason: 'invalid' }]);
      const offset = request.query.cursor === undefined ? 0 : decodeCursor(request.query.cursor, sort);
      const result = await withIdentity(context, request, sessionRequirement, async scope => {
        const { session, identity } = scope, p = identity.principal;
        const closed = await portalClosed(scope, request.id, 'ideas.read', p.workspaceId);
        if (closed) return closed;
        const q = request.query.q?.trim() || null;
        const rows = (await session.query<Row>(`${select}
          AND ($4::text IS NULL OR i.state=$4)
          AND ($5::text IS NULL OR ($5='ideas' AND i.created_by=$3) OR ($5='votes' AND EXISTS (SELECT 1 FROM fundacao.idea_votes v WHERE v.tenant_id=i.tenant_id AND v.workspace_id=i.workspace_id AND v.idea_id=i.idea_id AND v.subject_id=$3)))
          AND ($6::text IS NULL OR strpos(lower(i.title || ' ' || i.description), lower($6)) > 0)
          ORDER BY ${sorts[sort]} LIMIT $7 OFFSET $8`,
          [session.tenantId, p.workspaceId, p.subjectId, request.query.state ?? null, request.query.mine ?? null, q, limit + 1, offset])).rows;
        const page = rows.slice(0, limit);
        return { items: await shape(session, p.workspaceId, page, await isAdmin(scope)), nextCursor: rows.length > limit ? encodeCursor(sort, offset + limit) : null } satisfies IdeaPage;
      }).then(settle);
      return reply.header('cache-control', 'no-store').send(result);
    });

    app.post('/v1/ideas', auth, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      if (!isValid('IdeaRequest', request.body)) throw new Refusal(400, 'invalid_schema');
      const input = request.body as IdeaRequest;
      const title = input.title.trim(), description = (input.description ?? '').trim();
      if (title.length < 3) throw new Refusal(400, 'invalid_schema', [{ field: 'title', reason: 'invalid' }]);
      const result = await withIdentity(context, request, sessionRequirement, async scope => {
        const { session, identity } = scope, p = identity.principal;
        const closed = await portalClosed(scope, request.id, 'ideas.create', p.workspaceId);
        if (closed) return closed;
        assertPerson(scope);
        const operation = `ideas.create.${p.workspaceId}`, hash = digest({ title, description });
        const receipt = await beginIdempotent<Idea>(session, p.subjectId, operation, key, hash);
        if (receipt.replay) return receipt.replay;
        const id = randomUUID();
        await session.query('INSERT INTO fundacao.ideas (tenant_id,workspace_id,idea_id,title,description,created_by) VALUES ($1,$2,$3,$4,$5,$6)',
          [session.tenantId, p.workspaceId, id, title, description, p.subjectId]);
        await record(session, { principal: p, operation: 'ideas.create', resource: { kind: 'idea', id }, decision: 'allowed', policyVersion: NO_POLICY, requestId: request.id, payload: {} });
        const [idea] = await shape(session, p.workspaceId, [await loadIdea(scope, id)], await isAdmin(scope));
        await finishIdempotent(session, p.subjectId, operation, key, hash, idea!);
        return idea!;
      }).then(settle);
      return reply.code(201).header('etag', `"${result.revision}"`).header('cache-control', 'no-store').send(result);
    });

    app.get<{ Params: { id: string } }>('/v1/ideas/:id', { ...auth, schema: { params: idParams } }, async (request, reply) => {
      const result = await withIdentity(context, request, sessionRequirement, async scope => {
        const closed = await portalClosed(scope, request.id, 'ideas.read', request.params.id);
        if (closed) return closed;
        const [idea] = await shape(scope.session, scope.identity.principal.workspaceId, [await loadIdea(scope, request.params.id)], await isAdmin(scope));
        return idea!;
      }).then(settle);
      return reply.header('etag', `"${result.revision}"`).header('cache-control', 'no-store').send(result);
    });

    app.patch<{ Params: { id: string } }>('/v1/ideas/:id', { ...auth, schema: { params: idParams } }, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const expected = revisionFrom(request.headers['if-match']);
      if (!isValid('IdeaUpdate', request.body)) throw new Refusal(400, 'invalid_schema');
      const input = request.body as IdeaUpdate;
      const result = await withIdentity(context, request, sessionRequirement, async scope => {
        const { session, identity } = scope, p = identity.principal, id = request.params.id;
        const closed = await portalClosed(scope, request.id, 'ideas.state', id);
        if (closed) return closed;
        const admin = await workspaceAdminIdentity(session, identity, p.workspaceId);
        if (!admin) {
          await record(session, { principal: p, operation: 'ideas.state', resource: { kind: 'idea', id }, decision: 'denied', policyVersion: NO_POLICY, requestId: request.id, payload: { reason: 'not_workspace_admin' } });
          return new Refusal(403, 'forbidden');
        }
        const operation = `ideas.state.${p.workspaceId}.${id}`, hash = digest({ state: input.state, expected });
        const receipt = await beginIdempotent<Idea>(session, p.subjectId, operation, key, hash);
        if (receipt.replay) return receipt.replay;
        const current = await loadIdea(scope, id, true);
        if (current.revision !== expected) throw new Refusal(409, 'revision_conflict');
        await session.query(`UPDATE fundacao.ideas SET state=$4, state_changed_by=$5, state_changed_at=clock_timestamp(), updated_at=clock_timestamp(), revision=revision+1
          WHERE tenant_id=$1 AND workspace_id=$2 AND idea_id=$3`, [session.tenantId, p.workspaceId, id, input.state, p.subjectId]);
        await record(session, { principal: admin.principal, operation: 'ideas.state', resource: { kind: 'idea', id }, decision: 'allowed', policyVersion: NO_POLICY, requestId: request.id, payload: { from: current.state, to: input.state } });
        const [idea] = await shape(session, p.workspaceId, [await loadIdea(scope, id)], true);
        await finishIdempotent(session, p.subjectId, operation, key, hash, idea!);
        return idea!;
      }).then(settle);
      return reply.header('etag', `"${result.revision}"`).header('cache-control', 'no-store').send(result);
    });

    const vote = (up: boolean) => async (request: { id: string; params: { id: string }; body?: unknown }, scope: IdentityScope): Promise<Idea | Refusal> => {
      const { session, identity } = scope, p = identity.principal, id = request.params.id;
      const closed = await portalClosed(scope, request.id, up ? 'ideas.vote' : 'ideas.unvote', id);
      if (closed) return closed;
      assertPerson(scope);
      const current = await loadIdea(scope, id, true);
      if (closedIdeaStates.has(current.state)) throw new Refusal(409, 'invalid_transition', [{ field: 'state', reason: 'conflict' }]);
      const changed = up
        ? (await session.query('INSERT INTO fundacao.idea_votes (tenant_id,workspace_id,idea_id,subject_id) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [session.tenantId, p.workspaceId, id, p.subjectId])).rowCount
        : (await session.query('DELETE FROM fundacao.idea_votes WHERE tenant_id=$1 AND workspace_id=$2 AND idea_id=$3 AND subject_id=$4', [session.tenantId, p.workspaceId, id, p.subjectId])).rowCount;
      if (changed) await record(session, { principal: p, operation: up ? 'ideas.vote' : 'ideas.unvote', resource: { kind: 'idea', id }, decision: 'allowed', policyVersion: NO_POLICY, requestId: request.id, payload: {} });
      const [idea] = await shape(session, p.workspaceId, [await loadIdea(scope, id)], await isAdmin(scope));
      return idea!;
    };
    app.put<{ Params: { id: string } }>('/v1/ideas/:id/vote', { ...auth, schema: { params: idParams } }, async (request, reply) => {
      if (!isValid('IdeaVoteCommand', request.body ?? {})) throw new Refusal(400, 'invalid_schema');
      const result = await withIdentity(context, request, sessionRequirement, scope => vote(true)(request, scope)).then(settle);
      return reply.header('cache-control', 'no-store').send(result);
    });
    app.delete<{ Params: { id: string } }>('/v1/ideas/:id/vote', { ...auth, schema: { params: idParams } }, async (request, reply) => {
      const result = await withIdentity(context, request, sessionRequirement, scope => vote(false)(request, scope)).then(settle);
      return reply.header('cache-control', 'no-store').send(result);
    });
  },
};
export default ideas;
