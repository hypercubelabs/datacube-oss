// Platform configuration (DAT-179 T7): Tess model, Decision API, e-mail and OAuth connectors apps.
// Separated from the models and APIs that people register on IA/ML (Serving) screens: here only the installation moves, and Tess reads only from here.
//  - The value of .env wins and locks the field (`env` origin); without .env, the installer edits (`admin` origin).
//  - Secret only in the vault (`platform.*`); the record guard secretRef. Secret value never goes the answer, log, audit or history.
//  - Each change is a version (origin, who, when) with optimistic reading (409 if the version changed); rotation repeals the previous revision.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { TenantSession } from '@datacube/db';
import { NO_POLICY, record } from '@datacube/audit';
import { Refusal } from '@datacube/contracts-ts';
import type { Principal, SecretRef } from '@datacube/contracts-ts';
import type { PlatformVault } from '@datacube/secrets';

export type FieldKind = 'text' | 'url' | 'number' | 'email' | 'secret';
export type FieldGroup = 'tess_model' | 'decision_api' | 'email' | 'connector' | 'help';
export interface FieldDef { key: string; group: FieldGroup; label: string; kind: FieldKind; apply: 'reload' | 'restart'; env: string; app?: string }
export const connectorApps = ['google', 'github', 'slack', 'microsoft', 'atlassian'] as const;

const envName = (key: string): string => 'DATACUBE_PLATFORM_' + key.toUpperCase().replace(/[.-]/g, '_');
const def = (key: string, group: FieldGroup, label: string, kind: FieldKind, apply: 'reload' | 'restart', app?: string): FieldDef => ({ key, group, label, kind, apply, env: envName(key), ...(app ? { app } : {}) });

/** Closed field catalog: only what is here can be read, recorded or come from .env. */
export const platformFields: readonly FieldDef[] = [
  def('tess.model.base_url', 'tess_model', 'Tess model endpoint', 'url', 'reload'),
  def('tess.model.name', 'tess_model', 'Tess model name', 'text', 'reload'),
  def('tess.model.api_key', 'tess_model', 'Tess model API key', 'secret', 'reload'),
  def('decision.base_url', 'decision_api', 'Decision API endpoint', 'url', 'reload'),
  def('decision.api_key', 'decision_api', 'Decision API key', 'secret', 'reload'),
  def('email.smtp_host', 'email', 'SMTP host', 'text', 'restart'),
  def('email.smtp_port', 'email', 'SMTP port', 'number', 'restart'),
  def('email.username', 'email', 'SMTP username', 'text', 'restart'),
  def('email.password', 'email', 'SMTP password', 'secret', 'restart'),
  def('email.from', 'email', 'Sender address', 'email', 'reload'),
  // DAT-248 (E6-20): Help center leads to documentation of Datacube; valueless, the public website (docsUrlDefault).
  def('help.docs_url', 'help', 'Documentation URL', 'url', 'reload'),
  ...connectorApps.flatMap(app => [
    def(`connector.${app}.client_id`, 'connector', `${app} OAuth client ID`, 'text', 'reload', app),
    def(`connector.${app}.client_secret`, 'connector', `${app} OAuth client secret`, 'secret', 'reload', app),
    def(`connector.${app}.redirect_uri`, 'connector', `${app} OAuth redirect URI`, 'url', 'reload', app),
  ]),
];
export const fieldOf = (key: string): FieldDef | undefined => platformFields.find(f => f.key === key);
/** Public Datacube documentation: Help center uses this address when the installation does not set up another. */
export const docsUrlDefault = 'https://datacube.hypercubelabs.xyz/docs/';
/**
 * * Help center address (DAT-248, E6-20) for every member: .env (DATACUBE_PLATFORM_HELP_DOCS_URL) wins, then recorded by the installation
 * administrator in Platform Configuration; without any (or other tenant), the public website. Just reading: no secret.
 */
export async function docsUrl(s: TenantSession, env: Record<string, string | undefined> = process.env): Promise<string> {
  const f = fieldOf('help.docs_url')!;
  try { const raw = env[f.env]?.trim(); if (raw) return validateValue(f, raw); } catch { /* invalid value in .env: follows for registration */ }
  const row = (await s.query<{ value: string | null }>('SELECT value FROM fundacao.platform_settings WHERE tenant_id=$1 AND setting_key=$2', [s.tenantId, f.key])).rows[0];
  try { if (row?.value) return validateValue(f, row.value); } catch { /* invalid old record: default */ }
  return docsUrlDefault;
}

export interface FieldView {
  key: string; group: FieldGroup; label: string; kind: FieldKind; apply: 'reload' | 'restart'; envName: string;
  /** Field value alone that's no secret. */
  value: string | null; secretConfigured: boolean;
  origin: 'env' | 'admin' | null; locked: boolean; version: number; updatedBy: string | null; updatedAt: string | null;
  /** Changed since the last application by process: `reload` needs to just reread, `restart` needs to restart. */
  pendingApply: boolean; pendingAction: 'reload' | 'restart' | null;
}
interface Row { setting_key: string; value: string | null; secret_ref: SecretRef | null; origin: 'env' | 'admin'; version: number; applied_version: number; updated_by: string; updated_at: Date }
type Action = 'set' | 'rotate' | 'revoke' | 'rollback' | 'env_apply' | 'env_release';

const VAULT_WORKSPACE = 'default';
/** DAT-303: The key to a template is only valid next to his address. No address, the key would go to every hosted workspace provider, including those that a workspace admin registered. */
const endpointOfKey: Readonly<Record<string, string>> = { 'tess.model.api_key': 'tess.model.base_url', 'decision.api_key': 'decision.base_url' };
const keyOfEndpoint: Readonly<Record<string, string>> = Object.fromEntries(Object.entries(endpointOfKey).map(([k, v]) => [v, k]));
const conflict = (key: string) => new Refusal(409, 'invalid_transition', [{ field: key, reason: 'conflict' }]);
const invalid = (key: string) => new Refusal(422, 'invalid_schema', [{ field: key, reason: 'invalid' }]);

/** Validates the value by the nature of the field. Returns the normalized value or throws 422 that quotes only the key. */
export function validateValue(f: FieldDef, raw: unknown): string {
  if (typeof raw !== 'string') throw invalid(f.key);
  const v = f.kind === 'secret' ? raw : raw.trim();
  if (!v || v.length > (f.kind === 'secret' ? 4096 : 2048) || /[\u0000-\u001f\u007f]/.test(v)) throw invalid(f.key);
  if (f.kind === 'secret' && /\s/.test(v)) throw invalid(f.key);
  if (f.kind === 'url') {
    try { const u = new URL(v); if (!(u.protocol === 'https:' || (u.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(u.hostname))) || u.username || u.password || u.hash) throw new Error(); } catch { throw invalid(f.key); }
  }
  if (f.kind === 'number') { const n = Number(v); if (!/^\d{1,5}$/.test(v) || n < 1 || n > 65535) throw invalid(f.key); }
  if (f.kind === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) throw invalid(f.key);
  return v;
}

export interface PlatformConfigOptions {
  vault: PlatformVault;
  /** Checks the provider's credentials before saving (invalid key does not enter). Absent: only validates the format. */
  verify?: (field: FieldDef, secret: string) => Promise<boolean>;
}
export interface EnvSyncReport { applied: string[]; unchanged: string[]; released: string[]; invalid: string[] }
export type ConnectorAppApplier = (app: string, input: { clientId: string; clientSecret: string; redirectUri: string }) => Promise<void>;

/**
 * * Installation administrator role (DAT-166: who completed the installation manages the account), distinct from the `admin` of workspace and any group:
 * explicit concession in `fundacao.installation_admins` (active), or the operating system installer itself (`installation-cli` service). Token, PAT, delegation and homonymous group are not worth it.
 */
export async function hasInstallationAdminRole(s: TenantSession, actor: Principal): Promise<boolean> {
  if (actor.subjectKind === 'service') return actor.subjectId === 'installation-cli';
  if (actor.subjectKind !== 'human') return false;
  const { rows } = await s.query('SELECT 1 FROM fundacao.installation_admins WHERE tenant_id=$1 AND subject_id=$2 AND revoked_at IS NULL', [s.tenantId, actor.subjectId]);
  return rows.length > 0;
}

export function createPlatformConfig(options: PlatformConfigOptions) {
  const { vault } = options;

  async function load(s: TenantSession, key: string, lock = false): Promise<Row | undefined> {
    return (await s.query<Row>(`SELECT setting_key,value,secret_ref,origin,version,applied_version,updated_by,updated_at FROM fundacao.platform_settings WHERE tenant_id=$1 AND setting_key=$2${lock ? ' FOR UPDATE' : ''}`, [s.tenantId, key])).rows[0];
  }
  async function lockKey(s: TenantSession, key: string): Promise<void> {
    await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`platform-config\n${s.tenantId}\n${key}`]);
  }
  async function guard(s: TenantSession, actor: Principal): Promise<void> { if (!(await hasInstallationAdminRole(s, actor))) throw new Refusal(403, 'forbidden'); }
  function view(f: FieldDef, r: Row | undefined): FieldView {
    const pending = !!r && r.version > r.applied_version;
    return {
      key: f.key, group: f.group, label: f.label, kind: f.kind, apply: f.apply, envName: f.env,
      value: f.kind === 'secret' ? null : r?.value ?? null, secretConfigured: f.kind === 'secret' && !!r?.secret_ref,
      origin: r?.origin ?? null, locked: r?.origin === 'env', version: r?.version ?? 0, updatedBy: r?.updated_by ?? null, updatedAt: r ? r.updated_at.toISOString() : null,
      pendingApply: pending, pendingAction: pending ? f.apply : null,
    };
  }
  async function write(s: TenantSession, actor: Principal, requestId: string, f: FieldDef, before: Row | undefined, next: { value: string | null; secretRef: SecretRef | null; origin: 'env' | 'admin'; action: Action }): Promise<Row> {
    const version = (before?.version ?? 0) + 1;
    await s.query(`INSERT INTO fundacao.platform_settings (tenant_id,setting_key,value,secret_ref,origin,version,updated_by) VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7)
      ON CONFLICT (tenant_id,setting_key) DO UPDATE SET value=EXCLUDED.value,secret_ref=EXCLUDED.secret_ref,origin=EXCLUDED.origin,version=EXCLUDED.version,updated_by=EXCLUDED.updated_by,updated_at=clock_timestamp()`,
    [s.tenantId, f.key, next.value, next.secretRef ? JSON.stringify(next.secretRef) : null, next.origin, version, actor.subjectId]);
    await s.query('INSERT INTO fundacao.platform_settings_history (tenant_id,setting_key,version,action,value,secret_ref,origin,actor) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8)',
      [s.tenantId, f.key, version, next.action, next.value, next.secretRef ? JSON.stringify(next.secretRef) : null, next.origin, actor.subjectId]);
    // Audit: only key, action, origin and version; never the value or text of the secret.
    await record(s, { principal: actor, operation: 'platform_config.' + next.action, resource: { kind: 'installation', id: 'platform-config', version: f.key }, decision: 'allowed', policyVersion: NO_POLICY, requestId, payload: { key: f.key, origin: next.origin, version, secretConfigured: next.secretRef !== null } });
    return (await load(s, f.key))!;
  }
  async function putSecret(s: TenantSession, actor: Principal, requestId: string, f: FieldDef, before: Row | undefined, secret: string): Promise<SecretRef> {
    if (!vault.isOpen) throw new Refusal(503, 'dependency_unavailable');
    const ref = await vault.put(s, { actor, requestId }, { workspaceId: VAULT_WORKSPACE, id: `platform.${f.key}`, revision: String((before?.version ?? 0) + 1), value: secret });
    if (before?.secret_ref) await vault.revoke(s, { actor, requestId }, VAULT_WORKSPACE, before.secret_ref);
    return ref;
  }
  async function readSecretText(s: TenantSession, actor: Principal, requestId: string, ref: SecretRef): Promise<string | null> {
    const opened = await vault.open(s, { ...actor, workspaceId: VAULT_WORKSPACE }, requestId, ref);
    if (!opened.granted) { console.error(`platform-config: ${ref.id} secret denied (${opened.reason})`); return null; }
    const text = opened.value.toString('utf8');
    opened.value.fill(0);
    return text;
  }

  return {
    fields: platformFields,

    async list(s: TenantSession, actor: Principal): Promise<{ items: FieldView[] }> {
      await guard(s, actor);
      const rows = (await s.query<Row>('SELECT setting_key,value,secret_ref,origin,version,applied_version,updated_by,updated_at FROM fundacao.platform_settings WHERE tenant_id=$1', [s.tenantId])).rows;
      return { items: platformFields.map(f => view(f, rows.find(r => r.setting_key === f.key))) };
    },

    /** Saves a field (or changes the secret: rotation). Field locked by .env refuses; old version gives 409; invalid credentials does not enter. */
    async set(s: TenantSession, actor: Principal, requestId: string, key: string, input: { value: string; expectedVersion: number }): Promise<FieldView> {
      await guard(s, actor);
      const f = fieldOf(key);
      if (!f) throw new Refusal(404, 'not_found');
      const value = validateValue(f, input?.value);
      await lockKey(s, key);
      const before = await load(s, key, true);
      if (before?.origin === 'env') throw conflict(key);
      if ((before?.version ?? 0) !== input.expectedVersion) throw new Refusal(409, 'revision_conflict');
      if (f.kind === 'secret') {
        const endpoint = endpointOfKey[key];
        if (endpoint && !(await load(s, endpoint))?.value) throw new Refusal(422, 'invalid_schema', [{ field: key, reason: 'invalid' }]);
        if (options.verify && !(await options.verify(f, value))) throw new Refusal(422, 'invalid_schema', [{ field: key, reason: 'invalid' }]);
        const ref = await putSecret(s, actor, requestId, f, before, value);
        return view(f, await write(s, actor, requestId, f, before, { value: null, secretRef: ref, origin: 'admin', action: before?.secret_ref ? 'rotate' : 'set' }));
      }
      return view(f, await write(s, actor, requestId, f, before, { value, secretRef: null, origin: 'admin', action: 'set' }));
    },

    /**
     * * Removes the secret (repeats revision in the vault) or, in a field that is not secret, clears the value and returns to the default ("Not set"). In both cases it is a new
     * version audited (`revoke` action in history) and the effect is that you never have configured: the application follows the same rule (`reload`/`restart`). No value, 409.
     */
    async revoke(s: TenantSession, actor: Principal, requestId: string, key: string, expectedVersion: number): Promise<FieldView> {
      await guard(s, actor);
      const f = fieldOf(key);
      if (!f) throw new Refusal(404, 'not_found');
      await lockKey(s, key);
      const before = await load(s, key, true);
      if (before?.origin === 'env') throw conflict(key);
      if ((before?.version ?? 0) !== expectedVersion) throw new Refusal(409, 'revision_conflict');
      if (f.kind === 'secret') {
        if (!before?.secret_ref) throw conflict(key);
        await vault.revoke(s, { actor, requestId }, VAULT_WORKSPACE, before.secret_ref);
      } else if (!before?.value) throw conflict(key);
      else if (keyOfEndpoint[key] && (await load(s, keyOfEndpoint[key]!))?.secret_ref) throw conflict(key);
      return view(f, await write(s, actor, requestId, f, before, { value: null, secretRef: null, origin: 'admin', action: 'revoke' }));
    },

    /** Returns the field to the state of a previous version (turns a new version). Secret only returns if the revision is still valid: revoked, the installer needs to re-report. */
    async rollback(s: TenantSession, actor: Principal, requestId: string, key: string, toVersion: number, expectedVersion: number): Promise<FieldView> {
      await guard(s, actor);
      const f = fieldOf(key);
      if (!f) throw new Refusal(404, 'not_found');
      await lockKey(s, key);
      const before = await load(s, key, true);
      if (before?.origin === 'env') throw conflict(key);
      if ((before?.version ?? 0) !== expectedVersion) throw new Refusal(409, 'revision_conflict');
      const old = (await s.query<{ value: string | null; secret_ref: SecretRef | null }>('SELECT value,secret_ref FROM fundacao.platform_settings_history WHERE tenant_id=$1 AND setting_key=$2 AND version=$3', [s.tenantId, key, toVersion])).rows[0];
      if (!old || toVersion >= (before?.version ?? 0)) throw new Refusal(404, 'not_found');
      if (old.secret_ref && !(await vault.exists(s, VAULT_WORKSPACE, old.secret_ref))) throw conflict(key);
      if (old.secret_ref && before?.secret_ref && JSON.stringify(old.secret_ref) !== JSON.stringify(before.secret_ref)) await vault.revoke(s, { actor, requestId }, VAULT_WORKSPACE, before.secret_ref);
      return view(f, await write(s, actor, requestId, f, before, { value: old.value, secretRef: old.secret_ref, origin: 'admin', action: 'rollback' }));
    },

    async history(s: TenantSession, actor: Principal, key: string): Promise<{ items: Array<{ version: number; action: Action; origin: 'env' | 'admin'; actor: string; at: string; value: string | null; secretConfigured: boolean }> }> {
      await guard(s, actor);
      const f = fieldOf(key);
      if (!f) throw new Refusal(404, 'not_found');
      const rows = (await s.query<{ version: number; action: Action; origin: 'env' | 'admin'; actor: string; at: Date; value: string | null; secret_ref: unknown }>('SELECT version,action,origin,actor,at,value,secret_ref FROM fundacao.platform_settings_history WHERE tenant_id=$1 AND setting_key=$2 ORDER BY version DESC LIMIT 100', [s.tenantId, key])).rows;
      return { items: rows.map(r => ({ version: r.version, action: r.action, origin: r.origin, actor: r.actor, at: r.at.toISOString(), value: f.kind === 'secret' ? null : r.value, secretConfigured: r.secret_ref !== null })) };
    },

    /** The process warns that it applied the current versions (rereading to `reload`, starting to `restart`). */
    async markApplied(s: TenantSession, keys?: string[]): Promise<void> {
      await s.query('UPDATE fundacao.platform_settings SET applied_version=version WHERE tenant_id=$1 AND applied_version<>version AND ($2::text[] IS NULL OR setting_key=ANY($2))', [s.tenantId, keys ?? null]);
    },

    /** Field value that is not a secret, for those who consume the configuration. */
    async value(s: TenantSession, key: string): Promise<string | null> {
      const f = fieldOf(key);
      if (!f || f.kind === 'secret') return null;
      return (await load(s, key))?.value ?? null;
    },
    /** Text of the secret, open to a call (audited by the vault). Repeated or absent: null. */
    async secret(s: TenantSession, actor: Principal, requestId: string, key: string): Promise<string | null> {
      const f = fieldOf(key);
      if (!f || f.kind !== 'secret') return null;
      const r = await load(s, key);
      return r?.secret_ref ? readSecretText(s, actor, requestId, r.secret_ref) : null;
    },
    /** Recorded secret reference (never text). */
    async secretRef(s: TenantSession, key: string): Promise<SecretRef | null> {
      const f = fieldOf(key);
      if (!f || f.kind !== 'secret') return null;
      return (await load(s, key))?.secret_ref ?? null;
    },
    /** Opens a reference from the platform for a call (audited by the vault). */
    async openRef(s: TenantSession, actor: Principal, requestId: string, ref: SecretRef): Promise<string | null> { return readSecretText(s, actor, requestId, ref); },
    /** Is the review still valid in the vault (it was not revoked)? */
    async refLive(s: TenantSession, ref: SecretRef): Promise<boolean> { return vault.exists(s, VAULT_WORKSPACE, ref); },
    /** Gross record of a field, for those who decide precedence (version and origin). */
    async current(s: TenantSession, key: string): Promise<{ value: string | null; secretRef: SecretRef | null; origin: 'env' | 'admin'; version: number } | null> {
      if (!fieldOf(key)) return null;
      const r = await load(s, key);
      return r ? { value: r.value, secretRef: r.secret_ref, origin: r.origin, version: r.version } : null;
    },
    /** What Tess uses to talk to the model: only from the platform configuration, never from the registration of the providers of IA/ML screens. */
    async tessModel(s: TenantSession, actor: Principal, requestId: string): Promise<{ baseUrl: string | null; model: string | null; apiKey: string | null }> {
      return { baseUrl: await this.value(s, 'tess.model.base_url'), model: await this.value(s, 'tess.model.name'), apiKey: await this.secret(s, actor, requestId, 'tess.model.api_key') };
    },

    /** Take .env to the register and to the vault (`datacube up` and `dev atualizar`). The value of .env wins and locks the field; without .env the field is released and gets the last value. */
    async syncFromEnv(s: TenantSession, actor: Principal, requestId: string, env: Record<string, string | undefined>, applyConnectorApp?: ConnectorAppApplier, readFile: (path: string) => string = p => readFileSync(p, 'utf8')): Promise<EnvSyncReport> {
      await guard(s, actor);
      const report: EnvSyncReport = { applied: [], unchanged: [], released: [], invalid: [] };
      const fromEnv = (name: string): string | undefined => {
        const file = env[`${name}_FILE`];
        if (file) { const v = readFile(file).trim(); return v || undefined; }
        const direct = env[name]?.trim();
        return direct || undefined;
      };
      const plain = new Map<string, string>();
      for (const f of platformFields) {
        await lockKey(s, f.key);
        const before = await load(s, f.key, true);
        let raw: string | undefined;
        try { raw = fromEnv(f.env); } catch { report.invalid.push(f.key); continue; }
        if (raw === undefined) {
          if (before?.origin === 'env') { await write(s, actor, requestId, f, before, { value: before.value, secretRef: before.secret_ref, origin: 'admin', action: 'env_release' }); report.released.push(f.key); }
          continue;
        }
        let value: string;
        try { value = validateValue(f, raw); } catch { report.invalid.push(f.key); continue; }
        plain.set(f.key, value);
        if (before?.origin === 'env') {
          const same = f.kind === 'secret' ? (before.secret_ref ? (await readSecretText(s, actor, requestId, before.secret_ref)) === value : false) : before.value === value;
          if (same) { report.unchanged.push(f.key); continue; }
        }
        if (f.kind === 'secret') {
          const ref = await putSecret(s, actor, requestId, f, before, value);
          await write(s, actor, requestId, f, before, { value: null, secretRef: ref, origin: 'env', action: 'env_apply' });
        } else await write(s, actor, requestId, f, before, { value, secretRef: null, origin: 'env', action: 'env_apply' });
        report.applied.push(f.key);
      }
      // Connectors OAuth Apps: .env complete (id, secret and redirect) wins what admin has registered on the connectors screen.
      if (applyConnectorApp) for (const app of connectorApps) {
        const keys = ['client_id', 'client_secret', 'redirect_uri'].map(k => `connector.${app}.${k}`);
        if (!keys.every(k => plain.has(k)) || !keys.some(k => report.applied.includes(k))) continue;
        await applyConnectorApp(app, { clientId: plain.get(keys[0]!)!, clientSecret: plain.get(keys[1]!)!, redirectUri: plain.get(keys[2]!)! });
      }
      return report;
    },

    /** Who locks the OAuth app from a provider: `env` if the client ID came from .env (the connector screen shows the locked value and source). */
    async connectorAppLock(s: TenantSession, app: string): Promise<{ origin: 'env' | 'admin'; version: number; updatedAt: string } | null> {
      const r = await load(s, `connector.${app}.client_id`);
      return r?.origin === 'env' ? { origin: 'env', version: r.version, updatedAt: r.updated_at.toISOString() } : null;
    },
  };
}
export type PlatformConfig = ReturnType<typeof createPlatformConfig>;

/** Only to compare without saving the value: short string digest. Do not go to database. */
export const shortDigest = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 12);
