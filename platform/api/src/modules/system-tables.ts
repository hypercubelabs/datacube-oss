// Datacube system tables (DAT-248, CON-12, slice 2): system.ai.gateway_usage is the use of AI Gateway of this workspace, read from the gateway's
// own record (tess.invocations: only metadata of use, never prompt, answer or key; RLS per tenant and by workspace is valid for all reading).
// metastore admin leem; the others receive 403. Also guard the connection of the "Anthropic/OpenAI usage" card (key encrypted in the vault); the call to the provider is from the slice 3.
import { randomUUID } from 'node:crypto';
import { record } from '@datacube/audit';
import { assertIdempotencyKey, beginIdempotent, finishIdempotent, isMetastoreAdmin } from '@datacube/catalog';
import { assertValid, digest, isValid, Refusal } from '@datacube/contracts-ts';
import type { AiGatewayUsagePage, AiUsageConnection, AiUsageConnectionPage, AiUsageConnectionRequest, AiUsageConnectionTest, SystemTableList } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { publishPolicy } from '@datacube/policy';
import { GATEWAY_USAGE_COLUMNS, GATEWAY_USAGE_TABLE, INFERENCE_PAYLOAD_COLUMNS, gatewayUsagePage } from '@datacube/queries';
import type { ApiModule } from '../module.ts';
import { workspaceAdminGate } from '../admin-gate.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';

/** Workspace administrator or admin metastore. Gate denial is already audited. */
export async function canReadSystemTables(session: TenantSession, identity: ResolvedIdentity, policy: Parameters<typeof workspaceAdminGate>[2], requestId: string): Promise<boolean> {
  if (!identity.delegate && await isMetastoreAdmin(session, identity)) return true;
  return await workspaceAdminGate(session, identity, policy, requestId, 'operacao.system-tables.read', 'read') !== null;
}

const forbidden = () => new Refusal(403, 'forbidden');
const limitOf = (value: unknown): number => {
  if (value === undefined) return 100;
  const n = typeof value === 'string' && /^[0-9]{1,4}$/.test(value) ? Number(value) : NaN;
  if (!Number.isInteger(n) || n < 1 || n > 1000) throw new Refusal(400, 'invalid_schema', [{ field: 'limit', reason: 'invalid' }]);
  return n;
};

interface ConnectionRow { connection_id: string; provider: 'anthropic' | 'openai'; name: string; secret_ref: { id: string }; created_at: Date }
const view = (r: ConnectionRow): AiUsageConnection => ({ id: r.connection_id, provider: r.provider, name: r.name, secretNames: ['admin_api_key'], createdAt: r.created_at.toISOString() });
const SELECT = 'SELECT connection_id,provider,name,secret_ref,created_at FROM dados.ai_usage_connections WHERE tenant_id=$1 AND workspace_id=$2';

const systemTables: ApiModule = {
  name: 'system-tables',
  register(app, context) {
    const auth = { onRequest: authenticate(context) };
    // The list is that of Catalog Explorer: anyone who cannot read gets the empty list (the system catalog does not appear).
    app.get('/v1/system-tables', auth, req => withIdentity(context, req, sessionRequirement, async ({ security, session, identity }): Promise<SystemTableList> => {
      const readable = await canReadSystemTables(session, identity, security.policy, req.id);
      return assertValid<SystemTableList>('SystemTableList', { items: readable ? [{ catalog: 'system', schema: 'ai', name: 'gateway_usage', comment: 'Usage of the Datacube AI Gateway: one row per request, with tokens, status and caller. Never contains prompts, answers or keys.', columns: [...GATEWAY_USAGE_COLUMNS], readable: true }, { catalog: 'system', schema: 'ai', name: 'inference_payload', comment: 'Request and response of the serving endpoints that turned on Inference table in Edit AI Gateway. Cut at 8000 characters, secrets redacted, kept 30 days.', columns: [...INFERENCE_PAYLOAD_COLUMNS], readable: true }] : [] });
    }));
    app.get('/v1/system-tables/ai/gateway_usage', auth, req => withIdentity(context, req, sessionRequirement, async ({ security, session, identity }) => {
      const limit = limitOf((req.query as Record<string, unknown> | undefined)?.limit);
      if (!await canReadSystemTables(session, identity, security.policy, req.id)) throw forbidden();
      return assertValid<AiGatewayUsagePage>('AiGatewayUsagePage', await gatewayUsagePage(session, identity.principal.workspaceId, limit));
    }));

    // CON-12 card: form -> connection to the encrypted key -> test with closed credential code.
    app.post('/v1/ai-usage-connections', auth, async (req, reply) => {
      const key = assertIdempotencyKey(req.headers['idempotency-key']);
      if (!isValid('AiUsageConnectionRequest', req.body)) throw new Refusal(400, 'invalid_schema');
      const body = req.body as AiUsageConnectionRequest;
      const result = await withIdentity(context, req, sessionRequirement, async ({ security, session, identity }): Promise<AiUsageConnection> => {
        const p = identity.principal;
        if (!await canReadSystemTables(session, identity, security.policy, req.id)) throw forbidden();
        if (!context.secrets?.isOpen) throw new Refusal(503, 'dependency_unavailable');
        const op = 'ai-usage.connection.create', d = digest({ workspaceId: p.workspaceId, provider: body.provider, name: body.name, key: 'supplied' });
        const started = await beginIdempotent<AiUsageConnection>(session, p.subjectId, op, key, d);
        if (started.replay) return started.replay;
        const id = randomUUID(), secretId = 'ai-usage-' + id;
        const secret = await context.secrets.put(session, { actor: p, requestId: req.id }, { workspaceId: p.workspaceId, id: secretId, revision: '1', value: body.adminApiKey });
        await publishPolicy(session, { actor: p, requestId: req.id }, { policyId: 'use-' + secretId, workspaceId: p.workspaceId, subject: { kind: p.subjectKind, id: p.subjectId }, resource: { kind: 'secret', id: secretId }, operations: ['use'] });
        const { rows } = await session.query<ConnectionRow>(
          'INSERT INTO dados.ai_usage_connections(tenant_id,workspace_id,connection_id,provider,name,secret_ref,owner_subject_id) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7) RETURNING connection_id,provider,name,secret_ref,created_at',
          [session.tenantId, p.workspaceId, id, body.provider, body.name, JSON.stringify(secret), p.subjectId]);
        await record(session, { principal: p, operation: op, resource: { kind: 'ai-usage-connection', id }, decision: 'allowed', policyVersion: 'admin', requestId: req.id, payload: { provider: body.provider, secret: true } });
        const created = assertValid<AiUsageConnection>('AiUsageConnection', view(rows[0]!));
        await finishIdempotent(session, p.subjectId, op, key, d, created);
        return created;
      });
      return reply.code(201).header('location', '/v1/ai-usage-connections/' + result.id).send(result);
    });
    app.get('/v1/ai-usage-connections', auth, req => withIdentity(context, req, sessionRequirement, async ({ security, session, identity }): Promise<AiUsageConnectionPage> => {
      if (!await canReadSystemTables(session, identity, security.policy, req.id)) throw forbidden();
      const { rows } = await session.query<ConnectionRow>(SELECT + ' ORDER BY created_at DESC, connection_id LIMIT 100', [session.tenantId, identity.principal.workspaceId]);
      return assertValid<AiUsageConnectionPage>('AiUsageConnectionPage', { items: rows.map(view) });
    }));
    app.post<{ Params: { id: string } }>('/v1/ai-usage-connections/:id/test', auth, req => withIdentity(context, req, sessionRequirement, async ({ security, session, identity }): Promise<AiUsageConnectionTest> => {
      if (!await canReadSystemTables(session, identity, security.policy, req.id)) throw forbidden();
      const { rows } = await session.query<ConnectionRow>(SELECT + ' AND connection_id=$3', [session.tenantId, identity.principal.workspaceId, req.params.id]);
      if (!rows[0]) throw new Refusal(404, 'not_found');
      // Without the REST runtime (slice 3) the key is not sent to the provider: closed code, no provider text. Absent secret is credential_missing.
      const code = rows[0].secret_ref?.id ? 'credential_unverified' : 'credential_missing';
      await record(session, { principal: identity.principal, operation: 'ai-usage.connection.test', resource: { kind: 'ai-usage-connection', id: rows[0].connection_id }, decision: 'allowed', policyVersion: 'admin', requestId: req.id, payload: { code } });
      return assertValid<AiUsageConnectionTest>('AiUsageConnectionTest', { connectionId: rows[0].connection_id, state: 'failed', code, availableSource: GATEWAY_USAGE_TABLE });
    }));
  },
};

export default systemTables;
