import { Refusal, isValid } from '@datacube/contracts-ts';
import { assertIdempotencyKey, unwrap } from '@datacube/catalog';
import { createAlertsService } from '@datacube/alerts';
import type { AlertDelivery, AlertNotifier, AlertsService } from '@datacube/alerts';
import { createQueriesService } from '@datacube/queries';
import { createRunsService } from '@datacube/runs';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';
import type { ApiModule } from '../module.ts';
import { notificationsRuntime } from '../notifications-runtime.ts';

const id = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$' };
const params = { type: 'object', properties: { id }, required: ['id'], additionalProperties: false };
const limit = { type: 'string', pattern: '^[0-9]{1,3}$' }, cursor = { type: 'string', minLength: 1, maxLength: 512 };
const instant = { type: 'string', minLength: 20, maxLength: 40, pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z$' };
const querystring = { type: 'object', properties: { limit, cursor }, additionalProperties: false };
// List filters (aba Alerts/Legacy alerts, Owned by me, Modified this week, Status, Location) and History filters (Status, Start, End).
const listQuery = { type: 'object', properties: { limit, cursor, type: { type: 'string', enum: ['alert', 'legacy'] }, owner: { type: 'string', enum: ['me'] }, modifiedSince: instant,
  status: { type: 'string', pattern: '^(not_run|unknown|ok|triggered|error)(,(not_run|unknown|ok|triggered|error)){0,4}$' }, parentId: id }, additionalProperties: false };
const historyQuery = { type: 'object', properties: { limit, cursor, status: { type: 'string', enum: ['pending', 'ok', 'triggered', 'error'] }, from: instant, to: instant }, additionalProperties: false };
const versionParams = { type: 'object', properties: { id, version: { type: 'string', pattern: '^[1-9][0-9]{0,8}$' } }, required: ['id', 'version'], additionalProperties: false };
type PageQuery = { limit?: string; cursor?: string };
type ListQuery = PageQuery & { type?: 'alert' | 'legacy'; owner?: 'me'; modifiedSince?: string; status?: string; parentId?: string };
type HistoryQuery = PageQuery & { status?: 'pending' | 'ok' | 'triggered' | 'error'; from?: string; to?: string };
const page = (q: PageQuery) => ({ ...(q.limit === undefined ? {} : { limit: Number(q.limit) }), ...(q.cursor === undefined ? {} : { cursor: q.cursor }) });
const defined = <T extends object>(value: T) => Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
function revisionOf(header: unknown): number {
  if (typeof header !== 'string' || !/^"[1-9][0-9]{0,8}"$/.test(header)) throw new Refusal(400, 'invalid_schema');
  return Number(header.slice(1, -1));
}
const alerts: ApiModule = {
  name: 'alerts',
  register(app, context) {
    let service: AlertsService | undefined = context.alerts;
    function need(): AlertsService {
      const security = context.security;
      if (!security?.catalog) throw new Refusal(503, 'dependency_unavailable');
      if (!service) {
        const runs = context.runs ?? createRunsService({ policy: security.policy });
        // Workspace (Notify) destinations: the queue is from the notifier; the sender to the third party gets his worker.
        // Notify people (R2A ALR-10): e-mail by SMTP of a e-mail destination that senders can use, like users of quality monitors.
        type S = Parameters<AlertNotifier['check']>[0]; type I = Parameters<AlertNotifier['check']>[1];
        const notifier = context.db ? {
          check: (s: S, i: I, destinationId: string, ctx: { requestId: string }) => notificationsRuntime(context).service.checkUse(s, i, destinationId, ctx),
          enqueue: (s: S, i: I, destinationId: string, d: AlertDelivery, key: string, ctx: { requestId: string }) =>
            notificationsRuntime(context).service.enqueueAlert(s, i, { destinationId, alertId: d.alertId, evaluationId: d.evaluationId, event: d.event }, key, ctx),
          checkMail: async (s: S, i: I, ctx: { requestId: string }) => {
            if (!await notificationsRuntime(context).service.mailDestination(s, i, ctx)) throw new Refusal(422, 'capability_unsupported', [{ field: 'notification.users', reason: 'unsupported' }], { message: 'No email (SMTP) notification destination is set up or shared with you, so people cannot be notified by email.' });
          },
          mail: async (s: S, i: I, to: string[], d: AlertDelivery, key: string, ctx: { requestId: string }) =>
            (await notificationsRuntime(context).service.enqueueMail(s, i, { to, source: { kind: 'alert', id: d.alertId, runId: d.evaluationId, event: d.event } }, key, ctx)).id,
        } satisfies AlertNotifier : undefined;
        service = createAlertsService({ policy: security.policy, runs, catalog: security.catalog, queries: createQueriesService({ policy: security.policy, catalog: security.catalog, runs }), ...(notifier ? { notifier } : {}) });
      }
      return service;
    }
    const auth = { onRequest: authenticate(context) };
    app.post('/v1/alerts', auth, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const value = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().create(session, identity, request.body, key, { requestId: request.id })));
      return reply.code(201).header('etag', `"${value.revision}"`).header('location', `/v1/alerts/${value.ref.id}`).send(value);
    });
    // Editor run all before alert exists: 202 with Run, like POST /v1/queries; lines exit in GET /v1/results/{run id}.
    app.post('/v1/alerts::preview', auth, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const outcome = await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().preview(session, identity, request.body, key, { requestId: request.id }));
      if (!outcome.ok) throw outcome.refusal;
      const { run } = outcome.value;
      return reply.code(202).header('etag', `"${run.revision}"`).header('location', `/v1/runs/${run.ref.id}`).send(run);
    });
    // Test condition: evaluates the condition about Run all result; read only.
    app.post('/v1/alerts::test', auth, async request =>
      unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().testCondition(session, identity, request.body, { requestId: request.id }))));
    app.get<{ Querystring: ListQuery }>('/v1/alerts', { ...auth, schema: { querystring: listQuery } }, request =>
      withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().list(session, identity, defined({ ...page(request.query), type: request.query.type, owner: request.query.owner, modifiedSince: request.query.modifiedSince, status: request.query.status, parentId: request.query.parentId }), { requestId: request.id })));
    app.get<{ Params: { id: string } }>('/v1/alerts/:id', { ...auth, schema: { params } }, async (request, reply) => {
      const value = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().get(session, identity, request.params.id, { requestId: request.id })));
      return reply.header('etag', `"${value.revision}"`).send(value);
    });
    // Editing (Editor Save): If-Match with the revision read; each edition becomes a version.
    app.patch<{ Params: { id: string } }>('/v1/alerts/:id', { ...auth, schema: { params } }, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const expected = revisionOf(request.headers['if-match']);
      const value = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().update(session, identity, request.params.id, request.body, expected, key, { requestId: request.id })));
      return reply.header('etag', `"${value.revision}"`).send(value);
    });
    app.get<{ Params: { id: string }; Querystring: HistoryQuery }>('/v1/alerts/:id/history', { ...auth, schema: { params, querystring: historyQuery } }, async request =>
      unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().history(session, identity, request.params.id, defined({ ...page(request.query), status: request.query.status, from: request.query.from, to: request.query.to }), { requestId: request.id }))));
    // Version history of the editor and Restore of a version (turns a new version).
    app.get<{ Params: { id: string }; Querystring: PageQuery }>('/v1/alerts/:id/versions', { ...auth, schema: { params, querystring } }, async request =>
      unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().versions(session, identity, request.params.id, page(request.query), { requestId: request.id }))));
    app.post<{ Params: { id: string; version: string } }>('/v1/alerts/:id/versions/:version/restore', { ...auth, schema: { params: versionParams } }, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const expected = revisionOf(request.headers['if-match']);
      if (!isValid('AlertCommand', request.body)) throw new Refusal(400, 'invalid_schema');
      const value = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().restore(session, identity, request.params.id, Number(request.params.version), expected, key, { requestId: request.id })));
      return reply.header('etag', `"${value.revision}"`).send(value);
    });
    for (const [command, state] of [['pause', 'paused'], ['resume', 'enabled']] as const) {
      app.post<{ Params: { id: string } }>(`/v1/alerts/:id/${command}`, { ...auth, schema: { params } }, async (request, reply) => {
        const key = assertIdempotencyKey(request.headers['idempotency-key']);
        const header = request.headers['if-match'];
        if (typeof header !== 'string' || !/^"[1-9][0-9]{0,8}"$/.test(header) || !isValid('AlertCommand', request.body)) throw new Refusal(400, 'invalid_schema');
        const value = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().setState(session, identity, request.params.id, state, Number(header.slice(1, -1)), key, { requestId: request.id })));
        return reply.code(201).header('etag', `"${value.revision}"`).send(value);
      });
    }
    // Run now: an immediate evaluation, recorded in the history as scheduled.
    app.post<{ Params: { id: string } }>('/v1/alerts/:id/evaluations', { ...auth, schema: { params } }, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const header = request.headers['if-match'];
      if (typeof header !== 'string' || !/^"[1-9][0-9]{0,8}"$/.test(header) || !isValid('AlertCommand', request.body)) throw new Refusal(400, 'invalid_schema');
      const value = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => need().evaluateNow(session, identity, request.params.id, Number(header.slice(1, -1)), key, { requestId: request.id })));
      return reply.code(201).send(value);
    });
    if (context.security?.catalog) {
      (context.schedulables ??= []).push({ kind: 'alerts', tick: (session, ctx) => need().tick(session, ctx) });
    }
  },
};
export default alerts;
