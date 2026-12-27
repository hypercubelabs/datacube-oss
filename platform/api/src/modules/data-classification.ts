// Data Classification (DAT-104), as in Government > Data Classification and in the catalog dialog. Session routes.
//   GET/PUT /v1/catalogs/{catalog}/data-classification configuration (ETag/If-Match; "0" creates; enabled:false deletes configuration)
//   GET/POST /v1/data-classification/catalogs configurable catalogs; POST habilita/desabilita in batch (Manage catalogs)
//   GET /v1/data-classification/results ?catalog&framework lines per class GET
//   /v1/data-classification/results/{classKey} ?catalog detected columns, detections per day and user access PUT
//   /v1/data-classification/auto-tagging/{classKey} { catalog?, state }
//   POST     /v1/data-classification/detections/{id}/exclude   PUT .../review { status: tagged | excluded | null }
//   POST/GET /v1/data-classification/scans                     Trigger Full Scan / ?status=error
//   CRUD     /v1/data-classification/classifiers[...]          classificadores customizados (+ POST /preview)
// Privilege refusal answers 404 (does not reveal existence) with audit recorded before error.
import { assertIdempotencyKey, createDataClassificationService, createDataClassificationSettings, unwrap } from '@datacube/catalog';
import type { DataClassificationService } from '@datacube/catalog';
import { isValid, Refusal } from '@datacube/contracts-ts';
import type { ApiModule } from '../module.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';
import { dataClassificationOptions } from '../data-classification-runtime.ts';
import { metadataRevision } from './object-metadata.ts';

const name = { type: 'string', pattern: '^[a-z0-9][a-z0-9_]{0,62}$|^cat:[a-f0-9]{32}$' } as const;
const classKey = { type: 'string', pattern: '^(class\\.[a-z][a-z0-9_]{0,63}|custom:[A-Za-z0-9][A-Za-z0-9_.:-]{0,127})$' } as const;
const id = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$' } as const;
const params = (properties: object) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const querystring = (properties: object) => ({ type: 'object', properties, additionalProperties: false });
/** If-Match of the settings accepted "0" (not yet). */
function configRevision(raw: unknown): number {
  const match = typeof raw === 'string' && /^"(0|[1-9][0-9]{0,8})"$/.exec(raw);
  if (!match) throw new Refusal(400, 'invalid_schema', [{ field: 'if-match', reason: raw === undefined ? 'required' : 'invalid' }]);
  return Number(match[1]);
}
const body = (schema: Parameters<typeof isValid>[0], value: unknown) => { if (!isValid(schema, value)) throw new Refusal(400, 'invalid_schema'); return value as never; };

const dataClassification: ApiModule = {
  name: 'data-classification',
  register(app, context) {
    let service: DataClassificationService | undefined;
    const need = (): DataClassificationService => {
      const security = context.security;
      if (!security?.catalog) throw new Refusal(503, 'dependency_unavailable');
      return service ??= createDataClassificationService(dataClassificationOptions({ catalog: security.catalog, policy: security.policy, ...(context.runs ? { runs: context.runs } : {}) }));
    };
    // Periodic scanning (~24 h) and advance of readings by the existing scheduler.
    if (context.security?.catalog) (context.schedulables ??= []).push({ kind: 'data-classification', tick: (session, ctx) => need().tick(session, ctx) });
    const auth = { onRequest: authenticate(context) };

    app.get<{ Params: { catalog: string } }>('/v1/catalogs/:catalog/data-classification', { ...auth, schema: { params: params({ catalog: name }) } }, async (request, reply) => {
      const value = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().getConfig(session, identity, request.params.catalog, { requestId: request.id })));
      return reply.header('etag', `"${value.revision}"`).send(value);
    });
    app.put<{ Params: { catalog: string } }>('/v1/catalogs/:catalog/data-classification', { ...auth, schema: { params: params({ catalog: name }) } }, async (request, reply) => {
      const input = body('DataClassificationConfigRequest', request.body) as { enabled: boolean; scope?: 'all' | 'selected'; schemas?: string[]; excludedSchemas?: string[] };
      const expected = configRevision(request.headers['if-match']), key = assertIdempotencyKey(request.headers['idempotency-key']);
      const value = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().putConfig(session, identity, request.params.catalog, input, expected, key, { requestId: request.id })));
      return reply.header('etag', `"${value.revision}"`).send(value);
    });
    // DAT-248 (GOV-08): Compute for scans. Audited denial is recorded (rejection returns as value and is only released later).
    const settings = async <T>(request: Parameters<typeof withIdentity>[1], work: (svc: ReturnType<typeof createDataClassificationSettings>, scope: Parameters<Parameters<typeof withIdentity>[3]>[0]) => Promise<T>) => {
      const result = await withIdentity(context, request, sessionRequirement, async scope => { try { return await work(createDataClassificationSettings(scope.security.policy), scope); } catch (e) { if (e instanceof Refusal && e.status < 500) return e; throw e; } });
      if (result instanceof Refusal) throw result; return result as T;
    };
    app.get('/v1/data-classification/settings', auth, async (request, reply) => {
      const value = await settings(request, (svc, { session, identity }) => svc.get(session, identity));
      return reply.header('etag', `"${value.revision}"`).send(value);
    });
    app.put('/v1/data-classification/settings', auth, async (request, reply) => {
      const expected = configRevision(request.headers['if-match']), key = assertIdempotencyKey(request.headers['idempotency-key']);
      const value = await settings(request, (svc, { session, identity }) => svc.save(session, identity, request.body, expected, key, { requestId: request.id }));
      return reply.header('etag', `"${value.revision}"`).send(value);
    });
    app.get('/v1/data-classification/catalogs', auth, async request =>
      unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().listCatalogs(session, identity, { requestId: request.id }))));
    app.post('/v1/data-classification/catalogs', auth, async request => {
      const input = body('DataClassificationBatchRequest', request.body) as { catalogs: Array<{ catalog: string; enabled: boolean }> };
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      return unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().batchCatalogs(session, identity, input, key, { requestId: request.id })));
    });
    app.get<{ Querystring: { catalog?: string; framework?: string } }>('/v1/data-classification/results', { ...auth, schema: { querystring: querystring({ catalog: name, framework: { type: 'string', maxLength: 64 } }) } }, async request =>
      unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().results(session, identity, request.query, { requestId: request.id }))));
    app.get<{ Params: { classKey: string }; Querystring: { catalog?: string } }>('/v1/data-classification/results/:classKey', { ...auth, schema: { params: params({ classKey }), querystring: querystring({ catalog: name }) } }, async request =>
      unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().classDetail(session, identity, request.params.classKey, request.query, { requestId: request.id }))));
    app.put<{ Params: { classKey: string } }>('/v1/data-classification/auto-tagging/:classKey', { ...auth, schema: { params: params({ classKey }) } }, async request => {
      const input = body('DataClassificationAutoTaggingRequest', request.body) as { catalog?: string | null; state: 'default' | 'active' | 'inactive' };
      return unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().setAutoTagging(session, identity, request.params.classKey, input, { requestId: request.id })));
    });
    app.post<{ Params: { id: string } }>('/v1/data-classification/detections/:id/exclude', { ...auth, schema: { params: params({ id }) } }, async request =>
      unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().exclude(session, identity, request.params.id, { requestId: request.id }))));
    app.put<{ Params: { id: string } }>('/v1/data-classification/detections/:id/review', { ...auth, schema: { params: params({ id }) } }, async request => {
      const input = body('DataClassificationReviewRequest', request.body) as { status: 'tagged' | 'excluded' | null };
      return unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().review(session, identity, request.params.id, input.status, { requestId: request.id })));
    });
    app.post('/v1/data-classification/scans', auth, async (request, reply) => {
      const input = request.body === undefined || request.body === null ? {} : body('DataClassificationScanRequest', request.body) as { catalog?: string };
      assertIdempotencyKey(request.headers['idempotency-key']);
      const scan = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().triggerScan(session, identity, input.catalog, { requestId: request.id })));
      return reply.code(202).send(scan);
    });
    app.get<{ Querystring: { status?: string; catalog?: string } }>('/v1/data-classification/scans', { ...auth, schema: { querystring: querystring({ status: { type: 'string', enum: ['queued', 'running', 'succeeded', 'failed', 'error'] }, catalog: name }) } }, async request =>
      unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().listScans(session, identity, request.query, { requestId: request.id }))));

    // Custom sorters (Beta). Reading the example columns is asynchronous: 202 + hanging, repeat the same request.
    app.get<{ Querystring: { tag?: string } }>('/v1/data-classification/classifiers', { ...auth, schema: { querystring: querystring({ tag: { type: 'string', maxLength: 256 } }) } }, async request =>
      unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().listClassifiers(session, identity, request.query))));
    app.post('/v1/data-classification/classifiers/preview', auth, async (request, reply) => {
      const input = body('DataClassifierRequest', request.body);
      const value = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().previewClassifier(session, identity, input, { requestId: request.id })));
      return reply.code(value.pending ? 202 : 200).send(value);
    });
    app.post('/v1/data-classification/classifiers', auth, async (request, reply) => {
      const input = body('DataClassifierRequest', request.body), key = assertIdempotencyKey(request.headers['idempotency-key']);
      const value = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().createClassifier(session, identity, input, key, { requestId: request.id })));
      if ('pending' in value) return reply.code(202).send({ pending: true, summary: 'Lendo as colunas de exemplo.', previewColumns: [], ruleValid: false });
      return reply.code(201).header('etag', `"${value.revision}"`).send(value);
    });
    app.get<{ Params: { id: string } }>('/v1/data-classification/classifiers/:id', { ...auth, schema: { params: params({ id }) } }, async (request, reply) => {
      const value = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().getClassifier(session, identity, request.params.id, { requestId: request.id })));
      return reply.header('etag', `"${value.revision}"`).send(value);
    });
    app.put<{ Params: { id: string } }>('/v1/data-classification/classifiers/:id', { ...auth, schema: { params: params({ id }) } }, async (request, reply) => {
      const input = body('DataClassifierRequest', request.body), key = assertIdempotencyKey(request.headers['idempotency-key']), expected = metadataRevision(request.headers['if-match']);
      const value = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().updateClassifier(session, identity, request.params.id, input, expected, key, { requestId: request.id })));
      if ('pending' in value) return reply.code(202).send({ pending: true, summary: 'Lendo as colunas de exemplo.', previewColumns: [], ruleValid: false });
      return reply.header('etag', `"${value.revision}"`).send(value);
    });
    app.delete<{ Params: { id: string } }>('/v1/data-classification/classifiers/:id', { ...auth, schema: { params: params({ id }) } }, async request => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']), expected = metadataRevision(request.headers['if-match']);
      return unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().deleteClassifier(session, identity, request.params.id, expected, key, { requestId: request.id })));
    });
  },
};
export default dataClassification;
