// Git folders and person's Git credentials (DAT-248, WSP-01/SQL-09; the reference product Git folders and Linked accounts).
// The token of the credentials goes to the installation safe (context.secrets, reserved git prefix.) and never returns in response, log or audit.
// The network to the provider leaves only by the gateway configured by the operator (DATACUBE_GIT_EGRESS_PROXY) and only for the released hosts (DATACUBE_GIT_HOSTS).
import { assertIdempotencyKey } from '@datacube/catalog';
import { Refusal } from '@datacube/contracts-ts';
import { gitVault } from '@datacube/secrets';
import type { ApiModule, ApiContext } from '../module.ts';
import type { SecurityRuntime } from '../auth.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';
import { createGitCredentials } from '../git/credentials.ts';
import { createGitFolders } from '../git/folders.ts';
import { gitNetworkFromEnv } from '../git/transport.ts';

const revision = (value: unknown): number => {
  if (typeof value !== 'string' || !/^"[1-9][0-9]{0,8}"$/.test(value)) throw new Refusal(400, 'invalid_schema', [{ field: 'if-match', reason: 'invalid' }]);
  return Number(value.slice(1, -1));
};
type Action = 'pull' | 'checkout' | 'branches' | 'commit' | 'reset';

const gitFolders: ApiModule = {
  name: 'git-folders',
  register(app, context: ApiContext) {
    const options = { onRequest: authenticate(context) };
    const network = context.gitNetwork !== undefined ? context.gitNetwork : gitNetworkFromEnv(process.env);
    const credentials = (security: SecurityRuntime) => createGitCredentials({ vault: context.secrets ? gitVault(context.secrets) : null, policy: security.policy });
    const folders = (security: SecurityRuntime) => createGitFolders(context, security, { network, credentials: credentials(security) });
    const ctx = (request: { id: string }) => ({ requestId: request.id });

    app.get('/v1/git-credentials', options, async request =>
      withIdentity(context, request, sessionRequirement, ({ security, session, identity }) => credentials(security).list(session, identity)));
    app.post('/v1/git-credentials', options, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const doc = await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) => credentials(security).create(session, identity, request.body, key, ctx(request)));
      return reply.code(201).header('etag', `"${doc.revision}"`).send(doc);
    });
    app.patch<{ Params: { id: string } }>('/v1/git-credentials/:id', options, async (request, reply) => {
      const expected = revision(request.headers['if-match']);
      const doc = await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) => credentials(security).update(session, identity, request.params.id, request.body, expected, ctx(request)));
      return reply.header('etag', `"${doc.revision}"`).send(doc);
    });
    app.delete<{ Params: { id: string } }>('/v1/git-credentials/:id', options, async request => {
      const expected = revision(request.headers['if-match']);
      return withIdentity(context, request, sessionRequirement, ({ security, session, identity }) => credentials(security).remove(session, identity, request.params.id, expected, ctx(request)));
    });

    app.get<{ Querystring: { containing?: string } }>('/v1/git-folders', options, async request => {
      const containing = request.query.containing;
      if (typeof containing !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(containing)) throw new Refusal(400, 'invalid_schema', [{ field: 'containing', reason: 'invalid' }]);
      return withIdentity(context, request, sessionRequirement, ({ security, session, identity }) => folders(security).containing(session, identity, containing, ctx(request)));
    });
    app.post('/v1/git-folders', options, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const doc = await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) => folders(security).create(session, identity, request.body, key, ctx(request)));
      return reply.code(201).header('etag', `"${doc.revision}"`).send(doc);
    });
    app.get<{ Params: { id: string } }>('/v1/git-folders/:id', options, async (request, reply) => {
      const doc = await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) => folders(security).get(session, identity, request.params.id, ctx(request)));
      return reply.header('etag', `"${doc.revision}"`).send(doc);
    });
    app.get<{ Params: { id: string } }>('/v1/git-folders/:id/branches', options, async request =>
      withIdentity(context, request, sessionRequirement, ({ security, session, identity }) => folders(security).branches(session, identity, request.params.id, ctx(request))));
    const methods = { pull: 'pull', checkout: 'checkout', branches: 'createBranch', commit: 'commit', reset: 'reset' } as const;
    for (const action of Object.keys(methods) as Action[]) {
      app.post<{ Params: { id: string } }>(`/v1/git-folders/:id/${action}`, options, async (request, reply) => {
        const key = assertIdempotencyKey(request.headers['idempotency-key']), expected = revision(request.headers['if-match']);
        const result = await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) => folders(security)[methods[action]](session, identity, request.params.id, request.body ?? {}, expected, key, ctx(request)));
        return reply.header('etag', `"${result.folder.revision}"`).send(result);
      });
    }
  },
};
export default gitFolders;
