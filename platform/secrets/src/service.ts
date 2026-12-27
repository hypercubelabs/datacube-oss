// Local secret vault (SecretRef provider `local`) and capacity resolution/emission per attempt.
//  - Save: Encrypted value with installation key; database never sees the clear. Review is immutable; rotate = new revision.
//  - Issue: only for the live and current attempt of the run (current fencing, valid leaase). Short time, maximum that of the lease.
//  - Solve: signature, deadline, tenant, attempt again in the database, reference listed in the ExecutionSpec run,
//    review not revoked. Any failure is denied by the same way (`granted: false`), without distinguishing the cause out.
// Closed failure: no installation key is saved, issued or resolved.
import type { TenantSession } from '@datacube/db';
import { withWorkspaceScope } from '@datacube/db';
import { NO_POLICY, record } from '@datacube/audit';
import { isValid } from '@datacube/contracts-ts';
import type { Principal, SecretRef } from '@datacube/contracts-ts';
import { decodeCapability, encodeCapability } from './capability.ts';
import { open, seal } from './crypto.ts';
import { findKey } from './keys.ts';
import type { Keyring } from './keys.ts';

export const LOCAL_PROVIDER = 'local';
const WORKSPACE_SECRET_PROVIDER = 'workspace-secret';
const workspaceSecretId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const hostedAppPrincipal = /^app-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const maxSecretBytes = 65_536;

/** Uses of `openForService` and the id prefix that each can open: list FECHADA. Use outside it, or secret outside the prefix, is denied by the vault. */
export const serviceUses = { 'model-provider': 'provider.', 'notification-destination': 'notification.', 'mcp-server': 'mcp.', 'work-connection': 'connection.', 'platform-config': 'platform.', 'git-credential': 'git.', 'lakebase-role': 'lakebase.', 'managed-connector': 'managed.', 'sharing-provider': 'sharing.' } as const;
export type ServiceUse = keyof typeof serviceUses;

/**
 * * Id reserved for a platform service use (e.g. model provider key). The insulation is double-handed: the service only opens `provider.*`
 * (openForService) and the rest of the vault never delivers it or accepts it: the common `put` refuses id, the `lookup` (run admission) returns null
 * and the `resolve` (delivers to sandbox) denies, even if there is a policy rule `secret`/`use` without id and a definition that states the reference.
 */
export const isReservedSecretId = (id: unknown): boolean => typeof id === 'string' && Object.values(serviceUses).some(prefix => id.startsWith(prefix));

/** No master key: the vault doesn't record. */
export class SecretsUnavailable extends Error {
  constructor() {
    super('Locked secret safe: set DATACUBE_SECRET_KEY');
    this.name = 'SecretsUnavailable';
  }
}

export type DenyReason = 'use_denied' | 'no_key' | 'bad_token' | 'expired' | 'wrong_tenant' | 'stale_attempt' | 'not_listed' | 'missing' | 'revoked' | 'undecryptable';
export type Resolved = { granted: true; value: Buffer } | { granted: false; reason: DenyReason };
export type Issued = { granted: true; token: string; expiresAt: string } | { granted: false; reason: DenyReason };

export interface AttemptIds {
  runId: string;
  attemptId: string;
  fencingToken: number;
}

export interface SecretsOptions {
  /** Null = closed safe (closed failure). */
  keyring: Keyring | null;
  now?: () => Date;
  /** Maximum capacity validity (standard 60 s); never passes from the end of the lease. */
  capabilityTtlSeconds?: number;
}

export interface AdminContext {
  actor: Principal;
  requestId: string;
}

interface LiveRow {
  attempt_state: string;
  fencing_token: string;
  fencing_counter: string;
  worker_id: string | null;
  expires_at: Date;
  deadline_at: Date;
  run_state: string;
  secrets: unknown;
  /** Run ExecutionSpec's main (whom you are consulted): the foreign catalog door ties the actor to it. */
  principal: unknown;
}

const refKey = (ref: SecretRef): string => `${ref.provider}\n${ref.id}\n${ref.revision}`;

export function createSecrets(options: SecretsOptions) {
  const now = options.now ?? (() => new Date());
  const ttl = options.capabilityTtlSeconds ?? 60;
  if (!Number.isInteger(ttl) || ttl < 1 || ttl > 600) throw new RangeError('capabilityTtlSeconds off 1.600');
  const { keyring } = options;

  /** The attempt is the one in force, she's alive and the lease didn't win? */
  async function liveAttempt(session: TenantSession, workspaceId: string, ids: AttemptIds): Promise<LiveRow | null> {
    const { rows } = await session.query<LiveRow>(
      `SELECT a.state AS attempt_state, a.fencing_token, r.fencing_counter, a.worker_id, a.expires_at, a.deadline_at, r.state AS run_state, r.spec -> 'secrets' AS secrets, r.spec -> 'principal' AS principal
         FROM fundacao.run_attempts a JOIN fundacao.runs r ON r.tenant_id = a.tenant_id AND r.workspace_id = a.workspace_id AND r.run_id = a.run_id
        WHERE a.tenant_id = $1 AND a.workspace_id = $2 AND a.run_id = $3 AND a.attempt_id = $4`,
      [session.tenantId, workspaceId, ids.runId, ids.attemptId]);
    const row = rows[0];
    const moment = now();
    if (!row || row.worker_id === null || !['preparing', 'running'].includes(row.attempt_state) || !['preparing', 'running'].includes(row.run_state)) return null;
    // The fencing presented, the attempt and the last emitted for the run must be the same number.
    if (Number(row.fencing_token) !== ids.fencingToken || Number(row.fencing_counter) !== ids.fencingToken) return null;
    if (row.expires_at <= moment || row.deadline_at <= moment) return null;
    return row;
  }

  const auditAs = (session: TenantSession, actor: Principal, requestId: string, operation: string, ref: { kind: string; id: string; version?: string }, decision: 'allowed' | 'denied', payload: unknown) =>
    record(session, { principal: actor, operation, resource: ref, decision, policyVersion: NO_POLICY, requestId, payload });

  /** Common put and putServiceSecret body: Encrypt with the installation key and record the revision. */
  async function write(session: TenantSession, ctx: AdminContext, input: { workspaceId: string; id: string; revision: string; value: string | Uint8Array }, provider = LOCAL_PROVIDER): Promise<SecretRef> {
    if (!keyring) throw new SecretsUnavailable();
    const value = typeof input.value === 'string' ? Buffer.from(input.value, 'utf8') : input.value;
    if (value.length < 1 || value.length > maxSecretBytes) throw new RangeError('secret value outside 1.65536 bytes');
    const ref: SecretRef = { provider, id: input.id, revision: input.revision };
    if (!isValid('SecretRef', ref)) throw new RangeError('Invalid SecretRef');
    const sealed = seal(keyring.current, { tenantId: session.tenantId, workspaceId: input.workspaceId, ...ref }, value);
    await session.query(
      'INSERT INTO fundacao.secrets (tenant_id, workspace_id, provider, secret_id, revision, key_id, nonce, ciphertext, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)',
      [session.tenantId, input.workspaceId, ref.provider, ref.id, ref.revision, keyring.current.id, sealed.nonce, sealed.ciphertext, ctx.actor.subjectId]);
    await auditAs(session, { ...ctx.actor, workspaceId: input.workspaceId }, ctx.requestId, 'secret.put', { kind: 'secret', id: ref.id, version: ref.revision }, 'allowed', { provider: ref.provider, bytes: value.length });
    return ref;
  }

  async function retire(session:TenantSession,ctx:AdminContext,workspaceId:string,ref:SecretRef):Promise<boolean>{
    const {rowCount}=await session.query(
      'UPDATE fundacao.secrets SET revoked_at = $6 WHERE tenant_id = $1 AND workspace_id = $2 AND provider = $3 AND secret_id = $4 AND revision = $5 AND revoked_at IS NULL',
      [session.tenantId,workspaceId,ref.provider,ref.id,ref.revision,now()]);
    if(rowCount===1)await auditAs(session,{...ctx.actor,workspaceId},ctx.requestId,'secret.revoke',{kind:'secret',id:ref.id,version:ref.revision},'allowed',{provider:ref.provider});
    return rowCount===1;
  }

  async function lookupRevision(session:TenantSession,workspaceId:string,ref:SecretRef){
    if(!keyring)return null;
    const {rows}=await session.query<{key_id:string;bytes:number}>(
      'SELECT key_id, octet_length(ciphertext) - 16 AS bytes FROM fundacao.secrets WHERE tenant_id = $1 AND workspace_id = $2 AND provider = $3 AND secret_id = $4 AND revision = $5 AND revoked_at IS NULL',
      [session.tenantId,workspaceId,ref.provider,ref.id,ref.revision]);
    const row=rows[0];
    return row&&findKey(keyring,row.key_id)?{bytes:row.bytes}:null;
  }

  function canOpenWorkspaceSecret(session:TenantSession,actor:Principal,ref:SecretRef){
    return actor.tenantId===session.tenantId&&actor.subjectKind==='service'&&hostedAppPrincipal.test(actor.subjectId)&&
      ref.provider===WORKSPACE_SECRET_PROVIDER&&workspaceSecretId.test(ref.id)&&isValid('SecretRef',ref);
  }

  async function openPrivate(session:TenantSession,actor:Principal,requestId:string,ref:SecretRef,options:{use:string;provider:string;permitted:boolean}):Promise<Resolved>{
    const resource={kind:'secret',id:ref.id,version:ref.revision},payload={provider:ref.provider,use:options.use};
    const deny=async(reason:DenyReason):Promise<Resolved>=>{
      await auditAs(session,actor,requestId,'secret.open',resource,'denied',{...payload,reason});
      return {granted:false,reason};
    };
    if(!options.permitted)return deny('use_denied');
    if(!keyring)return deny('no_key');
    if(!isValid('SecretRef',ref)||ref.provider!==options.provider)return deny('missing');
    const {rows}=await session.query<{key_id:string;nonce:Buffer;ciphertext:Buffer;revoked_at:Date|null}>(
      'SELECT key_id, nonce, ciphertext, revoked_at FROM fundacao.secrets WHERE tenant_id = $1 AND workspace_id = $2 AND provider = $3 AND secret_id = $4 AND revision = $5',
      [session.tenantId,actor.workspaceId,ref.provider,ref.id,ref.revision]);
    const row=rows[0];
    if(!row)return deny('missing');
    if(row.revoked_at!==null)return deny('revoked');
    const key=findKey(keyring,row.key_id);
    const value=key?open(key,{tenantId:session.tenantId,workspaceId:actor.workspaceId,...ref},{nonce:row.nonce,ciphertext:row.ciphertext}):null;
    if(!value)return deny('undecryptable');
    try{await auditAs(session,actor,requestId,'secret.open',resource,'allowed',payload);}
    catch(error){value.fill(0);throw error;}
    return {granted:true,value};
  }

  return {
    /** Without it put/issue/resolve fail closed. */
    get isOpen(): boolean {
      return keyring !== null;
    },

    /** Saves a new (immutable) revision. Returns the reference to use in settings. Id reserved for platform service (`provider.*`) is refused: only `putServiceSecret` saves it. */
    async put(session: TenantSession, ctx: AdminContext, input: { workspaceId: string; id: string; revision: string; value: string | Uint8Array }): Promise<SecretRef> {
      if (isReservedSecretId(input.id)) throw new RangeError('secret id reserved in service of the platform');
      return write(session, ctx, input);
    },

    /** Workspace scopes internal owner port. Different provider preserves all previous site ids. */
    async putWorkspaceSecret(session: TenantSession, ctx: AdminContext, input: { workspaceId: string; id: string; revision: string; value: string | Uint8Array }): Promise<SecretRef> {
      if(ctx.actor.tenantId!==session.tenantId||ctx.actor.workspaceId!==input.workspaceId||!workspaceSecretId.test(input.id))throw new RangeError('invalid workspace secret reference');
      const value=typeof input.value==='string'?Buffer.from(input.value,'utf8'):Buffer.from(input.value);
      try{return await write(session,ctx,{...input,value},WORKSPACE_SECRET_PROVIDER);}finally{value.fill(0);}
    },

    /** Saves a Secret Service Review (the model provider key): id needs to have the usage prefix. It is the only path that records reserved ids. */
    async putServiceSecret(session: TenantSession, ctx: AdminContext, input: { workspaceId: string; id: string; revision: string; value: string | Uint8Array }, use: ServiceUse): Promise<SecretRef> {
      if (!Object.hasOwn(serviceUses, use) || typeof input.id !== 'string' || !input.id.startsWith(serviceUses[use])) throw new RangeError('secret id out of use prefix');
      return write(session, ctx, input);
    },

    /** Repeats review: no future resolution of delivery (the encrypted line remains for audit). */
    async revoke(session: TenantSession, ctx: AdminContext, workspaceId: string, ref: SecretRef): Promise<boolean> {
      if(ref.provider===WORKSPACE_SECRET_PROVIDER)return false;
      return retire(session,ctx,workspaceId,ref);
    },

    /** Only the workspace scopes owner uses this port with the key captured reference. */
    async revokeWorkspaceSecret(session:TenantSession,ctx:AdminContext,workspaceId:string,ref:SecretRef):Promise<boolean>{
      if(ref.provider!==WORKSPACE_SECRET_PROVIDER||!workspaceSecretId.test(ref.id)||ctx.actor.tenantId!==session.tenantId||ctx.actor.workspaceId!==workspaceId)return false;
      return retire(session,ctx,workspaceId,ref);
    },

    /**
     * * Run admission: revision exists, has not been revoked and this safe can decipher it (has the key to the installation and key
     * that has it). Returns value size in bytes, or null. No key always returns null: the definition that declares secret is
     * refused on admission, rather than failing in execution. Never deciphers.
     */
    async lookup(session: TenantSession, workspaceId: string, ref: SecretRef): Promise<{ bytes: number } | null> {
      // Service secret (provider.*) is never admitted in a run definition: neither existing nor with policy rule `secret`/`use` without id.
      if (ref.provider===WORKSPACE_SECRET_PROVIDER||isReservedSecretId(ref.id)) return null;
      return lookupRevision(session,workspaceId,ref);
    },

    /** Does the revision exist and not have been revoked? No key required (never decipher). */
    async exists(session: TenantSession, workspaceId: string, ref: SecretRef): Promise<boolean> {
      if(ref.provider===WORKSPACE_SECRET_PROVIDER)return false;
      const { rows } = await session.query('SELECT 1 FROM fundacao.secrets WHERE tenant_id = $1 AND workspace_id = $2 AND provider = $3 AND secret_id = $4 AND revision = $5 AND revoked_at IS NULL', [session.tenantId, workspaceId, ref.provider, ref.id, ref.revision]);
      return rows.length === 1;
    },

    /** It embodies the ability of the attempt. Refuses (and audits refusal) if the attempt is not the current and alive one. */
    async issue(session: TenantSession, actor: Principal, requestId: string, ids: AttemptIds): Promise<Issued> {
      const deny = async (reason: DenyReason): Promise<Issued> => {
        await auditAs(session, actor, requestId, 'secret.capability', { kind: 'run', id: ids.runId }, 'denied', { attemptId: ids.attemptId, reason });
        return { granted: false, reason };
      };
      if (!keyring) return deny('no_key');
      const live = await liveAttempt(session, actor.workspaceId, ids);
      if (!live) return deny('stale_attempt');
      const expiresAt = new Date(Math.min(now().getTime() + ttl * 1000, live.expires_at.getTime()));
      const token = encodeCapability(keyring.current, { tenantId: session.tenantId, workspaceId: actor.workspaceId, runId: ids.runId, attemptId: ids.attemptId, fencingToken: ids.fencingToken, expiresAt: Math.floor(expiresAt.getTime() / 1000) });
      await auditAs(session, actor, requestId, 'secret.capability', { kind: 'run', id: ids.runId }, 'allowed', { attemptId: ids.attemptId, fencingToken: ids.fencingToken, expiresAt: expiresAt.toISOString() });
      return { granted: true, token, expiresAt: expiresAt.toISOString() };
    },

    /**
     * * Opens a secret to a platform service running in the same process (the model router: the provider key). It is not run
     * capacity: callers are platform code, never user code, and have already checked that the reference comes from a record
     * of the workspace (the provider review). Tenant and workspace leave the session and Main, and the authenticated
     * context of the cipher (tenant, workspace, reference) prevents opening the secret of another. Each opening is audited,
     * with the reason for use and without the value. The vault checks `use` against `serviceUses` and requires the corresponding secret
     * ID prefix, such as `provider.` for a model provider. Deny and audit mismatches. The recipient must zero the Buffer after use. Never
     * throws by negative: returns `granted: false`.
     */
    async openForService(session: TenantSession, actor: Principal, requestId: string, ref: SecretRef, use: ServiceUse): Promise<Resolved> {
      const permitted=Object.hasOwn(serviceUses,use)&&typeof ref?.id==='string'&&ref.id.startsWith(serviceUses[use]);
      return openPrivate(session,actor,requestId,ref,{use,provider:LOCAL_PROVIDER,permitted});
    },

    /** The link owner confirmed the identity and access to the scope before consulting this review. */
    async lookupWorkspaceSecret(session:TenantSession,actor:Principal,ref:SecretRef){
      return canOpenWorkspaceSecret(session,actor,ref)?lookupRevision(session,actor.workspaceId,ref):null;
    },

    /** Only receives the reference captured by the scope owner in the App authorization transaction. */
    async openWorkspaceSecret(session:TenantSession,actor:Principal,requestId:string,ref:SecretRef):Promise<Resolved>{
      if(actor.tenantId!==session.tenantId)return {granted:false,reason:'wrong_tenant'};
      return openPrivate(session,actor,requestId,ref,{use:'hosted-app',provider:WORKSPACE_SECRET_PROVIDER,permitted:canOpenWorkspaceSecret(session,actor,ref)});
    },

    /**
     * * Credential of a foreign catalog (DAT-248, CON-05): open for a live run attempt, running in the workspace of whom you consult,
     * from the ORIGEM workspace of the catalog (`secretWorkspaceId`), after the gateway checked the link and the SELECT. Only the dispatcher
     * calls, with the main of the run; each opening is audited. Never throws by negative.
     */
    async openForAttempt(session: TenantSession, actor: Principal, requestId: string, ref: SecretRef, attempt: AttemptIds & { workspaceId: string }, secretWorkspaceId: string): Promise<Resolved> {
      const resource = { kind: 'secret', id: ref.id, version: ref.revision }, payload = { provider: ref.provider, use: 'foreign-catalog', runId: attempt.runId, attemptId: attempt.attemptId, secretWorkspaceId };
      const deny = async (reason: DenyReason): Promise<Resolved> => {
        await auditAs(session, actor, requestId, 'secret.open', resource, 'denied', { ...payload, reason });
        return { granted: false, reason };
      };
      if (ref.provider === WORKSPACE_SECRET_PROVIDER || isReservedSecretId(ref.id)) return deny('use_denied');
      if (!keyring) return deny('no_key');
      if (actor.tenantId !== session.tenantId || actor.workspaceId !== attempt.workspaceId) return deny('wrong_tenant');
      const live = await liveAttempt(session, attempt.workspaceId, attempt);
      if (!live) return deny('stale_attempt');
      // The door ties itself without relying on the caller: (1) the actor is the main of the try run; (2) the secret is exactly the password (`dbconn-*`)
      // of the federated operation connection of this run, in the workspace of origin requested. Another secret, another connection or another actor: denied and audited.
      const principal = live.principal as Principal | null;
      if (!principal || principal.tenantId !== actor.tenantId || principal.workspaceId !== actor.workspaceId || principal.subjectId !== actor.subjectId || principal.subjectKind !== actor.subjectKind) return deny('use_denied');
      if (!isValid('SecretRef', ref) || ref.provider !== LOCAL_PROVIDER) return deny('missing');
      const bound = (await session.query<{ password: SecretRef | null }>(
        `SELECT c.spec -> 'password' AS password FROM dados.database_operations o
           JOIN dados.database_connections c ON c.tenant_id = o.tenant_id AND c.workspace_id = o.workspace_id AND c.connection_id = o.connection_id
          WHERE o.tenant_id = $1 AND o.workspace_id = $2 AND o.run_id = $3 AND o.kind = 'federated-query' AND o.request -> 'config' ->> 'passwordId' = $4`,
        [session.tenantId, secretWorkspaceId, attempt.runId, ref.id])).rows[0];
      if (!bound?.password || !isValid('SecretRef', bound.password) || refKey(bound.password) !== refKey(ref)) return deny('not_listed');
      const { rows } = await session.query<{ key_id: string; nonce: Buffer; ciphertext: Buffer; revoked_at: Date | null }>(
        'SELECT key_id, nonce, ciphertext, revoked_at FROM fundacao.secrets WHERE tenant_id = $1 AND workspace_id = $2 AND provider = $3 AND secret_id = $4 AND revision = $5',
        [session.tenantId, secretWorkspaceId, ref.provider, ref.id, ref.revision]);
      const row = rows[0];
      if (!row) return deny('missing');
      if (row.revoked_at !== null) return deny('revoked');
      const key = findKey(keyring, row.key_id);
      const value = key ? open(key, { tenantId: session.tenantId, workspaceId: secretWorkspaceId, ...ref }, { nonce: row.nonce, ciphertext: row.ciphertext }) : null;
      if (!value) return deny('undecryptable');
      try { await auditAs(session, actor, requestId, 'secret.open', resource, 'allowed', payload); }
      catch (error) { value.fill(0); throw error; }
      return { granted: true, value };
    },

    /**
     * * Imported OpenSharing provider token (DAT-248, CON-06): open for a call to the provider in the provider's ORIGEM workspace
     * (`secretWorkspaceId`, which may not be the actor's when the catalog is linked to another workspace), after the caller checked the link
     * and the SELECT/geston. Only id with `sharing.` prefix; each opening is audited with the use (provider, table); never release by negative.
     */
    async openForSharingProvider(session: TenantSession, actor: Principal, requestId: string, ref: SecretRef, secretWorkspaceId: string, use: { providerId: string; purpose: string }): Promise<Resolved> {
      const resource = { kind: 'secret', id: ref.id, version: ref.revision }, payload = { provider: ref.provider, use: 'sharing-provider', providerId: use.providerId, purpose: use.purpose, secretWorkspaceId };
      const deny = async (reason: DenyReason): Promise<Resolved> => {
        await auditAs(session, actor, requestId, 'secret.open', resource, 'denied', { ...payload, reason });
        return { granted: false, reason };
      };
      if (typeof ref?.id !== 'string' || !ref.id.startsWith(serviceUses['sharing-provider'])) return deny('use_denied');
      if (!keyring) return deny('no_key');
      if (actor.tenantId !== session.tenantId) return deny('wrong_tenant');
      if (!isValid('SecretRef', ref) || ref.provider !== LOCAL_PROVIDER) return deny('missing');
      // Rare output from RLS by workspace: the person consults a VINCULADO catalog to her workspace, but the provider's token lives in the
      // provider's source workspace; only this read, with the exact id of the secret, after SELECT + USE checked by the caller.
      const { rows } = await withWorkspaceScope(session, secretWorkspaceId, () => session.query<{ key_id: string; nonce: Buffer; ciphertext: Buffer; revoked_at: Date | null }>(
        'SELECT key_id, nonce, ciphertext, revoked_at FROM fundacao.secrets WHERE tenant_id = $1 AND workspace_id = $2 AND provider = $3 AND secret_id = $4 AND revision = $5',
        [session.tenantId, secretWorkspaceId, ref.provider, ref.id, ref.revision]));
      const row = rows[0];
      if (!row) return deny('missing');
      if (row.revoked_at !== null) return deny('revoked');
      const key = findKey(keyring, row.key_id);
      const value = key ? open(key, { tenantId: session.tenantId, workspaceId: secretWorkspaceId, ...ref }, { nonce: row.nonce, ciphertext: row.ciphertext }) : null;
      if (!value) return deny('undecryptable');
      try { await auditAs(session, actor, requestId, 'secret.open', resource, 'allowed', payload); }
      catch (error) { value.fill(0); throw error; }
      return { granted: true, value };
    },

    /** Solves a secret with the ability. Never throws by negative: returns `granted: false` after auditing. */
    async resolve(session: TenantSession, actor: Principal, requestId: string, token: string, ref: SecretRef): Promise<Resolved> {
      const resource = { kind: 'secret', id: ref.id, version: ref.revision };
      let attempt: AttemptIds = { runId: '-', attemptId: '-', fencingToken: 0 };
      const deny = async (reason: DenyReason): Promise<Resolved> => {
        await auditAs(session, actor, requestId, 'secret.resolve', resource, 'denied', { provider:ref.provider, runId: attempt.runId, attemptId: attempt.attemptId, reason });
        return { granted: false, reason };
      };
      // Service secret (provider.*) never goes to run sandbox: the ability of a run does not deliver it even if the definition declares it (negade and audited).
      if (ref.provider===WORKSPACE_SECRET_PROVIDER||isReservedSecretId(ref.id)) return deny('use_denied');
      if (!keyring) return deny('no_key');
      const claims = decodeCapability(keyring.current, token);
      if (!claims) return deny('bad_token');
      attempt = { runId: claims.runId, attemptId: claims.attemptId, fencingToken: claims.fencingToken };
      if (claims.expiresAt * 1000 <= now().getTime()) return deny('expired');
      if (claims.tenantId !== session.tenantId || claims.workspaceId !== actor.workspaceId) return deny('wrong_tenant');
      const live = await liveAttempt(session, claims.workspaceId, attempt);
      if (!live) return deny('stale_attempt');
      // Only what the ExecutionSpec of run lists: one run's ability never opens another's secret.
      const listed = Array.isArray(live.secrets) && (live.secrets as unknown[]).some(item => isValid('SecretRef', item) && refKey(item as SecretRef) === refKey(ref));
      if (!listed) return deny('not_listed');
      const { rows } = await session.query<{ key_id: string; nonce: Buffer; ciphertext: Buffer; revoked_at: Date | null }>(
        'SELECT key_id, nonce, ciphertext, revoked_at FROM fundacao.secrets WHERE tenant_id = $1 AND workspace_id = $2 AND provider = $3 AND secret_id = $4 AND revision = $5',
        [session.tenantId, claims.workspaceId, ref.provider, ref.id, ref.revision]);
      const row = rows[0];
      if (!row) return deny('missing');
      if (row.revoked_at !== null) return deny('revoked');
      const key = findKey(keyring, row.key_id);
      const value = key ? open(key, { tenantId: session.tenantId, workspaceId: claims.workspaceId, ...ref }, { nonce: row.nonce, ciphertext: row.ciphertext }) : null;
      if (!value) return deny('undecryptable');
      await auditAs(session, actor, requestId, 'secret.resolve', resource, 'allowed', { runId: attempt.runId, attemptId: attempt.attemptId, fencingToken: attempt.fencingToken });
      return { granted: true, value };
    },
  };
}

export type SecretsService = ReturnType<typeof createSecrets>;
