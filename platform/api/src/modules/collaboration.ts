// Collaboration in queries and notebooks (DAT-93): comments, presence by beat and history/restore of the query.
// Files, alerts (DAT-277) and objects use only comments.
//   GET/POST /v1/{queries|notebooks|objects|alerts|files}/{id}/comment-threads (POST requires Idempotency-Key).
//   GET .../comment-threads/{threadId}.
//   POST .../comment-threads/{threadId}/comments replies with Idempotency-Key.
//   PATCH/DELETE .../comment-threads/{threadId}/comments/{commentId} (edit: author only; logical delete:
//   author or manage) POST
//   .../comment-threads/{threadId}:resolve .:reopen POST/GET .../presence (beat; expires in 45 s)
//   GET /v1/queries/{id}/versions, GET /v1/queries/{id}/versions/{version}, POST .../versions/{version}/restore (If-Match, 409 se mudou)
// All route: token checked before body, Main mounted on server, `read` in resource (foundation policy) to each call; without access, 404.
import { createHmac } from 'node:crypto';
import { Refusal } from '@datacube/contracts-ts';
import { assertIdempotencyKey, createFilesService, unwrap } from '@datacube/catalog';
import { createRunsService } from '@datacube/runs';
import { createAlertsService } from '@datacube/alerts';
import type { AlertsService } from '@datacube/alerts';
import { createCollaborationService, createQueriesService } from '@datacube/queries';
import type { CollaborationKind, CollaborationService, QueriesService } from '@datacube/queries';
import type { ApiModule } from '../module.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';

const identifier = '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$';
const idParam = { type: 'string', pattern: identifier } as const;
const params = (...names: string[]) => ({ type: 'object', properties: Object.fromEntries(names.map(n => [n, idParam])), required: names, additionalProperties: false }) as const;
const versionParams = { type: 'object', properties: { id: idParam, version: { type: 'string', pattern: '^[1-9][0-9]{0,9}$' } }, required: ['id', 'version'], additionalProperties: false } as const;
const pageProperties = { cursor: { type: 'string', maxLength: 2048 }, limit: { type: 'string', pattern: '^(?:[1-9][0-9]?|100)$' } } as const;
const etag = (value: number): string => `"${value}"`;
function revisionFrom(header: unknown): number {
  if (typeof header !== 'string') throw new Refusal(400, 'invalid_schema', [{ field: 'if-match', reason: 'required' }]);
  const match = /^"([1-9][0-9]{0,8})"$/.exec(header);
  if (!match) throw new Refusal(400, 'invalid_schema', [{ field: 'if-match', reason: 'invalid' }]);
  return Number(match[1]);
}

type Req = Parameters<typeof withIdentity>[1];
type Work<T> = Parameters<typeof withIdentity<T>>[3];

const collaboration: ApiModule = {
  name: 'collaboration',
  register(app, context) {
    let comments: CollaborationService | undefined;
    let queries: QueriesService | undefined;
    let alertsService: AlertsService | undefined;
    const needAlerts = (): AlertsService => {
      const security = context.security;
      if (!security?.catalog) throw new Refusal(503, 'dependency_unavailable');
      return alertsService ??= context.alerts ?? createAlertsService({ policy: security.policy, catalog: security.catalog, runs: context.runs ?? createRunsService({ policy: security.policy }), queries: needQueries() });
    };
    const needComments = (): CollaborationService => {
      const security = context.security;
      if (!security?.catalog) throw new Refusal(503, 'dependency_unavailable');
      return comments ??= createCollaborationService({ policy: security.policy, cursorKey: createHmac('sha256', security.policy.versionKey).update('datacube/comment-cursors/v1').digest(), ontology:security.ontology, files: createFilesService(security.catalog),
        alerts: { readable: (s, i, id, ctx) => needAlerts().commentReadable(s, i, id, ctx), manage: (s, i, id, ctx) => needAlerts().commentManage(s, i, id, ctx) } });
    };
    const needQueries = (): QueriesService => {
      const security = context.security;
      if (!security?.catalog) throw new Refusal(503, 'dependency_unavailable');
      return queries ??= createQueriesService({ runs: context.runs ?? createRunsService({ policy: security.policy }), catalog: security.catalog, policy: security.policy });
    };
    const run = <T>(request: Req, work: Work<T>) => withIdentity(context, request, sessionRequirement, work);
    const auth = { onRequest: authenticate(context) };
    type P = { id: string; threadId: string; commentId: string };

    for (const [prefix, kind] of [['queries', 'query'], ['notebooks', 'notebook'], ['objects','object'], ['alerts', 'alert'], ['files', 'file']] as Array<[string, CollaborationKind]>) {
      const base = `/v1/${prefix}/:id/comment-threads`;
      const ctx = (request: { id: string }) => ({ requestId: request.id });

      app.get<{ Params: P; Querystring: { state?: 'open' | 'resolved'; cursor?: string; limit?: string } }>(base, {
        ...auth, schema: { params: params('id'), querystring: { type: 'object', properties: { ...pageProperties, state: { type: 'string', enum: ['open', 'resolved'] } }, additionalProperties: false } },
      }, async (request, reply) => {
        const q = request.query;
        const page = unwrap(await run(request, ({ session, identity }) => needComments().listThreads(session, identity, kind, request.params.id, { ...(q.state ? { state: q.state } : {}), ...(q.cursor ? { cursor: q.cursor } : {}), ...(q.limit ? { limit: Number(q.limit) } : {}) }, ctx(request))));
        return reply.header('cache-control', 'no-store').send(page);
      });
      app.post<{ Params: P }>(base, { ...auth, bodyLimit: 16384, schema: { params: params('id') } }, async (request, reply) => {
        const key = assertIdempotencyKey(request.headers['idempotency-key']);
        const created = unwrap(await run(request, ({ session, identity }) => needComments().createThread(session, identity, kind, request.params.id, request.body, key, ctx(request))));
        return reply.code(201).header('location', `/v1/${prefix}/${request.params.id}/comment-threads/${created.id}`).send(created);
      });
      app.get<{ Params: P }>(`${base}/:threadId`, { ...auth, schema: { params: params('id', 'threadId') } }, async (request, reply) =>
        reply.header('cache-control', 'no-store').send(unwrap(await run(request, ({ session, identity }) => needComments().getThread(session, identity, kind, request.params.id, request.params.threadId, ctx(request))))));
      app.post<{ Params: P }>(`${base}/:threadId/comments`, { ...auth, bodyLimit: 16384, schema: { params: params('id', 'threadId') } }, async (request, reply) => {
        const key = assertIdempotencyKey(request.headers['idempotency-key']);
        return reply.code(201).send(unwrap(await run(request, ({ session, identity }) => needComments().reply(session, identity, kind, request.params.id, request.params.threadId, request.body, key, ctx(request)))));
      });
      app.patch<{ Params: P }>(`${base}/:threadId/comments/:commentId`, { ...auth, bodyLimit: 16384, schema: { params: params('id', 'threadId', 'commentId') } }, async request =>
        unwrap(await run(request, ({ session, identity }) => needComments().edit(session, identity, kind, request.params.id, request.params.threadId, request.params.commentId, request.body, ctx(request)))));
      app.delete<{ Params: P }>(`${base}/:threadId/comments/:commentId`, { ...auth, schema: { params: params('id', 'threadId', 'commentId') } }, async request =>
        unwrap(await run(request, ({ session, identity }) => needComments().remove(session, identity, kind, request.params.id, request.params.threadId, request.params.commentId, ctx(request)))));
      for (const [action, resolved] of [['resolve', true], ['reopen', false]] as const) {
        app.post<{ Params: P }>(`${base}/:threadId([A-Za-z0-9_.-]+)::${action}`, { ...auth, schema: { params: params('id', 'threadId') } }, async request =>
          unwrap(await run(request, ({ session, identity }) => needComments().setResolved(session, identity, kind, request.params.id, request.params.threadId, resolved, ctx(request)))));
      }
      if (kind === 'query' || kind === 'notebook') app.post<{ Params: P }>(`/v1/${prefix}/:id/presence`, { ...auth, schema: { params: params('id') } }, async (request, reply) =>
        reply.header('cache-control', 'no-store').send(unwrap(await run(request, ({ session, identity }) => needComments().beat(session, identity, kind, request.params.id, ctx(request), request.body)))));
      if (kind === 'query' || kind === 'notebook') app.get<{ Params: P }>(`/v1/${prefix}/:id/presence`, { ...auth, schema: { params: params('id') } }, async (request, reply) =>
        reply.header('cache-control', 'no-store').send(unwrap(await run(request, ({ session, identity }) => needComments().presence(session, identity, kind, request.params.id, ctx(request))))));
    }

    // Consult history (looks like notebook) and restoration as new version.
    app.get<{ Params: { id: string }; Querystring: { cursor?: string; limit?: string } }>('/v1/queries/:id/versions', { ...auth, schema: { params: params('id'), querystring: { type: 'object', properties: pageProperties, additionalProperties: false } } }, async (request, reply) => {
      const q = request.query;
      return reply.header('cache-control', 'no-store').send(unwrap(await run(request, ({ session, identity }) => needQueries().listVersions(session, identity, request.params.id, { ...(q.cursor ? { cursor: q.cursor } : {}), ...(q.limit ? { limit: Number(q.limit) } : {}) }, { requestId: request.id }))));
    });
    app.get<{ Params: { id: string; version: string } }>('/v1/queries/:id/versions/:version', { ...auth, schema: { params: versionParams } }, async (request, reply) => {
      const found = unwrap(await run(request, ({ session, identity }) => needQueries().get(session, identity, request.params.id, request.params.version, { requestId: request.id })));
      return reply.header('etag', etag(found.revision)).send(found);
    });
    app.post<{ Params: { id: string; version: string } }>('/v1/queries/:id/versions/:version/restore', { ...auth, schema: { params: versionParams } }, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const expected = revisionFrom(request.headers['if-match']);
      const created = unwrap(await run(request, ({ session, identity }) => needQueries().restoreVersion(session, identity, request.params.id, request.params.version, expected, key, { requestId: request.id })));
      return reply.code(201).header('etag', etag(created.revision)).header('location', `/v1/queries/${created.ref.id}?version=${created.ref.version}`).send(created);
    });
  },
};
export default collaboration;
