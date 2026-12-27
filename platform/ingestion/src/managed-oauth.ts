// OAuth U2M of the managed intake connectors (DAT-248, CON-07/08 and U2M of CON-09/10, slice 4), on the same machine as the Tess (work-connections.ts)
// work connectors, but by workspace CONNECTION and consented by an admin. Rules that do not change:
//  - OAuth app (client id and secret) informed by admin by connection; the secret will encrypt to the vault (`managed.app.*`) and never return;
//  - authorization code with PKCE (S256) and state ASSINADO (random nonce, connection, person, workspace, tenant, validity of 10 min, single use);
//    The status of the person or other connection is refused and no exchange of code occurs;
//  - redirect_uri FIXO of the installation (public origin + /v1/managed-connectors/oauth/callback): never comes from the request or provider;
//  - access and refresh token SEMPRE in the vault: the package (with the freshness) in `managed.tok.*` (only service, never goes to the sandbox) and access token
//    as common connection secret (secret_options.token), which the runtime REST receives as bearer; never in column, log, audit, URL or response;
//  - refresh on the server, at the admission of each operation (test, discovery, ingestion, schedule); refresh refused = "expired" connection;
//  - disconnect revocation in the provider (when it offers), deletes the tokens from the vault and removes the token from the connection, which again exists stopped until the credentials;
//  - provider error is never copied: the refused exchange answers the closed code oauth_exchange_failed.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { NO_POLICY, record } from '@datacube/audit';
import { Denied } from '@datacube/catalog';
import { assertValid, digest, isValid, Refusal } from '@datacube/contracts-ts';
import type { ManagedConnectorSpec, ManagedOAuthResult, ManagedOAuthStart, ManagedOAuthStatus, SecretRef } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { publishPolicy } from '@datacube/policy';
import type { ManagedVault } from '@datacube/secrets';
import { ConnectorError, createConnectorClient } from '../../ai/tess/src/connector-client.ts';
import type { ConnectorClient, ConnectorClientOptions } from '../../ai/tess/src/connector-client.ts';
import { customConnectionRow } from './custom-store.ts';
import type { CustomConnectionRow } from './custom-store.ts';
import { MANAGED_OAUTH_TOKEN_FIELD, isManagedOAuth, managedSpecOf } from './managed-rest.ts';
import { managedSpecs } from './managed-specs.ts';
import type { PasswordVault } from './odata-service.ts';
import type { IngestionContext } from './runtime.ts';

export const OAUTH_CALLBACK_PATH = '/v1/managed-connectors/oauth/callback';
export const OAUTH_ORIGIN_ENV = 'DATACUBE_BROWSER_ORIGIN';
const flowTtlMs = 10 * 60 * 1000;
const refreshSkewMs = 5 * 60 * 1000;
const maxScopes = 32;

export interface OAuthEndpoints { authorize: string; token: string; revoke: string | null }
export interface ManagedOAuthRuntimeOptions {
  /** Safe deposit box of service secrets (`managed.*`); null = OAuth unavailable (503). */
  vault?: ManagedVault | null;
  /** Common safe: access token enters as a secret of the connection, which runtime receives. */
  secrets?: PasswordVault | null;
  /** Public source of installation (DATACUBE_BROWSER_ORIGIN). redirect_uri is fixed: <origin>/v1/managed-connectors/oauth/callback. null = missing on screen. */
  origin?: string | null;
  client?: ConnectorClientOptions;
  /** Only tests: addresses of the provider simulated by spec. */
  endpoints?: Record<string, Partial<OAuthEndpoints>>;
  /** Only tests: output domains by spec (default: spec.). */
  domains?: Record<string, string[]>;
  now?: () => Date;
}
interface Scope { session: TenantSession; identity: ResolvedIdentity }
export type WithScope = <T>(fn: (scope: Scope) => Promise<T>) => Promise<T>;

/** Public origin accepted: https, or http only in loopback; no credentials, path, query or fragment. */
export function redirectUriOf(origin: string | null | undefined): string | null {
  if (!origin) return null;
  let url: URL;
  try { url = new URL(origin); } catch { return null; }
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== '') || !(url.protocol === 'https:' || (url.protocol === 'http:' && local))) return null;
  return url.origin + OAUTH_CALLBACK_PATH;
}

interface OAuthRow {
  connection_id: string; spec_id: string; state: 'configured' | 'connected' | 'expired' | 'revoked'; client_id: string; client_secret_ref: SecretRef; state_key_ref: SecretRef;
  token_ref: SecretRef | null; revoke_pending_ref: SecretRef | null; access_expires_at: Date | null; scopes: string[]; external_account: string | null; consented_by: string | null; connected_at: Date | null; refreshed_at: Date | null; last_error: ManagedOAuthStatus['lastError']; updated_by: string; updated_at: Date;
}
interface TokenBundle { access_token: string; refresh_token?: string }
const columns = 'connection_id,spec_id,state,client_id,client_secret_ref,state_key_ref,token_ref,revoke_pending_ref,access_expires_at,scopes,external_account,consented_by,connected_at,refreshed_at,last_error,updated_by,updated_at';
const invalid = (field = 'body', reason: 'invalid' | 'required' | 'expired' = 'invalid'): Refusal => new Refusal(400, 'invalid_schema', [{ field, reason }]);
const iso = (value: Date | null): string | null => value === null ? null : new Date(value).toISOString();
const b64 = (buffer: Buffer): string => buffer.toString('base64url');
const obj = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const str = (value: unknown): string => typeof value === 'string' ? value : '';
const maxScopeLength = 200;
/** Scopes returned by the provider: given without authority, limited in quantity and in size (never overthrows the state). */
const splitScopes = (value: unknown): string[] => typeof value === 'string' ? [...new Set(value.split(/[\s,]+/).filter(Boolean).map(x => x.slice(0, maxScopeLength)))].slice(0, maxScopes) : [];
/** Single revision even with a stop watch: never rescinds that of an earlier token (repealed). */
const freshRevision = (): string => `${Date.now().toString(36)}${randomBytes(4).toString('hex')}`;
export const isWorkspaceAdmin = (i: ResolvedIdentity): boolean => !i.delegate && i.principal.groups.includes('admin');
/** Common secret Id of access token: the same scheme of Custom Connector connection secrets. */
export const accessTokenSecretId = (connectionId: string): string => 'custom-' + connectionId + '-' + digest(MANAGED_OAUTH_TOKEN_FIELD).slice(7, 19);

// ---------------------------------------------------------------- State signed and PKCE (pure functions, tested separately)
export const mac = (key: string, parts: unknown[]): string => b64(createHmac('sha256', key).update(JSON.stringify(parts)).digest());
export const verifierOf = (key: string, nonce: string): string => b64(createHmac('sha256', key).update(`pkce|${nonce}`).digest());
export const challengeOf = (verifier: string): string => b64(createHash('sha256').update(verifier).digest());
export interface StateParts { nonce: string; exp: number; given: string }
export function parseState(value: string | undefined): StateParts | null {
  const parts = (value ?? '').split('.');
  if (parts.length !== 3 || !/^[A-Za-z0-9_-]{32,64}$/.test(parts[0]!) || !/^[0-9]{9,12}$/.test(parts[1]!) || !/^[A-Za-z0-9_-]{40,48}$/.test(parts[2]!)) return null;
  return { nonce: parts[0]!, exp: Number(parts[1]), given: parts[2]! };
}
export const stateBinding = (b: { tenantId: string; workspaceId: string; connectionId: string; subjectId: string; nonce: string; exp: number }): unknown[] => ['managed-oauth', b.tenantId, b.workspaceId, b.connectionId, b.subjectId, b.nonce, b.exp];
export function stateMatches(key: string, binding: unknown[], given: string): boolean {
  const expected = Buffer.from(mac(key, binding)), got = Buffer.from(given);
  return expected.length === got.length && timingSafeEqual(expected, got);
}
/** Authorization URL: protocol parameters only and spect fixed; redirect_uri is the installation. */
export function authorizationUrl(spec: ManagedConnectorSpec, endpoints: OAuthEndpoints, input: { clientId: string; redirectUri: string; state: string; challenge: string }): string {
  const o = spec.auth.oauth!;
  const url = new URL(endpoints.authorize);
  const params: Record<string, string> = {
    response_type: 'code', client_id: input.clientId, redirect_uri: input.redirectUri, scope: o.scopes.join(o.scopeSeparator === 'comma' ? ',' : ' '), state: input.state,
    code_challenge: input.challenge, code_challenge_method: 'S256', ...Object.fromEntries(o.authorizeParams.map(p => [p.name, p.value])),
  };
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return url.toString();
}

export function createManagedOAuthService(options: ManagedOAuthRuntimeOptions) {
  const now = options.now ?? (() => new Date());
  const client: ConnectorClient = createConnectorClient(options.client);
  const redirectUri = redirectUriOf(options.origin ?? null);
  const endpointsOf = (spec: ManagedConnectorSpec): OAuthEndpoints => {
    const o = spec.auth.oauth!, over = options.endpoints?.[spec.id];
    return { authorize: over?.authorize ?? o.authorizeUrl, token: over?.token ?? o.tokenUrl, revoke: over?.revoke !== undefined ? over.revoke : o.revokeUrl ?? null };
  };
  const domainsOf = (spec: ManagedConnectorSpec): readonly string[] => options.domains?.[spec.id] ?? spec.egress.domains;
  const specOf = (id: string): ManagedConnectorSpec => {
    const spec = managedSpecs().find(s => s.id === id);
    if (!spec || !isManagedOAuth(spec)) throw new Refusal(503, 'dependency_unavailable');
    return spec;
  };
  const vault = (): ManagedVault => { if (!options.vault?.isOpen || !options.secrets?.isOpen) throw new Refusal(503, 'dependency_unavailable'); return options.vault; };

  async function loadRow(s: TenantSession, ws: string, connectionId: string, lock = false): Promise<OAuthRow | undefined> {
    return (await s.query<OAuthRow>(`SELECT ${columns} FROM dados.managed_oauth_connections WHERE tenant_id=$1 AND workspace_id=$2 AND connection_id=$3${lock ? ' FOR UPDATE' : ''}`, [s.tenantId, ws, connectionId])).rows[0];
  }
  async function audit(s: TenantSession, i: ResolvedIdentity, requestId: string, action: string, connectionId: string, payload: Record<string, unknown>, decision: 'allowed' | 'denied' = 'allowed'): Promise<void> {
    await record(s, { principal: i.principal, operation: `managed.oauth.${action}`, resource: { kind: 'custom-connection', id: connectionId }, decision, policyVersion: NO_POLICY, requestId, payload });
  }
  /** Refuse admin is audited and returned as Denied: the transaction confirms audit and 403 exits later (unwrap). */
  async function requireAdmin(s: TenantSession, i: ResolvedIdentity, requestId: string, action: string, connectionId: string): Promise<Denied | null> {
    if (isWorkspaceAdmin(i)) return null;
    await audit(s, i, requestId, action, connectionId, { reason: 'not_admin' }, 'denied');
    return new Denied(403, 'forbidden');
  }
  async function openText(s: TenantSession, i: ResolvedIdentity, requestId: string, ref: SecretRef): Promise<string> {
    const opened = await vault().open(s, i.principal, requestId, ref);
    if (!opened.granted) throw new Refusal(503, 'dependency_unavailable');
    const value = opened.value.toString('utf8');
    opened.value.fill(0);
    return value;
  }
  function view(connection: CustomConnectionRow, spec: ManagedConnectorSpec, s: TenantSession, ws: string, row: OAuthRow | undefined): ManagedOAuthStatus {
    const missing: ManagedOAuthStatus['missing'] = [];
    if (!redirectUri) missing.push('installation_origin');
    if (!row) missing.push('client_id', 'client_secret', 'consent');
    else if (row.state !== 'connected') missing.push('consent');
    return assertValid<ManagedOAuthStatus>('ManagedOAuthStatus', {
      connection: { tenantId: s.tenantId, workspaceId: ws, kind: 'custom-connection', id: connection.connection_id, version: String(connection.revision) },
      spec: spec.id, state: row?.state ?? 'unconfigured', clientId: row?.client_id ?? null, redirectUri, scopes: [...spec.auth.oauth!.scopes], grantedScopes: row?.scopes ?? [],
      account: row?.external_account ?? null, consentedBy: row?.consented_by ?? null, connectedAt: row ? iso(row.connected_at) : null, accessExpiresAt: row ? iso(row.access_expires_at) : null,
      missing, updatedAt: row ? iso(row.updated_at) : null,
      revocation: !row || row.state !== 'revoked' ? 'none' : row.revoke_pending_ref ? 'failed' : spec.auth.oauth!.revoke === 'none' ? 'unsupported' : 'revoked',
      lastError: row?.last_error ?? null,
    });
  }
  /** Saves access token as a common secret of the connection (new revision), with `use` for those who consented and for the owner, and points secret_options.token to it. */
  async function storeAccessToken(s: TenantSession, i: ResolvedIdentity, requestId: string, connection: CustomConnectionRow, access: string, previous: SecretRef | null): Promise<SecretRef> {
    const ws = i.principal.workspaceId, secretId = accessTokenSecretId(connection.connection_id), p = i.principal;
    const ref = await options.secrets!.put(s, { actor: p, requestId }, { workspaceId: ws, id: secretId, revision: freshRevision(), value: access });
    if (previous) await options.secrets!.revoke(s, { actor: p, requestId }, ws, previous);
    await publishPolicy(s, { actor: p, requestId }, { policyId: 'use-' + secretId + '-' + p.subjectId, workspaceId: ws, subject: { kind: p.subjectKind, id: p.subjectId }, resource: { kind: 'secret', id: secretId }, operations: ['use'] });
    if (connection.owner_subject_id !== p.subjectId) await publishPolicy(s, { actor: p, requestId }, { policyId: 'use-' + secretId, workspaceId: ws, subject: { kind: 'human', id: connection.owner_subject_id }, resource: { kind: 'secret', id: secretId }, operations: ['use'] });
    await s.query('UPDATE dados.custom_connections SET secret_options = secret_options || $4::jsonb WHERE tenant_id=$1 AND workspace_id=$2 AND connection_id=$3', [s.tenantId, ws, connection.connection_id, JSON.stringify({ [MANAGED_OAUTH_TOKEN_FIELD]: ref })]);
    return ref;
  }
  /** Delete the tokens: safe package, access token secret and connection entry. Without token, the connection is stopped again until the pass. */
  async function dropTokens(s: TenantSession, i: ResolvedIdentity, requestId: string, connection: CustomConnectionRow, row: OAuthRow, state: 'expired' | 'revoked', error: string | null, keepForRevocation = false): Promise<void> {
    const ws = i.principal.workspaceId, p = i.principal;
    // Provider did not confirm the revocation: the package is (only service) to repeat; any previous pending exits.
    const pending = keepForRevocation && state === 'revoked' ? row.token_ref : null;
    if (row.token_ref && !pending) await vault().revoke(s, { actor: p, requestId }, ws, row.token_ref);
    if (row.revoke_pending_ref && row.revoke_pending_ref !== pending) await vault().revoke(s, { actor: p, requestId }, ws, row.revoke_pending_ref);
    const access = connection.secret_options[MANAGED_OAUTH_TOKEN_FIELD];
    if (access) await options.secrets!.revoke(s, { actor: p, requestId }, ws, access);
    await s.query("UPDATE dados.custom_connections SET secret_options = secret_options - $4 WHERE tenant_id=$1 AND workspace_id=$2 AND connection_id=$3", [s.tenantId, ws, connection.connection_id, MANAGED_OAUTH_TOKEN_FIELD]);
    await s.query('UPDATE dados.managed_oauth_connections SET state=$4, token_ref=NULL, revoke_pending_ref=$7::jsonb, access_expires_at=NULL, last_error=$5, updated_by=$6, updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND connection_id=$3', [s.tenantId, ws, connection.connection_id, state, error, p.subjectId, pending ? JSON.stringify(pending) : null]);
  }
  async function tokenCall(spec: ManagedConnectorSpec, body: Record<string, string>, signal: AbortSignal): Promise<Record<string, unknown>> {
    const ep = endpointsOf(spec), o = spec.auth.oauth!;
    try {
      return obj(await client.request({ url: ep.token, domains: domainsOf(spec), method: 'POST', signal, headers: { accept: 'application/json' }, ...(o.tokenBody === 'json' ? { json: body } : { form: body }) }));
    } catch (error) {
      // What the provider said never leaves here, just the closed code.
      if (error instanceof ConnectorError && ['destination_denied', 'unreachable', 'timeout', 'cancelled', 'server_error'].includes(error.code)) throw new Refusal(503, 'dependency_unavailable');
      if (error instanceof ConnectorError) throw new Refusal(422, 'oauth_exchange_failed');
      throw error;
    }
  }

  return {
    redirectUri,
    async status(s: TenantSession, i: ResolvedIdentity, connection: CustomConnectionRow, spec: ManagedConnectorSpec): Promise<ManagedOAuthStatus> {
      const ws = i.principal.workspaceId;
      return view(connection, spec, s, ws, await loadRow(s, ws, connection.connection_id));
    },
    /** Only admin: guard client id and secret (Coffee, write-only) and state key; swap the app repeals the already granted tokens. */
    async putApp(s: TenantSession, i: ResolvedIdentity, connection: CustomConnectionRow, spec: ManagedConnectorSpec, body: unknown, ctx: IngestionContext): Promise<ManagedOAuthStatus | Denied> {
      const ws = i.principal.workspaceId, id = connection.connection_id, p = i.principal;
      const denied = await requireAdmin(s, i, ctx.requestId, 'app', id);
      if (denied) return denied;
      if (!isValid('ManagedOAuthAppRequest', body)) throw invalid();
      const req = body as { clientId: string; clientSecret: string };
      if (!req.clientId.trim() || !req.clientSecret.trim() || /[\u0000-\u001f\u007f]/.test(req.clientId + req.clientSecret)) throw invalid('body.clientId');
      const v = vault(), before = await loadRow(s, ws, id, true);
      if (before?.state === 'connected') await dropTokens(s, i, ctx.requestId, connection, before, 'revoked', 'app_changed');
      else if (before?.revoke_pending_ref) await v.revoke(s, { actor: p, requestId: ctx.requestId }, ws, before.revoke_pending_ref);
      const secretRef = await v.put(s, { actor: p, requestId: ctx.requestId }, { workspaceId: ws, id: `managed.app.${id}`, revision: freshRevision(), value: req.clientSecret });
      if (before) await v.revoke(s, { actor: p, requestId: ctx.requestId }, ws, before.client_secret_ref);
      const stateKeyRef = before?.state_key_ref ?? await v.put(s, { actor: p, requestId: ctx.requestId }, { workspaceId: ws, id: `managed.statekey.${id}`, revision: freshRevision(), value: b64(randomBytes(32)) });
      await s.query(`INSERT INTO dados.managed_oauth_connections (tenant_id,workspace_id,connection_id,spec_id,state,client_id,client_secret_ref,state_key_ref,updated_by) VALUES ($1,$2,$3,$4,'configured',$5,$6::jsonb,$7::jsonb,$8)
        ON CONFLICT (tenant_id,workspace_id,connection_id) DO UPDATE SET state='configured', client_id=EXCLUDED.client_id, client_secret_ref=EXCLUDED.client_secret_ref, token_ref=NULL, revoke_pending_ref=NULL, access_expires_at=NULL, scopes='{}', external_account=NULL, consented_by=NULL, connected_at=NULL, refreshed_at=NULL, last_error=NULL, updated_by=EXCLUDED.updated_by, updated_at=clock_timestamp()`,
      [s.tenantId, ws, id, spec.id, req.clientId.trim(), JSON.stringify(secretRef), JSON.stringify(stateKeyRef), p.subjectId]);
      await audit(s, i, ctx.requestId, 'app', id, { spec: spec.id, clientId: req.clientId.trim(), secretConfigured: true, replaced: before !== undefined });
      return view((await customConnectionRow(s, ws, id))!, spec, s, ws, await loadRow(s, ws, id));
    },
    /** Only admin: starts the flow (one-time nonce, 10 min, attached to the person and connection) and returns the authorization URL. */
    async start(s: TenantSession, i: ResolvedIdentity, connection: CustomConnectionRow, spec: ManagedConnectorSpec, ctx: IngestionContext): Promise<ManagedOAuthStart | Denied> {
      const ws = i.principal.workspaceId, id = connection.connection_id, p = i.principal;
      const denied = await requireAdmin(s, i, ctx.requestId, 'start', id);
      if (denied) return denied;
      if (!redirectUri) throw new Refusal(503, 'dependency_unavailable', [{ field: 'installation_origin', reason: 'required' }]);
      const row = await loadRow(s, ws, id);
      if (!row) throw new Refusal(422, 'credential_missing', [{ field: 'app', reason: 'required' }]);
      const key = await openText(s, i, ctx.requestId, row.state_key_ref);
      const nonce = b64(randomBytes(24)), exp = Math.floor((now().getTime() + flowTtlMs) / 1000);
      // Cheap cleaning on the hot path: used or expired flow of this workspace is no longer good for anything (nonce is never reused).
      await s.query('DELETE FROM dados.managed_oauth_flows WHERE tenant_id=$1 AND workspace_id=$2 AND (used_at IS NOT NULL OR expires_at < $3)', [s.tenantId, ws, now()]);
      await s.query('INSERT INTO dados.managed_oauth_flows (tenant_id,workspace_id,nonce,connection_id,subject_id,expires_at) VALUES ($1,$2,$3,$4,$5,$6)', [s.tenantId, ws, nonce, id, p.subjectId, new Date(exp * 1000)]);
      const state = `${nonce}.${exp}.${mac(key, stateBinding({ tenantId: s.tenantId, workspaceId: ws, connectionId: id, subjectId: p.subjectId, nonce, exp }))}`;
      const url = authorizationUrl(spec, endpointsOf(spec), { clientId: row.client_id, redirectUri, state, challenge: challengeOf(verifierOf(key, nonce)) });
      await audit(s, i, ctx.requestId, 'start', id, { spec: spec.id });
      return assertValid<ManagedOAuthStart>('ManagedOAuthStart', { authorizationUrl: url });
    },
    /** Return of provider: confers state (format, nonce, person, connection, validity, single use, signature) before any exchange; only then change code (PKCE) and guard. */
    async complete(auth: WithScope, query: { code?: string; state?: string; error?: string }, ctx: IngestionContext, signal: AbortSignal = new AbortController().signal): Promise<{ result: ManagedOAuthResult; specId: string; connectionId: string }> {
      const prepared = await auth(async ({ session: s, identity: i }) => {
        const ws = i.principal.workspaceId, parts = parseState(query.state);
        if (!parts) throw invalid('state');
        const flow = (await s.query<{ connection_id: string; subject_id: string; used_at: Date | null; expires_at: Date }>('SELECT connection_id,subject_id,used_at,expires_at FROM dados.managed_oauth_flows WHERE tenant_id=$1 AND workspace_id=$2 AND nonce=$3 FOR UPDATE', [s.tenantId, ws, parts.nonce])).rows[0];
        if (!flow || flow.subject_id !== i.principal.subjectId || flow.used_at !== null) throw invalid('state');
        if (new Date(flow.expires_at).getTime() < now().getTime() || parts.exp * 1000 < now().getTime()) throw invalid('state', 'expired');
        const id = flow.connection_id, row = await loadRow(s, ws, id, true), connection = await customConnectionRow(s, ws, id);
        if (!row || !connection || !isWorkspaceAdmin(i)) throw invalid('state');
        const spec = specOf(row.spec_id);
        const key = await openText(s, i, ctx.requestId, row.state_key_ref);
        if (!stateMatches(key, stateBinding({ tenantId: s.tenantId, workspaceId: ws, connectionId: id, subjectId: i.principal.subjectId, nonce: parts.nonce, exp: parts.exp }), parts.given)) throw invalid('state');
        await s.query('UPDATE dados.managed_oauth_flows SET used_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND nonce=$3', [s.tenantId, ws, parts.nonce]);
        if (query.error || !query.code) { await audit(s, i, ctx.requestId, 'connect', id, { spec: spec.id, denied: true }); return { denied: true as const, id, spec }; }
        return { denied: false as const, id, spec, code: query.code, verifier: verifierOf(key, parts.nonce), clientId: row.client_id, secret: await openText(s, i, ctx.requestId, row.client_secret_ref) };
      });
      const ref = (s: TenantSession, ws: string, c: CustomConnectionRow) => ({ tenantId: s.tenantId, workspaceId: ws, kind: 'custom-connection', id: c.connection_id, version: String(c.revision) });
      if (prepared.denied) {
        return auth(async ({ session: s, identity: i }) => ({ result: assertValid<ManagedOAuthResult>('ManagedOAuthResult', { connection: ref(s, i.principal.workspaceId, (await customConnectionRow(s, i.principal.workspaceId, prepared.id))!), connected: false }), specId: prepared.spec.id, connectionId: prepared.id }));
      }
      let tokens: Record<string, unknown>;
      try {
        tokens = await tokenCall(prepared.spec, { grant_type: 'authorization_code', code: prepared.code, redirect_uri: redirectUri!, client_id: prepared.clientId, client_secret: prepared.secret, code_verifier: prepared.verifier }, signal);
        if (!str(tokens.access_token)) throw new Refusal(422, 'oauth_exchange_failed');
      } catch (error) {
        // The browser route returns to the DESTA screen connection to the closed code (never the provider text nor order parameters).
        if (error instanceof Refusal) throw Object.assign(error, { oauthReturn: { specId: prepared.spec.id, connectionId: prepared.id } });
        throw error;
      }
      const access = str(tokens.access_token);
      const bundle: TokenBundle = { access_token: access, ...(str(tokens.refresh_token) ? { refresh_token: str(tokens.refresh_token) } : {}) };
      const expiresIn = Number(tokens.expires_in), scopes = splitScopes(tokens.scope);
      return auth(async ({ session: s, identity: i }) => {
        const ws = i.principal.workspaceId, p = i.principal, id = prepared.id;
        const row = await loadRow(s, ws, id, true), connection = await customConnectionRow(s, ws, id);
        if (!row || !connection) throw new Refusal(404, 'not_found');
        const v = vault();
        const tokenRef = await v.put(s, { actor: p, requestId: ctx.requestId }, { workspaceId: ws, id: `managed.tok.${id}`, revision: freshRevision(), value: JSON.stringify(bundle) });
        if (row.token_ref) await v.revoke(s, { actor: p, requestId: ctx.requestId }, ws, row.token_ref);
        if (row.revoke_pending_ref) await v.revoke(s, { actor: p, requestId: ctx.requestId }, ws, row.revoke_pending_ref);
        await storeAccessToken(s, i, ctx.requestId, connection, access, connection.secret_options[MANAGED_OAUTH_TOKEN_FIELD] ?? null);
        await s.query(`UPDATE dados.managed_oauth_connections SET state='connected', token_ref=$4::jsonb, revoke_pending_ref=NULL, access_expires_at=$5, scopes=$6::text[], consented_by=$7, connected_at=clock_timestamp(), refreshed_at=NULL, last_error=NULL, updated_by=$7, updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND connection_id=$3`,
          [s.tenantId, ws, id, JSON.stringify(tokenRef), Number.isFinite(expiresIn) && expiresIn > 0 ? new Date(now().getTime() + expiresIn * 1000) : null, scopes, p.subjectId]);
        await audit(s, i, ctx.requestId, 'connect', id, { spec: prepared.spec.id, scopes, refreshToken: bundle.refresh_token !== undefined });
        return { result: assertValid<ManagedOAuthResult>('ManagedOAuthResult', { connection: ref(s, ws, (await customConnectionRow(s, ws, id))!), connected: true }), specId: prepared.spec.id, connectionId: id };
      });
    },
    /** Only admin: reactivate in the provider (when it offers), delete the tokens and remove the token from the connection. The app continues to reconnect. */
    async disconnect(auth: WithScope, connectionId: string, ctx: IngestionContext, signal: AbortSignal = new AbortController().signal): Promise<ManagedOAuthResult> {
      const prepared = await auth(async ({ session: s, identity: i }) => {
        const ws = i.principal.workspaceId;
        const denied = await requireAdmin(s, i, ctx.requestId, 'disconnect', connectionId);
        if (denied) return denied;
        const row = await loadRow(s, ws, connectionId, true), connection = await customConnectionRow(s, ws, connectionId);
        if (!row || !connection) throw new Refusal(404, 'not_found');
        const spec = specOf(row.spec_id);
        // Already disconnected with pending revocation: repeats the revocation with the package saved (dempotent).
        const ref = row.token_ref ?? row.revoke_pending_ref;
        let bundle: TokenBundle | null = null;
        if (ref) { try { bundle = JSON.parse(await openText(s, i, ctx.requestId, ref)) as TokenBundle; } catch { bundle = null; } }
        return { spec, bundle, clientId: row.client_id, secret: bundle ? await openText(s, i, ctx.requestId, row.client_secret_ref) : null };
      });
      if (prepared instanceof Denied) throw prepared.refusal;
      let remote: 'revoked' | 'failed' | 'skipped' = 'skipped';
      const o = prepared.spec.auth.oauth!, ep = endpointsOf(prepared.spec), domains = domainsOf(prepared.spec);
      if (prepared.bundle && prepared.secret !== null && o.revoke !== 'none' && ep.revoke) {
        const token = prepared.bundle.refresh_token ?? prepared.bundle.access_token;
        try {
          if (o.revoke === 'form') await client.request({ url: ep.revoke, domains, method: 'POST', signal, allowEmpty: true, form: { token, client_id: prepared.clientId, client_secret: prepared.secret } });
          else if (o.revoke === 'json') await client.request({ url: ep.revoke, domains, method: 'POST', signal, allowEmpty: true, json: { token, token_type_hint: prepared.bundle.refresh_token ? 'refresh_token' : 'access_token', client_id: prepared.clientId, client_secret: prepared.secret } });
          else await client.request({ url: ep.revoke.replace('{client_id}', encodeURIComponent(prepared.clientId)), domains, method: 'DELETE', signal, allowEmpty: true, basic: { user: prepared.clientId, password: prepared.secret }, json: { access_token: prepared.bundle.access_token } });
          remote = 'revoked';
        } catch { remote = 'failed'; }
      }
      return auth(async ({ session: s, identity: i }) => {
        const ws = i.principal.workspaceId;
        const row = await loadRow(s, ws, connectionId, true), connection = await customConnectionRow(s, ws, connectionId);
        if (!row || !connection) throw new Refusal(404, 'not_found');
        // The local secret is always erased, even if the provider has not answered: the access here ends on time. No answer from the provider the package is saved
        // (only service) and the state says recall=failed, for admin to repeat; successfully repeat deletes the package and clears the error.
        if (row.state !== 'revoked') await dropTokens(s, i, ctx.requestId, connection, row, 'revoked', remote === 'failed' ? 'remote_revoke_failed' : null, remote === 'failed');
        else if (row.revoke_pending_ref && remote !== 'failed') {
          await vault().revoke(s, { actor: i.principal, requestId: ctx.requestId }, ws, row.revoke_pending_ref);
          await s.query('UPDATE dados.managed_oauth_connections SET revoke_pending_ref=NULL, last_error=NULL, updated_by=$4, updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND connection_id=$3', [s.tenantId, ws, connectionId, i.principal.subjectId]);
        }
        await audit(s, i, ctx.requestId, 'disconnect', connectionId, { spec: prepared.spec.id, remote });
        return assertValid<ManagedOAuthResult>('ManagedOAuthResult', { connection: { tenantId: s.tenantId, workspaceId: ws, kind: 'custom-connection', id: connectionId, version: String(connection.revision) }, connected: false });
      });
    },
    /** Admission of an operation: renew access token when it is close to winning (or expired). Refresh refused = expired, returned as Denied (422) for transaction
     * to confirm the status and revocation of tokens before error exits; no run. Returns the reread connection. */
    async refreshForRun(s: TenantSession, i: ResolvedIdentity, connection: CustomConnectionRow, spec: ManagedConnectorSpec, ctx: IngestionContext, signal: AbortSignal = new AbortController().signal): Promise<CustomConnectionRow | Denied> {
      const ws = i.principal.workspaceId, id = connection.connection_id, p = i.principal;
      const row = await loadRow(s, ws, id, true);
      const expired = (reason: string) => new Denied(422, 'credential_missing', [{ field: 'oauth', reason: 'expired' }], { message: `The OAuth grant of this connection is ${reason}: an administrator must connect it again.` });
      if (!row || row.state !== 'connected' || !row.token_ref || !connection.secret_options[MANAGED_OAUTH_TOKEN_FIELD]) {
        if (row?.state === 'expired') return expired('expired');
        throw new Refusal(422, 'credential_missing', [{ field: 'secrets', reason: 'required' }]);
      }
      const due = row.access_expires_at !== null && new Date(row.access_expires_at).getTime() - now().getTime() < refreshSkewMs;
      if (!due) return connection;
      const bundle = JSON.parse(await openText(s, i, ctx.requestId, row.token_ref)) as TokenBundle;
      if (!bundle.refresh_token) { await dropTokens(s, i, ctx.requestId, connection, row, 'expired', 'no_refresh'); return expired('expired'); }
      const secret = await openText(s, i, ctx.requestId, row.client_secret_ref);
      let tokens: Record<string, unknown>;
      try { tokens = await tokenCall(spec, { grant_type: 'refresh_token', refresh_token: bundle.refresh_token, client_id: row.client_id, client_secret: secret }, signal); }
      catch (error) {
        if (error instanceof Refusal && error.code === 'oauth_exchange_failed') { await dropTokens(s, i, ctx.requestId, connection, row, 'expired', 'refresh_refused'); return expired('expired'); }
        throw error;
      }
      const access = str(tokens.access_token);
      if (!access) { await dropTokens(s, i, ctx.requestId, connection, row, 'expired', 'refresh_empty'); return expired('expired'); }
      const next: TokenBundle = { access_token: access, refresh_token: str(tokens.refresh_token) || bundle.refresh_token };
      const v = vault();
      const tokenRef = await v.put(s, { actor: p, requestId: ctx.requestId }, { workspaceId: ws, id: row.token_ref.id, revision: freshRevision(), value: JSON.stringify(next) });
      await v.revoke(s, { actor: p, requestId: ctx.requestId }, ws, row.token_ref);
      await storeAccessToken(s, i, ctx.requestId, connection, access, connection.secret_options[MANAGED_OAUTH_TOKEN_FIELD]!);
      const expiresIn = Number(tokens.expires_in), granted = splitScopes(tokens.scope);
      await s.query('UPDATE dados.managed_oauth_connections SET token_ref=$4::jsonb, access_expires_at=$5, scopes=CASE WHEN cardinality($6::text[])>0 THEN $6::text[] ELSE scopes END, refreshed_at=clock_timestamp(), last_error=NULL, updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND connection_id=$3',
        [s.tenantId, ws, id, JSON.stringify(tokenRef), Number.isFinite(expiresIn) && expiresIn > 0 ? new Date(now().getTime() + expiresIn * 1000) : null, granted]);
      await audit(s, i, ctx.requestId, 'refresh', id, { spec: spec.id });
      return (await customConnectionRow(s, ws, id))!;
    },
  };
}
export type ManagedOAuthService = ReturnType<typeof createManagedOAuthService>;
/** The OAuth spec behind a connection definition, or null. */
export const managedOAuthSpecOf = (definition: { source_name: string; source_digest: string }): ManagedConnectorSpec | null => {
  const spec = managedSpecOf(definition);
  return spec && isManagedOAuth(spec) ? spec : null;
};
