import { Refusal, isValid } from '@datacube/contracts-ts';
import type { AnalysisDraftRequest } from '@datacube/contracts-ts';
import { assertIdempotencyKey, Denied, hidden, unwrap } from '@datacube/catalog';
import { createAppsService } from '@datacube/apps';
import type { AppsService } from '@datacube/apps';
import { createQueriesService } from '@datacube/queries';
import { createRunsService } from '@datacube/runs';
import { aggregateObjects, geoObjects, graphObjects, pathObjects } from '../../../ontology/src/analysis.ts';
import type { Runtime } from '../../../ontology/src/runtime.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';
import type { ApiModule } from '../module.ts';

const invalid = () => new Refusal(400, 'invalid_schema');
const id = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$' };
const params = (version = false) => ({ type: 'object', required: version ? ['id', 'version'] : ['id'], additionalProperties: false, properties: { id, ...(version ? { version: { type: 'string', pattern: '^v[1-9][0-9]{0,8}$' } } : {}) } });
function expected(header: unknown) {
  if (typeof header !== 'string' || !/^"[1-9][0-9]{0,8}"$/.test(header)) throw invalid();
  return Number(header.slice(1, -1));
}
function draft(body: unknown) {
  if (!isValid('AnalysisDraftRequest', body) || Buffer.byteLength(JSON.stringify(body), 'utf8') > 65536) throw invalid();
  return { ...(body as AnalysisDraftRequest), kind: 'analysis' as const, widgets: [] };
}

const analysis: ApiModule = {
  name: 'ontology-analysis',
  register(app, context) {
    let apps: AppsService | undefined;
    const need = () => {
      const sec = context.security;
      if (!sec?.catalog || !sec.ontology) throw new Refusal(503, 'dependency_unavailable');
      apps ??= createAppsService({ policy: sec.policy, catalog: sec.catalog, ontology: sec.ontology,actions:sec.actions, queries: createQueriesService({ policy: sec.policy, catalog: sec.catalog, runs: context.runs ?? createRunsService({ policy: sec.policy }) }) });
      return apps;
    };
    const auth = { onRequest: authenticate(context) };
    for (const [name, query] of [['aggregate', aggregateObjects], ['graph', graphObjects], ['path', pathObjects], ['geo', geoObjects]] as const) {
      const starts = new WeakMap<object, number>();
      app.post(`/v1/objects::${name}`, { onRequest: async (req) => { starts.set(req, performance.now()); await authenticate(context)(req); } }, async (req, reply) => {
        const result = await withIdentity<unknown>(context, req, sessionRequirement, ({ security, session, identity }) => {
          if (!security.catalog || !security.ontology) throw new Refusal(503, 'dependency_unavailable');
          const runtime: Runtime = { policy: security.policy, catalog: security.catalog, cursorKey: security.policy.versionKey, reader: null, cursorTtlSeconds: 600, now: security.policy.now ?? (() => new Date()) };
          return query(runtime, session, identity, req.body, { requestId: req.id }, starts.get(req));
        });
        return reply.header('cache-control', 'no-store').send(unwrap(result));
      });
    }
    app.post('/v1/analyses', auth, async (req, reply) => {
      const key = assertIdempotencyKey(req.headers['idempotency-key']);
      const doc = draft(req.body);
      const result = unwrap(await withIdentity(context, req, sessionRequirement, ({ session, identity }) => need().create(session, identity, doc, key, { requestId: req.id })));
      return reply.code(201).header('etag', `"${result.application.revision}"`).header('location', `/v1/analyses/${result.application.ref.id}`).send(result);
    });
    app.get<{ Querystring: { limit?: string; cursor?: string } }>('/v1/analyses', { ...auth, schema: { querystring: { type: 'object', additionalProperties: false, properties: { limit: { type: 'string', pattern: '^[1-9][0-9]{0,2}$' }, cursor: { type: 'string', minLength: 1, maxLength: 2048 } } } } }, async req =>
      withIdentity(context, req, sessionRequirement, ({ session, identity }) => need().list(session, identity, { kind: 'analysis', ...(req.query.limit ? { limit: Number(req.query.limit) } : {}), ...(req.query.cursor ? { cursor: req.query.cursor } : {}) }, { requestId: req.id })));
    for (const version of [false, true]) app.get<{ Params: { id: string; version?: string } }>(`/v1/analyses/:id${version ? '/versions/:version' : ''}`, { ...auth, schema: { params: params(version) } }, async (req, reply) => {
      const result = unwrap(await withIdentity(context, req, sessionRequirement, async ({ session, identity }) => {
        const value = await need().get(session, identity, req.params.id, req.params.version ?? 'draft', { requestId: req.id });
        return value instanceof Denied || value.application.kind === 'analysis' ? value : hidden();
      }));
      return reply.header('etag', `"${result.application.revision}"`).send(result);
    });
    for (const publish of [false, true]) app.route<{ Params: { id: string } }>({ method: publish ? 'POST' : 'PUT', url: `/v1/analyses/:id/${publish ? 'publish' : 'draft'}`, ...auth, schema: { params: params() }, handler: async (req, reply) => {
      const key = assertIdempotencyKey(req.headers['idempotency-key']); const revision = expected(req.headers['if-match']);
      if (publish && req.body !== undefined && req.body !== null) throw invalid();
      const doc = publish ? undefined : draft(req.body);
      const result = unwrap(await withIdentity(context, req, sessionRequirement, async ({ session, identity }) => {
        // Reading and locking by the owner API: prevents silently converting another kind.
        const current = await need().lockDocument(session, identity, req.params.id, { requestId: req.id });
        if (current instanceof Denied) return current;
        if (current.application.kind !== 'analysis') return hidden();
        return publish ? need().publish(session, identity, req.params.id, revision, key, { requestId: req.id }) : need().edit(session, identity, req.params.id, doc, revision, key, { requestId: req.id });
      }));
      return reply.code(publish ? 201 : 200).header('etag', `"${result.application.revision}"`).send(result);
    } });
  },
};
export default analysis;
