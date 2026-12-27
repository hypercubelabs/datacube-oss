// Feature enablement of account (Account console › Settings › Feature enablement). The account is installation; the switches are in
// fundacao.account_features (one document per account, with revision) and each change enters fundacao.account_feature_history and audit.
// Anyone in the installation reads (screens need to know what is on); only Account admin, with its own session, writes.
// Only connects what is in Datacube: the others stay `available: false` with the reason and refuse writing (422).
import type { TenantSession } from '@datacube/db';
import { NO_POLICY, record } from '@datacube/audit';
import { digest, Refusal } from '@datacube/contracts-ts';
import type { AccountFeatureHistory, AccountFeatures, Principal } from '@datacube/contracts-ts';
import { beginIdempotent, finishIdempotent } from '@datacube/catalog';
import { hasInstallationAdminRole } from './platform-config.ts';

export const accountFeatureKeys = ['personal_compute', 'web_terminal', 'admin_protection', 'partner_ai', 'predictive_optimization', 'volume_download', 'tess'] as const;
export type AccountFeatureKey = typeof accountFeatureKeys[number];
const notAvailable = 'Not available in this installation';
/** What exists in Datacube and the default of each (connected: who already uses continues to use until the administrator shuts down). */
// `phase`: preview phase shown in the Account Console (ACC-06) Previews tab; null is stable resource. liga/desliga status is the same here.
const catalog: Record<AccountFeatureKey, { available: boolean; default: boolean; phase: 'public_preview' | 'beta' | null }> = {
  personal_compute: { available: false, default: false, phase: null }, web_terminal: { available: false, default: false, phase: null },
  admin_protection: { available: false, default: false, phase: null }, partner_ai: { available: false, default: false, phase: 'public_preview' },
  predictive_optimization: { available: false, default: false, phase: null },
  volume_download: { available: true, default: true, phase: null }, tess: { available: true, default: true, phase: 'beta' },
};
type Row = { flags: Record<string, boolean>; revision: number; updated_by: string; updated_at: Date };

async function load(s: TenantSession, lock = false): Promise<Row | undefined> {
  return (await s.query<Row>(`SELECT flags,revision,updated_by,updated_at FROM fundacao.account_features WHERE tenant_id=$1${lock ? ' FOR UPDATE' : ''}`, [s.tenantId])).rows[0];
}
function view(row: Row | undefined): AccountFeatures {
  return {
    revision: row?.revision ?? 0,
    items: accountFeatureKeys.map(key => {
      const c = catalog[key];
      return { key, enabled: c.available ? row?.flags[key] ?? c.default : false, available: c.available, reason: c.available ? null : notAvailable, phase: c.phase };
    }),
    updatedBy: row?.updated_by ?? null, updatedAt: row ? row.updated_at.toISOString() : null,
  };
}
function human(actor: Principal): void { if (actor.subjectKind !== 'human' || actor.delegatedSubjectId) throw new Refusal(403, 'forbidden'); }
async function guard(s: TenantSession, actor: Principal): Promise<void> {
  human(actor);
  if (!(await hasInstallationAdminRole(s, actor))) throw new Refusal(403, 'forbidden', [], { message: 'Only an account admin can change account features.' });
}

/** Anyone with their own session. */
export async function readAccountFeatures(s: TenantSession, actor: Principal): Promise<AccountFeatures> {
  human(actor);
  return view(await load(s));
}
export async function accountFeatureHistory(s: TenantSession, actor: Principal): Promise<AccountFeatureHistory> {
  await guard(s, actor);
  const rows = (await s.query<{ revision: number; feature: string; enabled: boolean; actor: string; at: Date }>('SELECT revision,feature,enabled,actor,at FROM fundacao.account_feature_history WHERE tenant_id=$1 ORDER BY revision DESC LIMIT 200', [s.tenantId])).rows;
  return { items: rows.map(r => ({ revision: r.revision, key: r.feature as AccountFeatureKey, enabled: r.enabled, actor: r.actor, at: r.at.toISOString() })) };
}

/** Turn on or off a resource. Old revision: 409; feature that does not exist here: 422; repeat the same call returns the same answer. */
export async function setAccountFeature(s: TenantSession, actor: Principal, requestId: string, input: { key: AccountFeatureKey; enabled: boolean }, expected: number, idempotencyKey: string): Promise<AccountFeatures> {
  await guard(s, actor);
  const operation = 'settings.account-features', payload = digest({ input, expected });
  const replay = await beginIdempotent<AccountFeatures>(s, actor.subjectId, operation, idempotencyKey, payload);
  if (replay.replay) return replay.replay;
  const entry = catalog[input.key];
  if (!entry) throw new Refusal(422, 'invalid_schema', [{ field: 'key', reason: 'invalid' }]);
  if (!entry.available) throw new Refusal(422, 'capability_unsupported', [{ field: 'key', reason: 'unsupported' }], { message: notAvailable });
  await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`account-features\n${s.tenantId}`]);
  const before = await load(s, true);
  if ((before?.revision ?? 0) !== expected) throw new Refusal(409, 'revision_conflict');
  const revision = expected + 1, flags = { ...(before?.flags ?? {}), [input.key]: input.enabled };
  await s.query(`INSERT INTO fundacao.account_features (tenant_id,flags,revision,updated_by) VALUES ($1,$2::jsonb,$3,$4)
    ON CONFLICT (tenant_id) DO UPDATE SET flags=EXCLUDED.flags,revision=EXCLUDED.revision,updated_by=EXCLUDED.updated_by,updated_at=clock_timestamp()`, [s.tenantId, JSON.stringify(flags), revision, actor.subjectId]);
  await s.query('INSERT INTO fundacao.account_feature_history (tenant_id,revision,feature,enabled,actor) VALUES ($1,$2,$3,$4,$5)', [s.tenantId, revision, input.key, input.enabled, actor.subjectId]);
  await record(s, { principal: actor, operation: 'fundacao.account-feature.set', resource: { kind: 'installation', id: 'account-features', version: input.key }, decision: 'allowed', policyVersion: NO_POLICY, requestId, payload: { feature: input.key, enabled: input.enabled, revision } });
  const next = view(await load(s));
  await finishIdempotent(s, actor.subjectId, operation, idempotencyKey, payload, next);
  return next;
}
