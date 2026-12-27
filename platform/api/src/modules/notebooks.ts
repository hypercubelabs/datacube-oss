import {drainNotebookAutolog} from '../../../notebooks/src/hooks.ts';
import {recordNotebookTraining} from '../../../ml/src/notebook-autolog.ts';
import { createHmac } from 'node:crypto';
import { Refusal } from '@datacube/contracts-ts';
import type { ResourceRef } from '@datacube/contracts-ts';
import type { FastifyRequest } from 'fastify';
import { assertIdempotencyKey, unwrap } from '@datacube/catalog';
import { createRunsService } from '@datacube/runs';
import { createQueriesService } from '@datacube/queries';
import { createNotebooksService, revisionFrom, exportNotebook } from '@datacube/notebooks';
import type { NotebookExportFormat } from '@datacube/notebooks';
import type { Context as NotebookContext, NotebooksService, PageQuery } from '@datacube/notebooks';
import type { ApiModule } from '../module.ts';
import { authenticate, sessionRequirement, withIdentity, isApiAuthenticated } from '../auth.ts';
import type { IdentityScope } from '../auth.ts';

const idParam = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$' } as const;
const pageSchema = { type: 'object', properties: { cursor: { type: 'string', maxLength: 2048 }, limit: { type: 'string', pattern: '^(?:[1-9][0-9]?|100)$' } }, additionalProperties: false } as const;
type HttpPage = { cursor?: string; limit?: string };
const page = (q: HttpPage): PageQuery => ({ ...(q.cursor === undefined ? {} : { cursor: q.cursor }), ...(q.limit === undefined ? {} : { limit: Number(q.limit) }) });
const etag = (revision: number) => `"${revision}"`;
const notebooks: ApiModule = {
  name: 'notebooks',
  register(app, context) {
    let service: NotebooksService | undefined;
    let runs: ReturnType<typeof createRunsService> | undefined;
    const need = () => {
      const security = context.security;
      if (!security?.catalog) throw new Refusal(503, 'dependency_unavailable');
      if (!service) {
        runs = context.runs ?? createRunsService({ policy: security.policy });
        const queries = createQueriesService({ runs, catalog: security.catalog, policy: security.policy });
        service = createNotebooksService({ runs, queries, catalog: security.catalog, policy: security.policy, cursorKey: createHmac('sha256', security.policy.versionKey).update('datacube/notebook-cursors/v1').digest() });
      }
      return service;
    };
    async function admit<T>(request: FastifyRequest, execute: (scope: IdentityScope, ctx: NotebookContext) => Promise<T>) {
      const result = await withIdentity(context, request, sessionRequirement, async scope => {
        const {session, identity} = scope;
        const refusal: {runtime?: ResourceRef} = {};
        const ctx: NotebookContext = {
          requestId: request.id,
          interactive: !isApiAuthenticated(request),
          onCapacityRefused: runtime => { refusal.runtime = runtime; },
        };
        await session.query('SAVEPOINT notebook_admission');
        try {
          const execution = await execute(scope, ctx);
          await session.query('RELEASE SAVEPOINT notebook_admission');
          return execution;
        } catch (error) {
          if (!(error instanceof Refusal) || !refusal.runtime || !runs) throw error;
          // Let only the maintenance of the computer persist. Versions, receipts and the refused execution go back.
          await session.query('ROLLBACK TO SAVEPOINT notebook_admission');
          await session.query('RELEASE SAVEPOINT notebook_admission');
          await runs.requestCapacity(session, identity, refusal.runtime, ctx);
          return error;
        }
      });
      if (result instanceof Refusal) throw result;
      return result;
    }
    const tracking=context.experiments;
    if(tracking&&context.runs)(context.schedulables??=[]).push({kind:'notebook-autolog',tick:(s,c)=>
     drainNotebookAutolog(s,need(),(...args)=>recordNotebookTraining(tracking,...args),c.requestId)});
    const routeOptions = (parameters: string[], page = false) => ({ onRequest: authenticate(context), schema: { params: { type: 'object', properties: Object.fromEntries(parameters.map(p => [p, idParam])), required: parameters, additionalProperties: false }, ...(page ? { querystring: pageSchema } : { querystring: { type: 'object', additionalProperties: false } }) } });
    app.post('/v1/notebooks', { onRequest: authenticate(context), bodyLimit: 600000 }, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const doc = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().create(session, identity, request.body, key, { requestId: request.id })));
      return reply.code(201).header('etag', etag(doc.revision)).header('location', `/v1/notebooks/${doc.ref.id}`).send(doc);
    });
    app.get<{ Params: { id: string } }>('/v1/notebooks/:id', routeOptions(['id']), async (request, reply) => {
      const doc = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().get(session, identity, request.params.id, null, { requestId: request.id })));
      return reply.header('etag', etag(doc.revision)).send(doc);
    });
    app.get<{ Params: { id: string }; Querystring: { format: NotebookExportFormat } }>('/v1/notebooks/:id/export', {
      onRequest: authenticate(context), schema: {
        params: { type: 'object', required: ['id'], properties: { id: idParam }, additionalProperties: false },
        querystring: { type: 'object', required: ['format'], properties: { format: { type: 'string', enum: ['source', 'ipynb', 'html', 'dbc', 'rmd'] } }, additionalProperties: false },
      },
    }, async (request, reply) => {
      const doc = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().get(session, identity, request.params.id, null, { requestId: request.id })));
      const file = exportNotebook(doc, request.query.format);
      return reply.header('cache-control', 'no-store').header('x-content-type-options', 'nosniff')
        .header('content-security-policy', "default-src 'none'; sandbox; base-uri 'none'; form-action 'none'")
        .header('content-disposition', `attachment; filename="${file.filename}"`).type(file.contentType).send(file.content);
    });
    app.put<{ Params: { id: string } }>('/v1/notebooks/:id', { ...routeOptions(['id']), bodyLimit: 600000 }, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']), expected = revisionFrom(request.headers['if-match']);
      const doc = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().save(session, identity, request.params.id, request.body, expected, key, { requestId: request.id })));
      return reply.header('etag', etag(doc.revision)).send(doc);
    });
    app.get<{ Params: { id: string }; Querystring: HttpPage }>('/v1/notebooks/:id/versions', routeOptions(['id'], true), async request => unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().versions(session, identity, request.params.id, page(request.query), { requestId: request.id }))));
    app.get<{ Params: { id: string; version: string } }>('/v1/notebooks/:id/versions/:version', routeOptions(['id', 'version']), async (request, reply) => {
      const doc = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().get(session, identity, request.params.id, request.params.version, { requestId: request.id })));
      return reply.header('etag', etag(doc.revision)).send(doc);
    });
    app.post<{ Params: { id: string } }>('/v1/notebooks/:id/executions', routeOptions(['id']), async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']), expected = revisionFrom(request.headers['if-match']);
      const execution = unwrap(await admit(request, ({session, identity}, ctx) => need().execute(session, identity, request.params.id, request.body, expected, key, ctx)));
      return reply.code(202).header('etag', etag(execution.revision)).header('location', `/v1/notebooks/${request.params.id}/executions/${execution.ref.id}`).send(execution);
    });
    app.get<{ Params: { id: string; executionId: string } }>('/v1/notebooks/:id/executions/:executionId', routeOptions(['id', 'executionId']), async (request, reply) => {
      const execution = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().execution(session, identity, request.params.id, request.params.executionId, { requestId: request.id })));
      return reply.header('etag', etag(execution.revision)).send(execution);
    });
    app.post<{ Params: { id: string; executionId: string } }>('/v1/notebooks/:id/executions/:executionId/advance', routeOptions(['id', 'executionId']), async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']), expected = revisionFrom(request.headers['if-match']);
      const execution = unwrap(await admit(request, ({session, identity}, ctx) => need().advance(session, identity, request.params.id, request.params.executionId, request.body, expected, key, ctx)));
      return reply.code(202).header('etag', etag(execution.revision)).header('location', `/v1/notebooks/${request.params.id}/executions/${execution.ref.id}`).send(execution);
    });
    // Workspace file run (DAT-248, SQL-07 and JOB-01): .py in the isolated Python worker, .sql by owner Queries. Only those who started read and stop.
    app.post<{ Params: { id: string } }>('/v1/files/:id/executions', routeOptions(['id']), async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const execution = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().files.execute(session, identity, request.params.id, request.body ?? {}, key, { requestId: request.id })));
      return reply.code(202).header('location', `/v1/files/${request.params.id}/executions/${execution.ref.id}`).send(execution);
    });
    app.get<{ Params: { id: string; executionId: string } }>('/v1/files/:id/executions/:executionId', routeOptions(['id', 'executionId']), async request => unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().files.execution(session, identity, request.params.id, request.params.executionId, { requestId: request.id }))));
    app.post<{ Params: { id: string; executionId: string } }>('/v1/files/:id/executions/:executionId/cancel', routeOptions(['id', 'executionId']), async request => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      return unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().files.cancel(session, identity, request.params.id, request.params.executionId, request.body ?? {}, key, { requestId: request.id })));
    });
    app.get<{ Params: { id: string; executionId: string }; Querystring: HttpPage }>('/v1/notebooks/:id/executions/:executionId/outputs', routeOptions(['id', 'executionId'], true), async request => unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().outputs(session, identity, request.params.id, request.params.executionId, page(request.query), { requestId: request.id }))));
  },
};
export default notebooks;
