import { Refusal, isValid } from '@datacube/contracts-ts';
import { assertIdempotencyKey, Denied, unwrap } from '@datacube/catalog';
import { createAppsService } from '@datacube/apps';
import { createDashboardsService } from '@datacube/dashboards';
import type { DashboardNotifier, DashboardsService } from '@datacube/dashboards';
import { notificationsRuntime } from '../notifications-runtime.ts';
import { notificationEnabled, workspaceOption } from '@datacube/settings';
import { createQueriesService } from '@datacube/queries';
import { createRunsService } from '@datacube/runs';
import { readSecret } from '@datacube/installation';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';
import type { ApiContext, ApiModule } from '../module.ts';
import { assetListQuerySchema, assetListRequest } from '../list-metadata.ts';
import type { AssetListHttpQuery } from '../list-metadata.ts';

const id = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$' };
const params = (properties: Record<string, object>) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
function revision(header: unknown): number {
  if (typeof header !== 'string' || !/^"[1-9][0-9]{0,8}"$/.test(header)) throw new Refusal(400, 'invalid_schema', [{ field: 'if-match', reason: 'invalid' }]);
  return Number(header.slice(1, -1));
}
/** Schedule without the installation scheduler: 503 before creating, editing or resuming. */
export function schedulerConfigured(context: ApiContext) { if (!context.jobs && !readSecret(process.env, 'DATACUBE_JOBS_SYSTEM_DATABASE_URL')) throw new Refusal(503, 'dependency_unavailable'); }
const services = new WeakMap<ApiContext, DashboardsService>();
/** A dashboard service by API context, for this module and for the agendas (R4A, dashboard-schedules.ts). */
export function dashboardsServiceFor(context: ApiContext): DashboardsService {
  const security = context.security;
  if (!security?.catalog || !security.ontology) throw new Refusal(503, 'dependency_unavailable');
  let service = services.get(context);
  if (!service) {
    const queries = createQueriesService({ policy: security.policy, catalog: security.catalog, runs: context.runs ?? createRunsService({ policy: security.policy }) });
    // Subscribers from the agenda (R3B, DSH-18): destinations by the notifier queue; people by e-mail, by SMTP of a e-mail destination that
    // the scheduler can use (the same path as Notify from the alerts and the e-mails from the job).
    const notifications = () => context.notifications ?? notificationsRuntime(context).service;
    const notifier: DashboardNotifier | undefined = context.db ? {
      check: (s, i, destinationId, ctx) => notifications().checkUse(s, i, destinationId, ctx),
      checkMail: async (s, i, ctx) => {
        if (!await notifications().mailDestination(s, i, ctx)) throw new Refusal(422, 'capability_unsupported', [{ field: 'subscribers', reason: 'unsupported' }], { message: 'No email (SMTP) notification destination is set up or shared with you, so people cannot receive this dashboard by email.' });
      },
      enqueue: (s, i, destinationId, dashboardId, key, ctx) => notifications().enqueueDashboard(s, i, { destinationId, dashboardId }, key, ctx),
      mail: async (s, i, to, dashboardId, key, ctx) => (await notifications().enqueueMail(s, i, { to, source: { kind: 'dashboard', id: dashboardId } }, key, ctx)).id,
      ...(process.env.DATACUBE_DASHBOARD_RENDERER_SOCKET ? {
        mailSnapshot: async (s, i, to, subjectId, dashboardId, version, key, ctx) =>
          (await notifications().enqueueMail(s, i, { to: [to], source: { kind: 'dashboard', id: dashboardId, dashboardSnapshot: { subjectId, version } } }, key, ctx)).id,
      } : {}),
      // DAT-272 (SET-25): Settings › Notifications › "Enable dashboard email subscriptions".
      emailSubscriptions: (s, workspaceId) => workspaceOption(s, workspaceId, 'dashboardEmailSubscriptions'),
      // DAT-248 (SET-05): Settings › User › Notifications › dashboard subscriptions.
      subscriberAcceptsEmail: (s, workspaceId, subjectId) => notificationEnabled(s, workspaceId, subjectId, 'dashboardSubscriptions'),
    } : undefined;
    service = createDashboardsService({ policy: security.policy, catalog: security.catalog, queries, ...(notifier ? { notifier } : {}),
      apps: createAppsService({ policy: security.policy, catalog: security.catalog, queries, ontology: security.ontology,actions:security.actions }) });
    services.set(context, service);
  }
  return service;
}
const dashboards: ApiModule = {
  name: 'dashboards',
  register(app, context) {
    const need = () => dashboardsServiceFor(context);
    const auth = { onRequest: authenticate(context) };
    app.post('/v1/dashboards', auth, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const result = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().create(session, identity, request.body, key, { requestId: request.id })));
      return reply.code(201).header('etag', `"${result.application.revision}"`).header('location', `/v1/dashboards/${result.application.ref.id}/draft`).send(result);
    });
    app.get<{ Querystring: AssetListHttpQuery }>('/v1/dashboards', {
      ...auth, schema: { querystring: assetListQuerySchema },
    }, request => withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().list(session, identity, assetListRequest(request.query), { requestId: request.id })));
    app.put<{ Params: { id: string } }>('/v1/dashboards/:id/tags', { ...auth, schema: { params: params({ id }) } }, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const expected = revision(request.headers['if-match']);
      const result = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().setTags(session, identity, request.params.id, request.body, expected, key, { requestId: request.id })));
      return reply.header('etag', `"${result.revision}"`).send(result);
    });
    for (const suffix of ['', '/draft', '/versions/:version']) {
      app.get<{ Params: { id: string; version?: string } }>(`/v1/dashboards/:id${suffix}`, { ...auth, schema: { params: params({ id, ...(suffix.includes(':version') ? { version: { type: 'string', pattern: '^v[1-9][0-9]{0,8}$' } } : {}) }) } }, async (request, reply) => {
        const result = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().get(session, identity, request.params.id, request.params.version ?? (suffix === '/draft' ? 'draft' : 'published'), { requestId: request.id })));
        return reply.header('etag', `"${result.application.revision}"`).send(result);
      });
    }
    app.patch<{ Params: { id: string } }>('/v1/dashboards/:id', { ...auth, schema: { params: params({ id }) } }, async (request, reply) => {
      const expected = revision(request.headers['if-match']);
      const result = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().rename(session, identity, request.params.id, request.body, expected, { requestId: request.id })));
      return reply.header('etag', `"${result.application.revision}"`).send(result);
    });
    app.delete<{ Params: { id: string } }>('/v1/dashboards/:id', { ...auth, schema: { params: params({ id }) } }, async (request, reply) => {
      const expected = revision(request.headers['if-match']);
      const result = await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().remove(session, identity, request.params.id, expected, { requestId: request.id }));
      if (result instanceof Denied) throw result.refusal;
      return reply.code(204).send();
    });
    for (const publish of [false, true]) {
      app.post<{ Params: { id: string } }>(`/v1/dashboards/:id/${publish ? 'publish' : 'draft'}`, { ...auth, schema: { params: params({ id }) } }, async (request, reply) => {
        const key = assertIdempotencyKey(request.headers['idempotency-key']);
        const expected = revision(request.headers['if-match']);
        if (publish && request.body !== undefined && request.body !== null) throw new Refusal(400, 'invalid_schema');
        const result = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => publish
          ? need().publish(session, identity, request.params.id, expected, key, { requestId: request.id })
          : need().edit(session, identity, request.params.id, request.body, expected, key, { requestId: request.id })));
        return reply.code(201).header('etag', `"${result.application.revision}"`).send(result);
      });
    }
    // Discard changes (DSH-16) and Unpublish (DSH-17): no body, with the current revision of the draft in If-Match.
    for (const command of ['discard', 'unpublish'] as const) {
      app.post<{ Params: { id: string } }>(`/v1/dashboards/:id/${command}`, { ...auth, schema: { params: params({ id }) } }, async (request, reply) => {
        const key = assertIdempotencyKey(request.headers['idempotency-key']);
        const expected = revision(request.headers['if-match']);
        if (request.body !== undefined && request.body !== null) throw new Refusal(400, 'invalid_schema');
        const result = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need()[command](session, identity, request.params.id, expected, key, { requestId: request.id })));
        return reply.code(201).header('etag', `"${result.application.revision}"`).send(result);
      });
    }
    // List (0 or 1 agenda); the revision of each agenda goes in the item, for If-Match to pause, resume and delete.
    app.get<{ Params: { id: string } }>('/v1/dashboards/:id/schedules', { ...auth, schema: { params: params({ id }) } }, async request =>
      unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().getSchedule(session, identity, request.params.id, { requestId: request.id }))));
    app.post<{ Params: { id: string } }>('/v1/dashboards/:id/schedules', { ...auth, schema: { params: params({ id }) } }, async (request, reply) => {
      schedulerConfigured(context);
      const value = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().schedule(session, identity, request.params.id, request.body, revision(request.headers['if-match']), assertIdempotencyKey(request.headers['idempotency-key']), { requestId: request.id })));
      return reply.code(201).header('etag', `"${value.revision}"`).send(value);
    });
    app.delete<{ Params: { id: string } }>('/v1/dashboards/:id/schedules', { ...auth, schema: { params: params({ id }) } }, async (request, reply) => {
      const value = await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().removeSchedule(session, identity, request.params.id, revision(request.headers['if-match']), assertIdempotencyKey(request.headers['idempotency-key']), { requestId: request.id }));
      if (value instanceof Denied) throw value.refusal; return reply.code(204).send();
    });
    for (const [command, state] of [['pause', 'paused'], ['resume', 'active']] as const) app.post<{ Params: { id: string } }>(`/v1/dashboards/:id/schedules/${command}`, { ...auth, schema: { params: params({ id }) } }, async (request, reply) => {
      if (command === 'resume') schedulerConfigured(context);
      if (!isValid('DashboardScheduleCommand', request.body)) throw new Refusal(400, 'invalid_schema');
      const value = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().setScheduleState(session, identity, request.params.id, state, revision(request.headers['if-match']), assertIdempotencyKey(request.headers['idempotency-key']), { requestId: request.id })));
      return reply.code(201).header('etag', `"${value.revision}"`).send(value);
    });
    for (const run of [false, true]) {
      app.post<{ Params: { id: string; widgetId: string } }>(`/v1/dashboards/:id/widgets/${run ? ':widgetId/runs' : ':widgetId([A-Za-z0-9_.:-]+)::read'}`, { ...auth, schema: { params: params({ id, widgetId: id }) } }, async (request, reply) => {
        const key = run ? assertIdempotencyKey(request.headers['idempotency-key']) : '';
        const expected = run ? revision(request.headers['if-match']) : 0;
        const result = await withIdentity(context, request, sessionRequirement, async ({ session, identity }) => run
          ? need().runWidget(session, identity, request.params.id, request.params.widgetId, request.body, expected, key, { requestId: request.id })
          : need().readWidget(session, identity, request.params.id, request.params.widgetId, request.body, { requestId: request.id }));
        if (result instanceof Denied) throw result.refusal;
        return reply.code(run ? 201 : 200).send(result);
      });
    }
    if (context.security?.catalog) (context.schedulables ??= []).push({ kind: 'dashboards', tick: (session, ctx) => need().tick(session, ctx) });
  },
};
export default dashboards;
