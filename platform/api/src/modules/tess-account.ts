import { randomUUID } from 'node:crypto';
import { Denied, unwrap } from '@datacube/catalog';
import { Refusal } from '@datacube/contracts-ts';
import { RouteRefusal, refusalOf } from '@datacube/ai-router';
import type { FastifyRequest } from 'fastify';
import type { ApiModule } from '../module.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';
import type { IdentityScope } from '../auth.ts';
import { workspaceAdminGate } from '../admin-gate.ts';
import { accountFlows, accountModel, exchangeTessCode, lockAccount, saveAccount, tessEgress, tessOrigin } from '../tess-account.ts';

const root = '/v1/tess/connection';
const cookieName = 'dc_tess_connect';

export function tessAccountModule(exchange = exchangeTessCode): ApiModule {
  return {name: 'tess-account', register(app, context) {
    const flows = accountFlows();
    const origin = process.env.DATACUBE_BROWSER_ORIGIN ?? 'http://127.0.0.1:8470';
    const cookie = (value: string, ttl: number) =>
      `${cookieName}=${value}; Path=${root}; HttpOnly; SameSite=Strict; Max-Age=${ttl}${origin.startsWith('https:') ? '; Secure' : ''}`;
    const auth = {onRequest: authenticate(context)};
    const router = () => {
      if (!context.models) throw new Refusal(503, 'dependency_unavailable');
      return context.models;
    };
    const admin = async <T>(req: FastifyRequest, operation: 'read' | 'write', fn: (scope: IdentityScope) => Promise<T>) => {
      try {
        return unwrap(await withIdentity(context, req, sessionRequirement, async scope => {
          const {session, identity, security} = scope;
          if (identity.principal.subjectKind !== 'human' || !await workspaceAdminGate(session, identity, security.policy, req.id, 'tess.account.' + operation, operation)) {
            return new Denied(403, 'forbidden');
          }
          return fn(scope);
        }));
      } catch (error) {
        if (error instanceof RouteRefusal) throw refusalOf(error);
        throw error;
      }
    };

    app.get(root, auth, async req => admin(req, 'read', async ({session, identity}) => {
      const provider = await router().getProvider(session, identity, accountModel, {requestId:req.id});
      return {connected: !(provider instanceof Denied) && provider.endpoint === tessOrigin + '/v1' && provider.allowed && !!provider.credential};
    }));

    app.post(root + '/start', auth, async (req, reply) => {
      const returnTo = (req.body as {returnTo?: string})?.returnTo;
      if (returnTo !== 'onboarding' && returnTo !== 'settings') throw new Refusal(400, 'invalid_schema');
      const flow = await admin(req, 'write', async ({identity}) => {
        tessEgress();
        return flows.start(identity.principal, origin, returnTo);
      });
      return reply.header('cache-control', 'no-store').header('set-cookie', cookie(flow.browser, 600)).send({url:flow.url});
    });

    app.post(root + '/finish', {...auth, bodyLimit:4096}, async (req, reply) => {
      const {state, code, error, callback} = (req.body ?? {}) as Record<string, unknown>;
      const denied = error === 'access_denied' && code == null;
      const approved = error == null && typeof code === 'string' && /^tcc_[\w-]{12,250}$/.test(code);
      if (typeof state !== 'string' || !/^[\w-]{43}$/.test(state) || typeof callback !== 'string' || !(approved || denied)) {
        throw new Refusal(400, 'invalid_schema');
      }
      const cookies = (req.headers.cookie ?? '').split(';').map(x => x.trim()).filter(x => x.startsWith(cookieName + '='));
      const browser = cookies.length === 1 ? cookies[0]!.slice(cookieName.length + 1) : '';
      const result = await admin(req, 'write', async scope => {
        await lockAccount(scope);
        const flow = flows.consume(scope.identity.principal, state, browser, callback);
        if (denied) return {connected:false, returnTo:flow.returnTo};
        const key = await exchange(flow, code as string).catch(() => {
          throw new Refusal(503, 'dependency_unavailable', [], {message:'Tess could not complete authorization. Connect again.'});
        });
        await saveAccount(router(), scope, key, req.id);
        return {connected:true, returnTo:flow.returnTo};
      });
      return reply.header('cache-control', 'no-store').header('set-cookie', cookie('', 0)).send(result);
    });

    app.delete(root, auth, async req => admin(req, 'write', async scope => {
      await lockAccount(scope);
      const {session, identity} = scope;
      const service = router(), ctx = {requestId:req.id};
      const provider = await service.getProvider(session, identity, accountModel, ctx);
      if (!(provider instanceof Denied) && provider.credential) {
        unwrap(await service.reviseProvider(session, identity, accountModel, {
          id:accountModel, kind:'hosted', endpoint:tessOrigin + '/v1', regions:provider.regions,
          retention:provider.retention, allowed:false, apiKey:null,
        }, provider.revision, randomUUID(), ctx));
      }
      flows.cancelWorkspace(identity.principal);
      return {connected:false};
    }));
  }};
}

export const tessAccount = tessAccountModule();
