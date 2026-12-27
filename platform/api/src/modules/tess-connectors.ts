import type { FastifyRequest } from 'fastify';
import { Refusal } from '@datacube/contracts-ts';
import type { WithScope } from '@datacube/ai-router';
import { auditDenied, completeConnection, connectorProviderOf, disconnectConnector, isConnectorAdmin, listConnectorSettings, listConnectors, putConnectorApp, putConnectorEnabled, startConnection } from '@datacube/ai-tess';
import type { ConnectorRuntime } from '@datacube/ai-tess';
import { connectorRuntimeFor } from '../tess-runtime.ts';
import type { ApiModule } from '../module.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';

// DAT-207 T4.5b: Reading work connectors (Gmail, Calendar, Drive, GitHub, Slack, Microsoft 365, Atlassian). The person connects his own account by OAuth (PKCE, state signed); the admin connects the connector
// and guard the OAuth app (client secret in the vault, write-only). No response brings token or secret; admin refusal is audited before 403.
const byProvider = { type: 'object', properties: { provider: { type: 'string', enum: ['gmail', 'calendar', 'drive', 'github', 'slack', 'microsoft', 'atlassian'] } }, required: ['provider'], additionalProperties: false };
const callbackQuery = { type: 'object', properties: { code: { type: 'string', maxLength: 2048 }, state: { type: 'string', maxLength: 512 }, error: { type: 'string', maxLength: 200 }, scope: { type: 'string', maxLength: 1024 }, authuser: { type: 'string', maxLength: 20 }, prompt: { type: 'string', maxLength: 40 }, hd: { type: 'string', maxLength: 200 }, error_description: { type: 'string', maxLength: 500 }, error_uri: { type: 'string', maxLength: 500 }, session_state: { type: 'string', maxLength: 200 } }, additionalProperties: false };

const tessConnectors: ApiModule = {
  name: 'tess-connectors',
  register(app, context) {
    const runtime = (): ConnectorRuntime => { const rt = connectorRuntimeFor(context); if (!rt) throw new Refusal(503, 'dependency_unavailable'); return rt; };
    const auth = (request: FastifyRequest): WithScope => fn => withIdentity(context, request, sessionRequirement, ({ session, identity }) => fn({ session, identity }));
    const admin = async <T>(r: FastifyRequest, operation: string, fn: (scope: Parameters<Parameters<WithScope>[0]>[0]) => Promise<T>): Promise<T> => {
      const result = await withIdentity(context, r, sessionRequirement, async ({ session, identity }) => {
        if (!isConnectorAdmin(identity)) { await auditDenied(session, identity, operation, r.id); return null; }
        return { value: await fn({ session, identity }) };
      });
      if (!result) throw new Refusal(403, 'forbidden');
      return result.value;
    };
    const person = <T>(r: FastifyRequest, fn: (scope: Parameters<Parameters<WithScope>[0]>[0]) => Promise<T>): Promise<T> => auth(r)(fn);

    app.get('/v1/tess/connectors', { onRequest: authenticate(context) }, async r => person(r, ({ session, identity }) => listConnectors(session, identity)));
    app.get('/v1/tess/connector-settings', { onRequest: authenticate(context) }, async r => admin(r, 'tess.connectors.read', ({ session, identity }) => listConnectorSettings(session, identity.principal.workspaceId)));
    app.put<{ Params: { provider: string } }>('/v1/tess/connector-settings/:provider/app', { onRequest: authenticate(context), schema: { params: byProvider } }, async r =>
      admin(r, 'tess.connectors.write', ({ session, identity }) => putConnectorApp(session, identity, connectorProviderOf(r.params.provider), r.body, r.id, runtime())));
    app.put<{ Params: { provider: string } }>('/v1/tess/connector-settings/:provider/enabled', { onRequest: authenticate(context), schema: { params: byProvider } }, async r =>
      admin(r, 'tess.connectors.write', ({ session, identity }) => putConnectorEnabled(session, identity, connectorProviderOf(r.params.provider), r.body, r.id)));
    app.get<{ Params: { provider: string } }>('/v1/work-connections/:provider/start', { onRequest: authenticate(context), schema: { params: byProvider } }, async r =>
      person(r, ({ session, identity }) => startConnection(session, identity, connectorProviderOf(r.params.provider), r.id, runtime())));
    app.get<{ Params: { provider: string }; Querystring: { code?: string; state?: string; error?: string } }>('/v1/work-connections/:provider/callback', { onRequest: authenticate(context), schema: { params: byProvider, querystring: callbackQuery } }, async (r, reply) => {
      const provider = connectorProviderOf(r.params.provider), controller = new AbortController();
      r.raw.socket?.once('close', () => controller.abort());
      const result = await completeConnection(auth(r), provider, { ...(r.query.code ? { code: r.query.code } : {}), ...(r.query.state ? { state: r.query.state } : {}), ...(r.query.error ? { error: r.query.error } : {}) }, r.id, runtime(), controller.signal);
      if (String(r.headers.accept ?? '').includes('application/json') && !String(r.headers.accept).includes('text/html')) return { connectorId: provider, connected: result.connected };
      // Returns to the connector screen; the result goes on the query (no token or code) and the screen shows it and wipes it.
      return reply.redirect(`/?connector=${provider}&result=${result.connected ? 'connected' : 'denied'}#/one/tools/connections`, 302);
    });
    app.delete<{ Params: { provider: string } }>('/v1/work-connections/:provider', { onRequest: authenticate(context), schema: { params: byProvider } }, async r => {
      const controller = new AbortController();
      r.raw.socket?.once('close', () => controller.abort());
      return disconnectConnector(auth(r), connectorProviderOf(r.params.provider), r.id, runtime(), controller.signal);
    });
  },
};
export default tessConnectors;
