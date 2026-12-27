import { beginIdempotent, finishIdempotent } from '@datacube/catalog';
import { Refusal, assertValid, digest, isValid, uid } from '@datacube/contracts-ts';
import type {
  AiSearchEndpoint, AiSearchEndpointCreateRequest, AiSearchEndpointPage, AiSearchEndpointQueryRequest,
  AiSearchEndpointUpdateRequest, SemanticIndex,
} from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { decide, decideAndAudit, publishPolicy } from '@datacube/policy';
import type { DecideOptions } from '@datacube/policy';
import { collectPage, decodeCursor } from '@datacube/runs';
import type { semanticFor } from './semantic-runtime.ts';

const kind = 'ai-search-endpoint';
const columns = 'endpoint_id, name, owner_subject_id, index_ids, revision, created_at, updated_at, deleted_at';
type Context = { requestId: string };
type Indexes = Pick<ReturnType<typeof semanticFor>, 'getIndex' | 'createSearch'>;
type Row = {
  endpoint_id: string;
  name: string;
  owner_subject_id: string;
  index_ids: string[];
  revision: number;
  created_at: Date;
  updated_at: Date;
  deleted_at: Date | null;
};

const scope = (s: TenantSession, i: ResolvedIdentity) => [s.tenantId, i.principal.workspaceId];
const resource = (s: TenantSession, i: ResolvedIdentity, id: string, revision = 1) =>
  ({ tenantId: s.tenantId, workspaceId: i.principal.workspaceId, kind, id, version: String(revision) });
const missing = () => new Refusal(404, 'not_found');
const invalid = (field: string) => new Refusal(400, 'invalid_schema', [{ field, reason: 'invalid' }]);
const unsupported = (field: string) => new Refusal(422, 'capability_unsupported', [{ field, reason: 'unsupported' }]);

export function aiSearchEndpoints(policy: DecideOptions, semantic: Indexes) {
  const check = (s: TenantSession, i: ResolvedIdentity, id: string, revision: number, operation: string) =>
    ({ resource: resource(s, i, id, revision), operation, purpose: i.principal.purpose });

  async function requireAccess(s: TenantSession, i: ResolvedIdentity, id: string, revision: number, operation: string, ctx: Context) {
    const { decision } = await decideAndAudit(s, i, check(s, i, id, revision, operation), ctx, policy);
    if (decision.allow && decision.rowFilterDigest === null) return;
    if (operation === 'read') throw missing();
    throw new Refusal(403, 'forbidden');
  }

  async function find(s: TenantSession, i: ResolvedIdentity, id: string, ctx: Context, lock: '' | 'FOR UPDATE' | 'FOR SHARE' = '') {
    const row = (await s.query<Row>(
      `SELECT ${columns} FROM fundacao.ai_search_endpoints
       WHERE tenant_id=$1 AND workspace_id=$2 AND endpoint_id=$3 ${lock}`, [...scope(s, i), id],
    )).rows[0];
    if (!row) throw missing();
    await requireAccess(s, i, id, row.revision, 'read', ctx);
    return row;
  }

  async function view(s: TenantSession, i: ResolvedIdentity, row: Row, ctx: Context): Promise<AiSearchEndpoint> {
    const indexes: SemanticIndex[] = [];
    for (const id of row.index_ids) {
      try { indexes.push(await semantic.getIndex(s, i, id, ctx)); }
      catch (error) { if (!(error instanceof Refusal && error.status === 404)) throw error; }
    }
    return assertValid<AiSearchEndpoint>('AiSearchEndpoint', {
      ref: resource(s, i, row.endpoint_id, row.revision), name: row.name, endpointType: 'STANDARD',
      ownerSubjectId: row.owner_subject_id, indexes,
      state: indexes.some(index => index.state === 'ready') ? 'online' : indexes.length ? 'unavailable' : 'empty',
      revision: row.revision, createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString(),
    });
  }

  async function get(s: TenantSession, i: ResolvedIdentity, id: string, ctx: Context) {
    const row = await find(s, i, id, ctx);
    if (row.deleted_at) throw missing();
    return view(s, i, row, ctx);
  }

  return {
    get,
    async list(s: TenantSession, i: ResolvedIdentity, options: { limit?: number; cursor?: string }, ctx: Context): Promise<AiSearchEndpointPage> {
      const limit = options.limit ?? 50;
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw invalid('limit');
      const { accepted, next } = await collectPage<Row>(limit, options.cursor === undefined ? null : decodeCursor(options.cursor),
        async (position, size) => (await s.query<Row>(
          `SELECT ${columns} FROM fundacao.ai_search_endpoints
           WHERE tenant_id=$1 AND workspace_id=$2 AND deleted_at IS NULL
             AND ($3::timestamptz IS NULL OR (date_trunc('milliseconds',created_at),endpoint_id) < ($3,$4))
           ORDER BY date_trunc('milliseconds',created_at) DESC,endpoint_id DESC LIMIT $5`,
          [...scope(s, i), position?.createdAt ?? null, position?.id ?? null, size],
        )).rows,
        row => ({ createdAt: row.created_at, id: row.endpoint_id }),
        async row => {
          const decision = await decide(s, i, check(s, i, row.endpoint_id, row.revision, 'read'), policy);
          return decision.allow && decision.rowFilterDigest === null;
        });
      return { items: await Promise.all(accepted.map(row => view(s, i, row, ctx))), nextCursor: next };
    },

    async create(s: TenantSession, i: ResolvedIdentity, input: unknown, key: string, ctx: Context) {
      if (!isValid('AiSearchEndpointCreateRequest', input)) throw invalid('body');
      const body = input as AiSearchEndpointCreateRequest;
      const p = i.principal;
      await requireAccess(s, i, 'collection', 1, 'create', ctx);
      if (body.endpointType !== 'STANDARD') throw unsupported('endpointType');
      if (body.targetQps !== undefined) throw unsupported('targetQps');
      const operation = 'ai-search-endpoint.create';
      const hash = digest({ workspaceId: p.workspaceId, body });
      const prior = await beginIdempotent<{ id: string }>(s, p.subjectId, operation, key, hash);
      if (prior.replay) return get(s, i, prior.replay.id, ctx);
      const id = uid();
      const row = (await s.query<Row>(
        `INSERT INTO fundacao.ai_search_endpoints(tenant_id,workspace_id,endpoint_id,name,owner_subject_id,owner_kind)
         VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING ${columns}`,
        [...scope(s, i), id, body.name, p.subjectId, p.subjectKind],
      )).rows[0];
      if (!row) throw new Refusal(409, 'revision_conflict', [{ field: 'name', reason: 'conflict' }]);
      await publishPolicy(s, { actor: p, requestId: ctx.requestId }, {
        policyId: 'owner-ai-search-' + id, workspaceId: p.workspaceId, subject: { kind: p.subjectKind, id: p.subjectId },
        resource: { kind, id }, operations: ['read', 'write', 'execute', 'delete'],
      });
      await finishIdempotent(s, p.subjectId, operation, key, hash, { id });
      return view(s, i, row, ctx);
    },

    async change(s: TenantSession, i: ResolvedIdentity, id: string, input: unknown, revision: number, key: string, ctx: Context, remove = false) {
      if (!remove && !isValid('AiSearchEndpointUpdateRequest', input)) throw invalid('body');
      const body: AiSearchEndpointUpdateRequest = remove ? {} : input as AiSearchEndpointUpdateRequest;
      const row = await find(s, i, id, ctx, 'FOR UPDATE');
      await requireAccess(s, i, id, row.revision, remove ? 'delete' : 'write', ctx);
      const operation = remove ? 'ai-search-endpoint.delete' : 'ai-search-endpoint.update';
      const hash = digest({ id, revision, workspaceId: i.principal.workspaceId, body });
      const subject = i.principal.subjectId;
      const prior = await beginIdempotent<{ id: string }>(s, subject, operation, key, hash);
      if (prior.replay) return remove ? null : get(s, i, id, ctx);
      if (row.deleted_at) throw missing();
      if (row.revision !== revision) throw new Refusal(409, 'revision_conflict');
      if (remove && row.index_ids.length) throw new Refusal(409, 'invalid_transition', [{ field: 'indexIds', reason: 'conflict' }]);
      if (body.indexIds) for (const indexId of body.indexIds) await semantic.getIndex(s, i, indexId, ctx);
      let updated: Row;
      try {
        updated = (await s.query<Row>(
          `UPDATE fundacao.ai_search_endpoints SET name=$4,index_ids=$5,revision=revision+1,updated_at=clock_timestamp(),
             deleted_at=CASE WHEN $6::boolean THEN clock_timestamp() ELSE NULL END
           WHERE tenant_id=$1 AND workspace_id=$2 AND endpoint_id=$3 RETURNING ${columns}`,
          [...scope(s, i), id, body.name ?? row.name, body.indexIds ?? row.index_ids, remove],
        )).rows[0]!;
      } catch (error) {
        if ((error as { code?: string }).code === '23505')
          throw new Refusal(409, 'revision_conflict', [{ field: 'name', reason: 'conflict' }]);
        throw error;
      }
      await finishIdempotent(s, subject, operation, key, hash, { id });
      return remove ? null : view(s, i, updated, ctx);
    },

    async query(s: TenantSession, i: ResolvedIdentity, id: string, input: unknown, revision: number, key: string, ctx: Context) {
      if (!isValid('AiSearchEndpointQueryRequest', input)) throw invalid('body');
      const body = input as AiSearchEndpointQueryRequest;
      const row = await find(s, i, id, ctx, 'FOR SHARE');
      if (row.deleted_at) throw missing();
      await requireAccess(s, i, id, row.revision, 'execute', ctx);
      if (row.revision !== revision) throw new Refusal(409, 'revision_conflict');
      if (!row.index_ids.includes(body.indexId)) throw missing();
      // The index validates the active generation and the policy of origin. The endpoint only selects the authorized association.
      const keyForEndpoint = 'endpoint-' + digest({ id, key }).slice(7);
      return semantic.createSearch(s, i, { indexIds: [body.indexId], query: body.query, ...(body.limit === undefined ? {} : { limit: body.limit }) }, keyForEndpoint, ctx);
    },
  };
}
