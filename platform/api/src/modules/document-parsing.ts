import { assertIdempotencyKey, unwrap } from '@datacube/catalog';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';
import { documentParsingFor } from '../document-parsing-runtime.ts';
import type { ApiModule } from '../module.ts';

type Query = { limit?: string; cursor?: string };
const base = '/v1/document-parsing-jobs';
const module: ApiModule = {
  name: 'document-parsing',
  register(app, context) {
    const auth = { onRequest: authenticate(context) };
    const query = { type: 'object', additionalProperties: false, properties: { limit: { type: 'string', pattern: '^[1-9][0-9]{0,2}$' }, cursor: { type: 'string', minLength: 1, maxLength: 2048 } } } as const;
    app.post(base, auth, async (r, reply) => {
      const key = assertIdempotencyKey(r.headers['idempotency-key']);
      const job = unwrap(await withIdentity(context, r, sessionRequirement, ({ session, identity }) => documentParsingFor(context).create(session, identity, r.body, key, { requestId: r.id })));
      return reply.code(201).header('location', `${base}/${encodeURIComponent(job.id)}`).send(job);
    });
    app.get<{ Querystring: Query }>(base, { ...auth, schema: { querystring: query } }, async r =>
      unwrap(await withIdentity(context, r, sessionRequirement, ({ session, identity }) => documentParsingFor(context).list(session, identity, { ...r.query.cursor ? { cursor: r.query.cursor } : {}, ...r.query.limit === undefined ? {} : { limit: Number(r.query.limit) } }, { requestId: r.id }))));
    app.get<{ Params: { id: string } }>(`${base}/:id`, auth, async r =>
      unwrap(await withIdentity(context, r, sessionRequirement, ({ session, identity }) => documentParsingFor(context).get(session, identity, r.params.id, { requestId: r.id }))));
  },
};
export default module;
