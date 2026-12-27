// SQL queries (DAT-39, A12 minimum): Saved and versioned query and running it as run of the truckdb engine.
//   POST /v1/queries:save (Idempotency-Key) creates query with version 1 POST
//   /v1/queries/{id}/versions (Idempotency-Key and If-Match = current version)
//   GET /v1/queries ?limit&cursor visible saved queries (current version), most recent first; item = same SavedQuery GET by id (DAT-55) GET
//   /v1/queries/{id}[?version=N] ETag = revision (version number)
//   POST /v1/queries (Idempotency-Key) 202 + Location /v1/runs/{id}; the result is read in GET /v1/results/{run id}
// All route: token checked before body (401), Main mounted on server (nothing of body or Query chooses tenant, workspace, subject or roles) and
// policy decision audited in the same transaction. Denied and nonexistent by id respond equal (404). The political refusal is launched after the commit
// transaction, for the negation trail to survive. The domain rule is in @datacube/queries (and the run admission, in @datacube/runs); here there is only HTTP.
import { Refusal } from '@datacube/contracts-ts';
import { Denied, assertIdempotencyKey, unwrap } from '@datacube/catalog';
import { createRunsService, etag as runEtag } from '@datacube/runs';
import type { RunsService } from '@datacube/runs';
import { createQueriesService } from '@datacube/queries';
import type { QueriesService } from '@datacube/queries';
import type { ApiModule } from '../module.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';
import { foreignCatalogServiceOf } from './foreign-catalogs.ts';
import { sharingCatalogsOf } from './open-sharing-catalogs.ts';
import { composeFederated, sharingDeferredOf } from '../open-sharing-catalogs.ts';
import { assetListQuerySchema, assetListRequest } from '../list-metadata.ts';
import type { AssetListHttpQuery } from '../list-metadata.ts';

const identifier = '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$';
const idParam = { type: 'string', pattern: identifier } as const;
const etag = (value: number): string => `"${value}"`;

/** If-Match with the number in quotation marks (`"3"`), such as ETag returned by readings. */
function revisionFrom(header: unknown): number {
  if (typeof header !== 'string') throw new Refusal(400, 'invalid_schema', [{ field: 'if-match', reason: 'required' }]);
  const match = /^"([1-9][0-9]{0,8})"$/.exec(header);
  if (!match) throw new Refusal(400, 'invalid_schema', [{ field: 'if-match', reason: 'invalid' }]);
  return Number(match[1]);
}

const queries: ApiModule = {
  name: 'queries',
  register(app, context) {
    // Without security, catalog or execution service configured, routes respond 503 (closed failure); authentication hook already responds before without security.
    let service: QueriesService | undefined;
    const need = (): QueriesService => {
      const security = context.security;
      if (!security?.catalog) throw new Refusal(503, 'dependency_unavailable');
      const runs: RunsService = context.runs ?? createRunsService({ policy: security.policy });
      // Foreign catalog (DAT-248, CON-05): Foreign table in SQL goes to the database worker through the federated port of foreign catalogs service.
      // Shared table (DAT-248, CON-06): reads by the consumer OpenSharing in the API itself; composed port with the foreigner.
      const sharing = sharingCatalogsOf(context), federated = sharing ? composeFederated(foreignCatalogServiceOf(context), sharing) : foreignCatalogServiceOf(context);
      service ??= createQueriesService({ runs, catalog: security.catalog, policy: security.policy, ...(federated ? { federated } : {}) });
      return service;
    };

    app.post('/v1/queries::save', { onRequest: authenticate(context) }, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const created = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().save(session, identity, request.body, key, { requestId: request.id })));
      return reply.code(201).header('etag', etag(created.revision)).header('location', `/v1/queries/${created.ref.id}`).send(created);
    });

    app.post<{ Params: { id: string } }>('/v1/queries/:id/versions', { onRequest: authenticate(context), schema: { params: { type: 'object', properties: { id: idParam } } } }, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const expected = revisionFrom(request.headers['if-match']);
      const created = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().saveVersion(session, identity, request.params.id, request.body, expected, key, { requestId: request.id })));
      return reply.code(201).header('etag', etag(created.revision)).header('location', `/v1/queries/${created.ref.id}?version=${created.ref.version}`).send(created);
    });

    app.put<{ Params: { id: string } }>('/v1/queries/:id/tags', { onRequest: authenticate(context), schema: { params: { type: 'object', properties: { id: idParam }, required: ['id'], additionalProperties: false } } }, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const expected = revisionFrom(request.headers['if-match']);
      const result = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().setTags(session, identity, request.params.id, request.body, expected, key, { requestId: request.id })));
      return reply.header('etag', etag(result.revision)).send(result);
    });

    app.get<{ Querystring: AssetListHttpQuery }>('/v1/queries', {
      onRequest: authenticate(context),
      schema: { querystring: assetListQuerySchema },
    }, async request =>
      withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().list(session, identity, assetListRequest(request.query), { requestId: request.id })));

    app.get<{ Params: { id: string }; Querystring: { version?: string } }>('/v1/queries/:id', {
      onRequest: authenticate(context),
      schema: { params: { type: 'object', properties: { id: idParam } }, querystring: { type: 'object', properties: { version: { type: 'string', pattern: '^[1-9][0-9]{0,9}$' } }, additionalProperties: false } },
    }, async (request, reply) => {
      const found = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().get(session, identity, request.params.id, request.query.version ?? null, { requestId: request.id })));
      return reply.header('etag', etag(found.revision)).send(found);
    });

    app.post('/v1/queries', { onRequest: authenticate(context) }, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      let outcome = await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().run(session, identity, request.body, key, { requestId: request.id }));
      // Shared table (DAT-248, CON-06): Phase A returned a run `accepted`; the network with the provider runs out of the transaction and the derivative
      // output is recorded in a new transaction, which reconfigures SELECT, USE and the provider.
      const deferred = outcome.ok ? sharingDeferredOf(outcome.value.run) : undefined;
      if (deferred) { const fetched = await deferred.fetch(); outcome = await withIdentity(context, request, sessionRequirement, async ({ session, identity }) => { const settled = await deferred.commit(session, identity, fetched); return settled instanceof Denied ? { ok: false as const, refusal: settled.refusal } : settled; }); }
      // The refusal to admit goes up as Refusal only here, after the audit trail commit.
      if (!outcome.ok) throw outcome.refusal;
      const { run } = outcome.value;
      return reply.code(202).header('etag', runEtag(run.revision)).header('location', `/v1/runs/${run.ref.id}`).send(run);
    });
  },
};

export default queries;
