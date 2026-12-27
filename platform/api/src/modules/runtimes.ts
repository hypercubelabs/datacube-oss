import { Refusal } from '@datacube/contracts-ts';
import { getRuntimeVersion, listRuntimeVersions } from '@datacube/runs';
import type { ApiModule } from '../module.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';

const identifier = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$' };
const runtimes: ApiModule = {
  name: 'runtimes',
  register(app, context) {
    app.get('/v1/runtimes', { onRequest: authenticate(context), schema: { querystring: { type: 'object', additionalProperties: false } } }, request => withIdentity(context, request, sessionRequirement, ({ session, identity }) => listRuntimeVersions(session, identity.principal.workspaceId)));
    app.get<{ Params: { name: string; version: string } }>('/v1/runtimes/:name/versions/:version', { onRequest: authenticate(context), schema: { params: { type: 'object', required: ['name', 'version'], additionalProperties: false, properties: { name: identifier, version: identifier } } } }, request => withIdentity(context, request, sessionRequirement, async ({ session, identity }) => {
      const result = await getRuntimeVersion(session, identity.principal.workspaceId, { name: request.params.name, version: request.params.version });
      if (!result) throw new Refusal(404, 'not_found');
      return result;
    }));
  },
};
export default runtimes;
