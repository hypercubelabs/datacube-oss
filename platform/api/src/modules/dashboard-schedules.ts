import { Refusal, isValid } from '@datacube/contracts-ts';
import { assertIdempotencyKey, unwrap } from '@datacube/catalog';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';
import type { ApiModule } from '../module.ts';
import { dashboardsServiceFor, schedulerConfigured } from './dashboards.ts';

// R4A (DAT-276, DSH-18): Edit from the dashboard and Subscribe/Unsubscribe agenda of those who read only, as in the reference. Same dashboard service
// from the dashboard module (dashboardsServiceFor); this module only adds the three routes.
const id = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$' };
const params = { type: 'object', properties: { id }, required: ['id'], additionalProperties: false };
function revision(header: unknown): number {
  if (typeof header !== 'string' || !/^"[1-9][0-9]{0,8}"$/.test(header)) throw new Refusal(400, 'invalid_schema', [{ field: 'if-match', reason: 'invalid' }]);
  return Number(header.slice(1, -1));
}
const dashboardSchedules: ApiModule = {
  name: 'dashboard-schedules',
  register(app, context) {
    const auth = { onRequest: authenticate(context) };
    // Edit: cron, spindle, subscribers and Custom email subject, with If-Match of the schedule revision (the same as pause, resume and delete).
    app.put<{ Params: { id: string } }>('/v1/dashboards/:id/schedules', { ...auth, schema: { params } }, async (request, reply) => {
      schedulerConfigured(context);
      const expected = revision(request.headers['if-match']), key = assertIdempotencyKey(request.headers['idempotency-key']);
      const value = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => dashboardsServiceFor(context).updateSchedule(session, identity, request.params.id, request.body, expected, key, { requestId: request.id })));
      return reply.header('etag', `"${value.revision}"`).send(value);
    });
    // Subscribe and Unsubscribe of the person himself, for whom he reads the published dashboard (Can view); empty body.
    for (const [command, subscribed] of [['subscribe', true], ['unsubscribe', false]] as const) app.post<{ Params: { id: string } }>(`/v1/dashboards/:id/schedules/${command}`, { ...auth, schema: { params } }, async (request, reply) => {
      if (!isValid('DashboardScheduleCommand', request.body)) throw new Refusal(400, 'invalid_schema');
      const expected = revision(request.headers['if-match']), key = assertIdempotencyKey(request.headers['idempotency-key']);
      const value = unwrap(await withIdentity(context, request, sessionRequirement, ({ session, identity }) => dashboardsServiceFor(context).setSubscription(session, identity, request.params.id, subscribed, expected, key, { requestId: request.id })));
      return reply.code(201).header('etag', `"${value.revision}"`).send(value);
    });
  },
};
export default dashboardSchedules;
