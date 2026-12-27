import type { FastifyRequest } from 'fastify';
import { assertIdempotencyKey } from '@datacube/catalog';
import { Refusal } from '@datacube/contracts-ts';
import type { WithScope } from '@datacube/ai-router';
import { auditDenied, isAdmin, deleteServer, listServices, mayManageServer, readServer, readServers, approveCall, cancelCall, connectPerson, disconnectPerson, getCall, getServer, listCalls, listServers, reconcileCall, registerServer, rejectCall, reviewTool, rotateCredential, setServerState, setToolEnabled, syncServer } from '@datacube/ai-tess';
import type { McpRuntime } from '@datacube/ai-tess';
import { mcpRuntimeFor } from '../tess-runtime.ts';
import type { ApiModule } from '../module.ts';
import { authenticate, isApiAuthenticated, sessionRequirement, withIdentity } from '../auth.ts';

// DAT-206 T4.5a: governed MCP servers. Admin (never delegate) registers, discovers, reviews and connects; the person connects his own token,
// approves written and reconciles. No response brings secret; refusal of admin is audited and confirmed before 403, as the other policies of Tess.
const byId = { type: 'object', properties: { id: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$' } }, required: ['id'], additionalProperties: false };
const byTool = { type: 'object', properties: { id: byId.properties.id, tool: { type: 'string', pattern: '^[A-Za-z0-9_.-]{1,128}$' } }, required: ['id', 'tool'], additionalProperties: false };
const emptyBody = (body: unknown): void => { if (body !== undefined && (body === null || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length)) throw new Refusal(400, 'invalid_schema'); };

const tessMcp: ApiModule = {
  name: 'tess-mcp',
  register(app, context) {
    const runtime = (): McpRuntime => { const rt = mcpRuntimeFor(context); if (!rt) throw new Refusal(503, 'dependency_unavailable'); return rt; };
    // Each call is a transaction (the network never secures transaction): identity of the person, without delegation.
    const auth = (request: FastifyRequest): WithScope => fn => withIdentity(context, request, sessionRequirement, ({ session, identity }) => fn({ session, identity }));
    /** Only admin. Refuse audited (confirmed before 403). */
    const admin = async <T>(r: FastifyRequest, operation: string, fn: (scope: Parameters<Parameters<WithScope>[0]>[0]) => Promise<T>): Promise<T> => {
      const result = await withIdentity(context, r, sessionRequirement, async ({ session, identity }) => {
        if (!isAdmin(identity)) { await auditDenied(session, identity, operation, r.id); return null; }
        return { value: await fn({ session, identity }) };
      });
      if (!result) throw new Refusal(403, 'forbidden');
      return result.value;
    };
    /** Administer a server: admin, or dono/MANAGE of schema server. Anyone who doesn't even read the server receives 404 (it doesn't exist for the person); those who read and don't manage, 403 audited. */
    const manage = async <T>(r: FastifyRequest, id: string, operation: string, fn: (scope: Parameters<Parameters<WithScope>[0]>[0]) => Promise<T>): Promise<T> => {
      const result = await withIdentity(context, r, sessionRequirement, async ({ session, identity }) => {
        if (!(await mayManageServer(session, identity, id, runtime(), r.id))) {
          const visible = await readServer(session, identity, id, runtime(), r.id).then(() => true, () => false);
          if (visible) await auditDenied(session, identity, operation, r.id);
          return { denied: visible ? 403 as const : 404 as const };
        }
        return { value: await fn({ session, identity }) };
      });
      const denied = (result as { denied?: 403 | 404 }).denied;
      if (denied) throw new Refusal(denied, denied === 403 ? 'forbidden' : 'not_found');
      return (result as { value: T }).value;
    };
    const person = <T>(r: FastifyRequest, fn: (scope: Parameters<Parameters<WithScope>[0]>[0]) => Promise<T>): Promise<T> => auth(r)(fn);
    const ctx = (r: FastifyRequest) => ({ requestId: r.id });

    app.get('/v1/tess/mcp-servers', { onRequest: authenticate(context) }, async r => person(r, ({ session, identity }) => readServers(session, identity, runtime(), r.id)));
    app.get<{ Querystring: { catalog: string; schema: string; type?: string; q?: string } }>('/v1/services', { onRequest: authenticate(context), schema: { querystring: { type: 'object', required: ['catalog', 'schema'], additionalProperties: false, properties: { catalog: { type: 'string', pattern: '^[a-z0-9][a-z0-9_]{0,62}$' }, schema: { type: 'string', pattern: '^[a-z0-9][a-z0-9_]{0,62}$' }, type: { type: 'string', enum: ['mcp_service'] }, q: { type: 'string', minLength: 1, maxLength: 128 } } } } }, async r => person(r, ({ session, identity }) => listServices(session, identity, r.query, runtime(), r.id)));
    app.post('/v1/tess/mcp-servers', { onRequest: authenticate(context) }, async (r, p) => {
      const key = assertIdempotencyKey(r.headers['idempotency-key']);
      return p.code(201).send(await admin(r, 'tess.mcp.write', ({ session, identity }) => registerServer(session, identity, r.body, key, r.id, runtime())));
    });
    app.get<{ Params: { id: string } }>('/v1/tess/mcp-servers/:id', { onRequest: authenticate(context), schema: { params: byId } }, async r => person(r, ({ session, identity }) => readServer(session, identity, r.params.id, runtime(), r.id)));
    app.delete<{ Params: { id: string } }>('/v1/tess/mcp-servers/:id', { onRequest: authenticate(context), schema: { params: byId } }, async (r, p) => {
      await manage(r, r.params.id, 'tess.mcp.write', ({ session, identity }) => deleteServer(session, identity, r.params.id, r.id, runtime()));
      return p.code(204).send();
    });
    app.put<{ Params: { id: string } }>('/v1/tess/mcp-servers/:id/state', { onRequest: authenticate(context), schema: { params: byId } }, async r => {
      const body = r.body as { state?: unknown };
      if (!body || typeof body !== 'object' || Object.keys(body).length !== 1 || (body.state !== 'active' && body.state !== 'disabled')) throw new Refusal(400, 'invalid_schema');
      return manage(r, r.params.id, 'tess.mcp.write', ({ session, identity }) => setServerState(session, identity, r.params.id, body.state as 'active' | 'disabled', r.id));
    });
    app.put<{ Params: { id: string } }>('/v1/tess/mcp-servers/:id/credential', { onRequest: authenticate(context), schema: { params: byId } }, async r => manage(r, r.params.id, 'tess.mcp.write', ({ session, identity }) => rotateCredential(session, identity, r.params.id, r.body, r.id, runtime())));
    app.post<{ Params: { id: string } }>('/v1/tess/mcp-servers/:id/sync', { onRequest: authenticate(context), schema: { params: byId } }, async r => {
      assertIdempotencyKey(r.headers['idempotency-key']); emptyBody(r.body);
      await manage(r, r.params.id, 'tess.mcp.write', async () => true);
      const controller = new AbortController();
      r.raw.socket?.once('close', () => controller.abort());
      return syncServer(auth(r), r.params.id, r.id, runtime(), controller.signal);
    });
    app.put<{ Params: { id: string; tool: string } }>('/v1/tess/mcp-servers/:id/tools/:tool/review', { onRequest: authenticate(context), schema: { params: byTool } }, async r => manage(r, r.params.id, 'tess.mcp.write', ({ session, identity }) => reviewTool(session, identity, r.params.id, r.params.tool, r.body, r.id)));
    app.put<{ Params: { id: string; tool: string } }>('/v1/tess/mcp-servers/:id/tools/:tool/enabled', { onRequest: authenticate(context), schema: { params: byTool } }, async r => {
      const body = r.body as { enabled?: unknown };
      if (!body || typeof body !== 'object' || Object.keys(body).length !== 1 || typeof body.enabled !== 'boolean') throw new Refusal(400, 'invalid_schema');
      return manage(r, r.params.id, 'tess.mcp.write', ({ session, identity }) => setToolEnabled(session, identity, r.params.id, r.params.tool, body.enabled as boolean, r.id));
    });
    app.put<{ Params: { id: string } }>('/v1/tess/mcp-servers/:id/connection', { onRequest: authenticate(context), schema: { params: byId } }, async r => person(r, ({ session, identity }) => connectPerson(session, identity, r.params.id, r.body, r.id, runtime())));
    app.delete<{ Params: { id: string } }>('/v1/tess/mcp-servers/:id/connection', { onRequest: authenticate(context), schema: { params: byId } }, async r => person(r, ({ session, identity }) => disconnectPerson(session, identity, r.params.id, r.id, runtime())));

    app.get<{ Querystring: { state?: string } }>('/v1/tess/mcp-calls', { onRequest: authenticate(context), schema: { querystring: { type: 'object', properties: { state: { type: 'string', pattern: '^[a-z_]{3,32}$' } }, additionalProperties: false } } }, async r => person(r, ({ session, identity }) => listCalls(session, identity, r.query.state)));
    app.get<{ Params: { id: string } }>('/v1/tess/mcp-calls/:id', { onRequest: authenticate(context), schema: { params: byId } }, async r => person(r, ({ session, identity }) => getCall(session, identity, r.params.id, runtime())));
    app.post<{ Params: { id: string } }>('/v1/tess/mcp-calls/:id/approve', { onRequest: authenticate(context), schema: { params: byId } }, async r => {
      // Approve and reconcile writing out are only person in the interactive session: API token and service account do not approve or state the result (DAT-294).
      if (isApiAuthenticated(r)) throw new Refusal(403, 'forbidden');
      assertIdempotencyKey(r.headers['idempotency-key']); emptyBody(r.body);
      return approveCall(auth(r), r.params.id, r.id, runtime(), ctx(r));
    });
    app.post<{ Params: { id: string } }>('/v1/tess/mcp-calls/:id/reject', { onRequest: authenticate(context), schema: { params: byId } }, async r => { assertIdempotencyKey(r.headers['idempotency-key']); emptyBody(r.body); return person(r, ({ session, identity }) => rejectCall(session, identity, r.params.id, r.id)); });
    app.post<{ Params: { id: string } }>('/v1/tess/mcp-calls/:id/cancel', { onRequest: authenticate(context), schema: { params: byId } }, async r => { assertIdempotencyKey(r.headers['idempotency-key']); emptyBody(r.body); return person(r, ({ session, identity }) => cancelCall(session, identity, r.params.id, r.id, runtime())); });
    app.post<{ Params: { id: string } }>('/v1/tess/mcp-calls/:id/reconcile', { onRequest: authenticate(context), schema: { params: byId } }, async r => { if (isApiAuthenticated(r)) throw new Refusal(403, 'forbidden'); assertIdempotencyKey(r.headers['idempotency-key']); return person(r, ({ session, identity }) => reconcileCall(session, identity, r.params.id, r.body, r.id, runtime())); });
  },
};
export default tessMcp;
