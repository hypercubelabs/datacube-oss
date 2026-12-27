import { Refusal } from '@datacube/contracts-ts';
import { createQueriesService } from '@datacube/queries';
import { createRunsService } from '@datacube/runs';
import { createQueryHistoryService, queryHistoryStates } from '@datacube/queryhistory';
import type { QueryHistoryService } from '@datacube/queryhistory';
import type { ApiModule } from '../module.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';

const queryhistory: ApiModule = {
  name: 'queryhistory',
  register(app, context) {
    let service: QueryHistoryService | undefined;
    const need = () => {
      const security = context.security;
      if (!security?.catalog) throw new Refusal(503, 'dependency_unavailable');
      const runs = context.runs ?? createRunsService({ policy: security.policy });
      service ??= createQueryHistoryService({ runs, queries: createQueriesService({ runs, catalog: security.catalog, policy: security.policy }), cursorKey: security.policy.versionKey });
      return service;
    };
    type Query = { status?: string; user?: string; from?: string; to?: string; limit?: string; cursor?: string;
      statuses?: string; durationMin?: string; compute?: string; statementTypes?: string; sources?: string; statementId?: string; sort?: string; direction?: string };
    // DAT-263: reference filters (Compute, Duration, Status, Statement, Source, Statement ID) and order by duration; service validates values.
    const commaList = { type: 'string', minLength: 1, maxLength: 4096 };
    app.get<{ Querystring: Query }>('/v1/query-history', {
      onRequest: authenticate(context),
      schema: { querystring: { type: 'object', additionalProperties: false, properties: {
        status: { type: 'string', enum: queryHistoryStates }, user: { type: 'string', enum: ['me', 'all'] },
        from: { type: 'string', maxLength: 24 }, to: { type: 'string', maxLength: 24 },
        limit: { type: 'string', pattern: '^[0-9]{1,3}$' }, cursor: { type: 'string', minLength: 1, maxLength: 2048 },
        statuses: commaList, durationMin: { type: 'string', pattern: '^[0-9]{1,12}$' }, compute: commaList, statementTypes: commaList, sources: commaList,
        statementId: { type: 'string', minLength: 1, maxLength: 128 }, sort: { type: 'string', enum: ['created', 'duration'] }, direction: { type: 'string', enum: ['desc', 'asc'] },
      } } },
    }, async (request, reply) => {
      reply.header('cache-control', 'no-store');
      const { limit, ...filters } = request.query;
      return withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().list(session, identity, {
        ...filters, ...(limit !== undefined ? { limit: Number(limit) } : {}),
      }, { requestId: request.id }));
    });
    // DAT-275 (SQL-24): Query profile of a history run (View Query Profile), as the engine measured it; only for those who requested the run.
    app.get<{ Params: { id: string } }>('/v1/query-history/:id/profile', {
      onRequest: authenticate(context),
      schema: { params: { type: 'object', additionalProperties: false, required: ['id'], properties: { id: { type: 'string', minLength: 1, maxLength: 128 } } } },
    }, async (request, reply) => {
      reply.header('cache-control', 'no-store');
      return withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().profile(session, identity, request.params.id, { requestId: request.id }));
    });
  },
};
export default queryhistory;
