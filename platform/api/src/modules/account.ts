// Account console (R5D): the account is the installation. GET /v1/account tells who opens the console which account roles it has;
// /v1/account/roles lists, grants and takes the Account admin role (installer, fundacao.installation_admins).
// Only the human session itself: API token and delegation do not manage the account. No role: 403 with motive.
import { Refusal, isValid } from '@datacube/contracts-ts';
import { accountFeatureHistory, accountSummary, grantAccountRole, listAccountRoles, readAccountFeatures, revokeAccountRole, setAccountFeature } from '@datacube/settings';
import { assertIdempotencyKey } from '@datacube/catalog';
import type { Principal } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { Requirement } from '@datacube/identity';
import type { FastifyRequest } from 'fastify';
import type { ApiModule } from '../module.ts';
import { assignWorkspaceAdmin, createAccountWorkspace, deleteAccountWorkspace, listAccountWorkspaces, readAccountWorkspace, renameAccountWorkspace } from './account-workspaces.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';

const member = {
  type: 'object', required: ['role', 'subjectId'], additionalProperties: false,
  properties: { role: { type: 'string', pattern: '^[a-z_]{1,32}$' }, subjectId: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$' } },
} as const;

const match = (h: unknown): number => {
  if (typeof h !== 'string' || !/^"(0|[1-9][0-9]{0,8})"$/.test(h)) throw new Refusal(400, 'invalid_schema', [{ field: 'if-match', reason: h === undefined ? 'required' : 'invalid' }]);
  return Number(h.slice(1, -1));
};

const workspaceParams = {
  type: 'object', required: ['id'], properties: { id: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$' } },
} as const;
const adminParams = {
  type: 'object', required: ['id', 'subjectId'], properties: { ...workspaceParams.properties, subjectId: member.properties.subjectId },
} as const;

const account: ApiModule = {
  name: 'account',
  register(app, context) {
    const auth = { onRequest: authenticate(context) };
    // Account routes: resolve identity without holding the active workspace line (see Requirement.workspaceLock); which saves to
    // a target workspace (PUT admins) explicitly holds the DELE line before the other locks.
    const accountRequirement: Requirement = { ...sessionRequirement, workspaceLock: 'none' };
    const run = <T>(req: FastifyRequest, fn: (s: TenantSession, actor: Principal) => Promise<T>) =>
      withIdentity(context, req, accountRequirement, async ({ session, identity }) => {
        if (identity.delegate) throw new Refusal(403, 'forbidden');
        return fn(session, identity.principal);
      });
    app.get('/v1/account', auth, async (req, reply) => reply.header('cache-control', 'no-store').send(await run(req, accountSummary)));
    app.get('/v1/account/features', auth, async (req, reply) => { const v = await run(req, readAccountFeatures); return reply.header('cache-control', 'no-store').header('etag', `"${v.revision}"`).send(v); });
    app.get('/v1/account/features/history', auth, async (req, reply) => reply.header('cache-control', 'no-store').send(await run(req, accountFeatureHistory)));
    app.put('/v1/account/features', auth, async (req, reply) => {
      const key = assertIdempotencyKey(req.headers['idempotency-key']), expected = match(req.headers['if-match']);
      if (!isValid('AccountFeatureRequest', req.body)) throw new Refusal(400, 'invalid_schema', [{ field: 'body', reason: 'invalid' }]);
      const v = await run(req, (s, actor) => setAccountFeature(s, actor, req.id, req.body as any, expected, key));
      return reply.header('etag', `"${v.revision}"`).send(v);
    });
    // Account Workspaces (DAT-248, 3c slice). Only the human account admin session; is left out of api-token-routes.ts on purpose.
    const etag = (r: { revision: number }) => `"${r.revision}"`;
    app.get('/v1/account/workspaces', auth, async (req, reply) => reply.header('cache-control', 'no-store').send(await run(req, listAccountWorkspaces)));
    app.post('/v1/account/workspaces', auth, async (req, reply) => {
      const key = assertIdempotencyKey(req.headers['idempotency-key']);
      if (!isValid('AccountWorkspaceRequest', req.body)) throw new Refusal(400, 'invalid_schema', [{ field: 'body', reason: 'invalid' }]);
      const v = await run(req, (s, actor) => createAccountWorkspace(s, actor, req.id, req.body as any, key));
      return reply.code(201).header('etag', etag(v)).header('location', `/v1/account/workspaces/${v.workspaceId}`).send(v);
    });
    app.get<{ Params: { id: string } }>('/v1/account/workspaces/:id', { ...auth, schema: { params: workspaceParams } }, async (req, reply) => {
      const v = await run(req, (s, actor) => readAccountWorkspace(s, actor, req.params.id));
      return reply.header('cache-control', 'no-store').header('etag', etag(v)).send(v);
    });
    app.patch<{ Params: { id: string } }>('/v1/account/workspaces/:id', { ...auth, schema: { params: workspaceParams } }, async (req, reply) => {
      const key = assertIdempotencyKey(req.headers['idempotency-key']), expected = match(req.headers['if-match']);
      if (!isValid('AccountWorkspaceRequest', req.body)) throw new Refusal(400, 'invalid_schema', [{ field: 'body', reason: 'invalid' }]);
      const v = await run(req, (s, actor) => renameAccountWorkspace(s, actor, req.id, req.params.id, req.body as any, expected, key));
      return reply.header('etag', etag(v)).send(v);
    });
    app.delete<{ Params: { id: string } }>('/v1/account/workspaces/:id', { ...auth, schema: { params: workspaceParams } }, async (req, reply) => {
      const key = assertIdempotencyKey(req.headers['idempotency-key']), expected = match(req.headers['if-match']);
      await run(req, (s, actor) => deleteAccountWorkspace(s, actor, req.id, req.params.id, expected, key));
      return reply.code(204).send();
    });
    app.put<{ Params: { id: string; subjectId: string } }>('/v1/account/workspaces/:id/admins/:subjectId', { ...auth, schema: { params: adminParams } }, async req => {
      const key = assertIdempotencyKey(req.headers['idempotency-key']);
      if (req.body !== undefined && req.body !== null && !(typeof req.body === 'object' && !Object.keys(req.body as object).length)) throw new Refusal(400, 'invalid_schema');
      return run(req, (s, actor) => assignWorkspaceAdmin(s, actor, req.id, req.params.id, req.params.subjectId, key));
    });
    app.get('/v1/account/roles', auth, async (req, reply) => reply.header('cache-control', 'no-store').send(await run(req, listAccountRoles)));
    app.put<{ Params: { role: string; subjectId: string } }>('/v1/account/roles/:role/members/:subjectId', { ...auth, schema: { params: member } }, async req => {
      assertIdempotencyKey(req.headers['idempotency-key']);
      if (req.body !== undefined && req.body !== null && !(typeof req.body === 'object' && !Object.keys(req.body as object).length)) throw new Refusal(400, 'invalid_schema');
      return run(req, (s, actor) => grantAccountRole(s, actor, req.id, req.params.role, req.params.subjectId));
    });
    app.delete<{ Params: { role: string; subjectId: string } }>('/v1/account/roles/:role/members/:subjectId', { ...auth, schema: { params: member } }, async req => {
      assertIdempotencyKey(req.headers['idempotency-key']);
      return run(req, (s, actor) => revokeAccountRole(s, actor, req.id, req.params.role, req.params.subjectId));
    });
  },
};
export default account;
