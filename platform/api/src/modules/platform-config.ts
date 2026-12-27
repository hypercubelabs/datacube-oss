// Platform configuration (DAT-179 T7): Tess model, Decision API, e-mail and OAuth apps. Only the installation administrator (`installation_admins` role), never the
// workspace admin, delegated token or service account. Secret never comes out: the answer brings only `secretConfigured`.
import { Refusal, isValid } from '@datacube/contracts-ts';
import { platformVault } from '@datacube/secrets';
import { createPlatformConfig } from '@datacube/settings';
import type { PlatformConfig } from '@datacube/settings';
import type { ApiModule } from '../module.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';

const keyParams = { type: 'object', required: ['key'], properties: { key: { type: 'string', pattern: '^[a-z0-9][a-z0-9_.-]{0,95}$' } } } as const;
const body = <T>(name: 'PlatformConfigSetRequest' | 'PlatformConfigRevokeRequest' | 'PlatformConfigRollbackRequest', value: unknown): T => {
  if (!isValid(name, value)) throw new Refusal(400, 'invalid_schema', [{ field: 'body', reason: 'invalid' }]);
  return value as T;
};

const platformConfigModule: ApiModule = {
  name: 'platform-config',
  register(app, context) {
    let config: PlatformConfig | undefined;
    const service = (): PlatformConfig => {
      if (!context.secrets) throw new Refusal(503, 'dependency_unavailable');
      return config ??= createPlatformConfig({ vault: platformVault(context.secrets) });
    };
    // Human authenticated by the session (without delegation): the final authorization is the role of the installation, conferred on the service.
    const run = <T>(request: Parameters<typeof withIdentity>[1], fn: (s: any, actor: any, cfg: PlatformConfig) => Promise<T>) =>
      withIdentity(context, request, sessionRequirement, async ({ session, identity }) => {
        if (identity.delegate) throw new Refusal(403, 'forbidden');
        return fn(session, identity.principal, service());
      });
    const params = { params: keyParams };

    app.get('/v1/platform-config', { onRequest: authenticate(context) }, async req => run(req, (s, actor, cfg) => cfg.list(s, actor)));
    app.put<{ Params: { key: string } }>('/v1/platform-config/:key', { onRequest: authenticate(context), schema: params }, async req => {
      const input = body<{ value: string; expectedVersion: number }>('PlatformConfigSetRequest', req.body);
      return run(req, (s, actor, cfg) => cfg.set(s, actor, req.id, req.params.key, input));
    });
    app.post<{ Params: { key: string } }>('/v1/platform-config/:key/revoke', { onRequest: authenticate(context), schema: params }, async req => {
      const input = body<{ expectedVersion: number }>('PlatformConfigRevokeRequest', req.body);
      return run(req, (s, actor, cfg) => cfg.revoke(s, actor, req.id, req.params.key, input.expectedVersion));
    });
    app.post<{ Params: { key: string } }>('/v1/platform-config/:key/rollback', { onRequest: authenticate(context), schema: params }, async req => {
      const input = body<{ toVersion: number; expectedVersion: number }>('PlatformConfigRollbackRequest', req.body);
      return run(req, (s, actor, cfg) => cfg.rollback(s, actor, req.id, req.params.key, input.toVersion, input.expectedVersion));
    });
    app.get<{ Params: { key: string } }>('/v1/platform-config/:key/history', { onRequest: authenticate(context), schema: params }, async req => run(req, (s, actor, cfg) => cfg.history(s, actor, req.params.key)));
  },
};
export default platformConfigModule;
