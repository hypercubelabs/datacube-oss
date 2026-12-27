// Settings › Advanced › Datacube (DAT-331): the version of this installation, the new published version and the update request.
// The API does not reach the computer or published versions. The Datacube app (the CLI) is the Quer query and update, by two paths:
//   - read: the app saves <DATACUBE_HOME>/updates/status.json (last version seen and going), mounted here only for reading.
//     stays out of the database because the API and database stop in the middle of the update;
//   - asks: the administrator registers the request and receives a datacube:// address with a single-use ticket. The app only acts after
//     exchange the ticket here (clain), then a forged address for another site does nothing.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { NO_POLICY, record } from '@datacube/audit';
import { assertIdempotencyKey } from '@datacube/catalog';
import { Refusal, isValid } from '@datacube/contracts-ts';
import type { InstallationUpdate, InstallationUpdateClaim, InstallationUpdateClaimRequest, InstallationUpdateRequest, InstallationUpdateTicket } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { loadManifest } from '@datacube/installation';
import { isInstallationAdmin } from '@datacube/policy';
import { consumeAnonymousRate } from '../../../identity/src/api-tokens.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';
import type { ApiContext, ApiModule } from '../module.ts';

const TICKET_MS = 5 * 60_000;
/** The app renews the progress every 30 seconds; stopped there is more than this, the update was interrupted (computer turned off, for example). */
const STALE_MS = 10 * 60_000;
/** Installed version per published package. From source code (0.0.0-< commit>) there is nothing to update here. */
const PUBLISHED = /^[0-9]+\.[0-9]+\.[0-9]+(-rc\.[0-9]+)?$/;

type Run = NonNullable<InstallationUpdate['run']>;
export interface UpdateStatus { latest: string | null; checkedAt: string | null; notesUrl: string | null; run: Run | null }
const NOTHING: UpdateStatus = { latest: null, checkedAt: null, notesUrl: null, run: null };

/** The file comes from the computer: it only passes what is in the contract; absent, illegible or out of format is worth as "not yet consulted". */
export async function readUpdateStatus(file: string | undefined, version: string, now = Date.now()): Promise<UpdateStatus> {
  if (!file) return NOTHING;
  let value: Partial<UpdateStatus>;
  try { value = JSON.parse(await readFile(file, 'utf8')) as Partial<UpdateStatus>; } catch { return NOTHING; }
  if (!value || typeof value !== 'object') return NOTHING;
  const status: UpdateStatus = { latest: value.latest ?? null, checkedAt: value.checkedAt ?? null, notesUrl: value.notesUrl ?? null, run: value.run ?? null };
  if (status.run?.state === 'running' && !(now - Date.parse(status.run.updatedAt) < STALE_MS)) status.run = { ...status.run, state: 'interrupted' };
  return isValid('InstallationUpdate', { version, managed: true, available: false, request: null, ...status }) ? status : NOTHING;
}

/** 0.10.0 > 0.9.3; preversion comes before the final (the same order as CLI). */
export function newerVersion(a: string, b: string): boolean {
  const parse = (v: string) => { const at = v.indexOf('-'); return { main: (at < 0 ? v : v.slice(0, at)).split('.').map(Number), pre: at < 0 ? '' : v.slice(at + 1) }; };
  const x = parse(a), y = parse(b);
  for (let i = 0; i < 3; i++) if ((x.main[i] ?? 0) !== (y.main[i] ?? 0)) return (x.main[i] ?? 0) > (y.main[i] ?? 0);
  return x.pre !== y.pre && (!x.pre || (y.pre !== '' && x.pre.localeCompare(y.pre, 'en', { numeric: true }) > 0));
}

export interface InstallationUpdateOptions { version?: () => string | undefined; statusFile?: string; tenantId?: string }

export function createInstallationUpdateModule(options: InstallationUpdateOptions = {}): ApiModule {
  return {
    name: 'installation-update',
    register(app, context: ApiContext) {
      const version = (options.version ?? (() => loadManifest(process.env)?.info.version))();
      const statusFile = options.statusFile ?? process.env.DATACUBE_UPDATE_STATUS_FILE;
      const tenantId = options.tenantId ?? process.env.DATACUBE_DEFAULT_TENANT;

      /** Refresh restarts the Datacube of all: only the installation administrator, in human session. Refuses = 404, registered. */
      const allowed = async (s: TenantSession, i: ResolvedIdentity, operation: string, requestId: string): Promise<boolean> => {
        const p = i.principal;
        if (!i.delegate && p.subjectKind === 'human' && p.tenantId === tenantId && await isInstallationAdmin(s, i)) return true;
        await record(s, { principal: p, operation, resource: { kind: 'installation', id: 'installation-update' }, decision: 'denied', policyVersion: NO_POLICY, requestId, payload: { reason: 'installation_admin_required' } });
        return false;
      };

      app.get('/v1/installation/update', { onRequest: authenticate(context) }, async (request, reply) => {
        const latestRequest = await withIdentity(context, request, sessionRequirement, async ({ session, identity }) => {
          if (!await allowed(session, identity, 'operacao.installation-update.read', request.id)) return null;
          const row = (await session.query<{ request_id: string; action: 'check' | 'update'; created_at: Date; claimed: boolean; expired: boolean }>(
            `SELECT request_id, action, created_at, claimed_at IS NOT NULL AS claimed, expires_at <= clock_timestamp() AS expired
               FROM operacao.installation_update_requests WHERE tenant_id = $1 ORDER BY created_at DESC, request_id LIMIT 1`, [session.tenantId])).rows[0];
          return { value: row ? { id: row.request_id, action: row.action, state: row.claimed ? 'claimed' as const : row.expired ? 'expired' as const : 'pending' as const, createdAt: row.created_at.toISOString() } : null };
        });
        if (!latestRequest) throw new Refusal(404, 'not_found');
        if (!version) throw new Refusal(503, 'dependency_unavailable');
        const managed = PUBLISHED.test(version), status = managed ? await readUpdateStatus(statusFile, version) : NOTHING;
        return reply.header('cache-control', 'no-store').send({ version, managed, ...status, available: status.latest !== null && newerVersion(status.latest, version), request: latestRequest.value } satisfies InstallationUpdate);
      });

      app.post('/v1/installation/update-requests', { onRequest: authenticate(context) }, async (request, reply) => {
        if (!isValid('InstallationUpdateRequest', request.body)) throw new Refusal(400, 'invalid_schema');
        // Repeat only creates another ticket, which cancels the previous one: the key is required by the contract, without a receipt saved.
        assertIdempotencyKey(request.headers['idempotency-key']);
        const { action } = request.body as InstallationUpdateRequest;
        const result = await withIdentity(context, request, sessionRequirement, async ({ session, identity }): Promise<InstallationUpdateTicket | null> => {
          const p = identity.principal;
          if (!await allowed(session, identity, 'operacao.installation-update.request', request.id)) return null;
          if (!version || !PUBLISHED.test(version)) throw new Refusal(422, 'capability_unsupported');
          if ((await readUpdateStatus(statusFile, version)).run?.state === 'running') throw new Refusal(409, 'invalid_transition');
          const id = `update-${randomUUID()}`, ticket = randomBytes(32).toString('base64url'), expiresAt = new Date(Date.now() + TICKET_MS);
          // A new request cancels the previous one that nobody used; the old ones leave (the audit trail stays).
          await session.query("DELETE FROM operacao.installation_update_requests WHERE tenant_id = $1 AND (claimed_at IS NULL OR created_at < clock_timestamp() - interval '30 days')", [session.tenantId]);
          await session.query('INSERT INTO operacao.installation_update_requests (tenant_id, request_id, workspace_id, action, ticket_hash, requested_by, expires_at) VALUES ($1, $2, $3, $4, $5, $6, $7)',
            [session.tenantId, id, p.workspaceId, action, hash(ticket), p.subjectId, expiresAt]);
          await record(session, { principal: p, operation: 'operacao.installation-update.request', resource: { kind: 'installation', id: 'installation-update', version: id }, decision: 'allowed', policyVersion: NO_POLICY, requestId: request.id, payload: { id, action } });
          return { id, action, openUrl: `datacube://update?ticket=${ticket}`, expiresAt: expiresAt.toISOString() };
        });
        if (!result) throw new Refusal(404, 'not_found');
        return reply.code(201).header('cache-control', 'no-store').send(result);
      });

      // No session: caller is the computer app, and proof is the ticket.
      app.post('/v1/installation/update-requests/claim', async (request, reply) => {
        if (!context.db || !context.security || !tenantId) throw new Refusal(503, 'dependency_unavailable');
        if (!await consumeAnonymousRate(context.db, request.ip)) throw new Refusal(429, 'quota_exceeded');
        if (!isValid('InstallationUpdateClaimRequest', request.body)) throw new Refusal(400, 'invalid_schema');
        const { ticket } = request.body as InstallationUpdateClaimRequest;
        const claim = await context.db.withTenant(tenantId, async (s): Promise<InstallationUpdateClaim | null> => {
          const row = (await s.query<{ request_id: string; action: 'check' | 'update'; workspace_id: string; requested_by: string }>(
            `UPDATE operacao.installation_update_requests SET claimed_at = clock_timestamp()
              WHERE tenant_id = $1 AND ticket_hash = $2 AND claimed_at IS NULL AND expires_at > clock_timestamp()
              RETURNING request_id, action, workspace_id, requested_by`, [s.tenantId, hash(ticket)])).rows[0];
          if (!row) return null;
          await record(s, { principal: { tenantId: s.tenantId, workspaceId: row.workspace_id, subjectId: row.requested_by, subjectKind: 'human', groups: [], purpose: 'installation-update', sessionExpiresAt: new Date(Date.now() + 60_000).toISOString() },
            operation: 'operacao.installation-update.claim', resource: { kind: 'installation', id: 'installation-update', version: row.request_id }, decision: 'allowed', policyVersion: NO_POLICY, requestId: request.id, payload: { id: row.request_id, action: row.action } });
          return { id: row.request_id, action: row.action };
        });
        if (!claim) throw new Refusal(404, 'not_found');
        return reply.header('cache-control', 'no-store').send(claim);
      });
    },
  };
}

const hash = (ticket: string): string => createHash('sha256').update(ticket).digest('hex');

export default createInstallationUpdateModule();
