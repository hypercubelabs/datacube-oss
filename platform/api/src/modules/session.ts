// GET /v1/session: Caller Main, mounted on the server from the token and membership.
import { assertValid } from '@datacube/contracts-ts';
import type { Session } from '@datacube/contracts-ts';
import { currentPolicyVersion } from '@datacube/policy';
import { listMemberWorkspaces } from '@datacube/identity';
import type { ApiModule } from '../module.ts';
import { readWorkspaceSettings } from '../../../settings/src/service.ts';
import { docsUrl } from '../../../settings/src/platform-config.ts';
import { authenticate, isApiAuthenticated, sessionRequirement, withIdentity } from '../auth.ts';

const session: ApiModule = {
  name: 'session',
  register(app, context) {
    app.get('/v1/session', { onRequest: authenticate(context) }, async request =>
      withIdentity(context, request, sessionRequirement, async ({ security, session: tx, identity }) =>
        assertValid<Session>('Session', {
          principal: identity.principal,
          policyVersion: await currentPolicyVersion(tx, identity.principal.workspaceId, security.policy.versionKey),
          // DAT-248 (slice 4): only the workspaces where the person has active membership, and the asset of this request.
          activeWorkspaceId: identity.principal.workspaceId,
          workspaces: await listMemberWorkspaces(tx, identity.principal.subjectId),
          authentication: isApiAuthenticated(request) ? 'api-token' : 'oidc',
          issuer: security.identity.config.issuer,
          // The workspace name appears at the top and in Account Console for every member; only the full configuration is administrator.
          ...await (async () => { const w = await readWorkspaceSettings(tx, identity.principal.workspaceId);
            // Label, date and time formats and standard catalog (DAT-272) are valid for every member; the rest of the configuration is still only from the administrator.
            // DAT-248 (E6-19, E6-20): also the Plotly bar, portals and documentation address (Help center).
            return { workspaceName: w.name, workspaceDefaults: { label: w.label, dateFormat: w.dateFormat, timeFormat: w.timeFormat, defaultCatalog: w.defaultCatalog, dashboardTheme: w.dashboardTheme,
              plotlyToolbar: w.plotlyToolbar, ideasPortal: w.ideasPortal, helpCenter: w.helpCenter }, docsUrl: await docsUrl(tx) }; })(),
        })));
  },
};

export default session;
