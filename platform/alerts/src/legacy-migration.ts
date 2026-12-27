// DAT-248 (E6-22): Legacy alerts (fixed in a saved query version) have been retired. The installation converts each into the new
// alert, with own SQL, without losing anything: SQL, parameters, tables and the fixed version artifact saw the internal alert query
// (`sample-alert-<id>`, the same as an alert created in the editor), and the definition gets a new revision and version. The old versions
// start pointing to internal copies of the versions they fixed, so Restore does not bring back the legacy. Saved query continues
// A warning whose fixed version no longer exists (or has no artifact) remains as it is and is returned in `kept`.
// Runs the bootstrap of the installation (migratory role, by tenant); it is idempotent: what has already been converted no longer appears in the selection.
import { NO_POLICY, record } from '@datacube/audit';
import type { Principal } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import { alertQueryPrefix, artifactManifest, loadQuery, queryRef } from '@datacube/queries';
import { getArtifact, registerArtifact } from '@datacube/runs';
import { indexUpsert } from '@datacube/search';

type QueryPin = { tenantId: string; workspaceId: string; kind: 'query'; id: string; version: string };
interface Row { workspace_id: string; automation_id: string; owner_subject_id: string; spec: { name: string; query: QueryPin } & Record<string, unknown>; revision: number; run_as_subject_id: string | null; state: string; status: string }
interface VersionRow { version_no: number; spec: { query: QueryPin } & Record<string, unknown> }
export interface LegacyAlertMigration { migrated: string[]; kept: string[] }

const requestId = 'installation-legacy-alerts-migration';
const pinKey = (q: QueryPin) => `${q.id}\n${q.version}`;
const isLegacyPin = (q: QueryPin | undefined): q is QueryPin => !!q && typeof q.id === 'string' && !q.id.startsWith(alertQueryPrefix);

/** Copy a saved query version for internal query `internalId` (version 1), with the same executable artifact. null: there is nothing to copy. */
async function copyPinned(session: TenantSession, workspaceId: string, pin: QueryPin, internalId: string, owner: string, actor: Principal, at: Date): Promise<QueryPin | null> {
  const target: QueryPin = { tenantId: session.tenantId, workspaceId, kind: 'query', id: internalId, version: '1' };
  const saved = /^[1-9][0-9]{0,8}$/.test(pin.version) ? await loadQuery(session, workspaceId, pin.id, Number(pin.version)) : null;
  const artifact = saved ? await getArtifact(session, workspaceId, 'query', pin.id, pin.version) : null;
  if (!saved || saved.state !== 'published' || !artifact?.content) return null;
  // Internal consultation with this already recorded id: only serves if it runs the same artifact; it is never overwritten.
  const existing = await loadQuery(session, workspaceId, internalId, 1);
  if (existing) return existing.artifact_digest === artifact.manifest.digest ? target : null;
  const { manifest, digest } = artifactManifest(queryRef(session.tenantId, workspaceId, internalId, 1), 1, artifact.content, artifact.manifest.dependencies);
  await registerArtifact(session, { actor: { ...actor, workspaceId }, requestId }, { manifest, content: artifact.content });
  await session.query(
    `INSERT INTO transformacao.queries (tenant_id, workspace_id, query_id, version_no, sql_text, dialect, parameters, parameter_defaults, datasets, state, artifact_digest, created_by, created_at, parameter_labels, visualizations, origin_query_id, origin_version_no)
     VALUES ($1, $2, $3, 1, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb, 'published', $9, $10, $11, $12::jsonb, '[]'::jsonb, NULL, NULL)`,
    [session.tenantId, workspaceId, internalId, saved.sql_text, saved.dialect, JSON.stringify(saved.parameters), saved.parameter_defaults === null ? null : JSON.stringify(saved.parameter_defaults),
      JSON.stringify(saved.datasets), digest, owner, at, JSON.stringify(saved.parameter_labels ?? {})]);
  return target;
}

export async function migrateLegacyAlerts(session: TenantSession, now: () => Date = () => new Date()): Promise<LegacyAlertMigration> {
  await session.query("SELECT pg_advisory_xact_lock(hashtext('datacube-legacy-alerts-migration'))");
  const rows = (await session.query<Row>(
    `SELECT workspace_id, automation_id, owner_subject_id, spec, revision, run_as_subject_id, state, status FROM acoes.automations
      WHERE tenant_id=$1 AND kind='alert' AND left(spec->'query'->>'id', ${alertQueryPrefix.length}) <> $2 ORDER BY workspace_id, automation_id FOR UPDATE`,
    [session.tenantId, alertQueryPrefix])).rows;
  const result: LegacyAlertMigration = { migrated: [], kept: [] };
  for (const row of rows) {
    if (!isLegacyPin(row.spec.query)) continue;
    const at = now();
    const actor: Principal = { tenantId: session.tenantId, workspaceId: row.workspace_id, subjectId: 'system-installer', subjectKind: 'service', groups: [], purpose: 'bootstrap', sessionExpiresAt: new Date(at.getTime() + 3_600_000).toISOString() };
    const versions = (await session.query<VersionRow>('SELECT version_no, spec FROM acoes.alert_versions WHERE tenant_id=$1 AND workspace_id=$2 AND automation_id=$3 ORDER BY version_no',
      [session.tenantId, row.workspace_id, row.automation_id])).rows;
    // Map the current pin to `sample-alert-<id>`, as in the editor. Use `sample-alert-<id>.<version>` for older pins.
    // The conversion also records a version, so the editor's version count plus one cannot reuse that suffix.
    // The legacy pin saves the tenant/workspace from when it was created; it only converts what is from the workspace itself (the rest becomes legacy).
    const legacyPins = [row.spec.query, ...versions.map(v => v.spec.query).filter(isLegacyPin)];
    if (legacyPins.some(pin => pin.tenantId !== session.tenantId || pin.workspaceId !== row.workspace_id)) { result.kept.push(row.automation_id); continue; }
    const targets = new Map<string, string>([[pinKey(row.spec.query), `${alertQueryPrefix}${row.automation_id}`]]);
    for (const v of versions) if (isLegacyPin(v.spec.query) && !targets.has(pinKey(v.spec.query))) targets.set(pinKey(v.spec.query), `${alertQueryPrefix}${row.automation_id}.${v.version_no}`);
    await session.query('SAVEPOINT legacy_alert');
    const pins = new Map<string, QueryPin>();
    let complete = true;
    for (const [key, internalId] of targets) {
      const [id, version] = key.split('\n') as [string, string];
      const copied = await copyPinned(session, row.workspace_id, { tenantId: session.tenantId, workspaceId: row.workspace_id, kind: 'query', id, version }, internalId, row.owner_subject_id, actor, at);
      if (!copied) { complete = false; break; }
      pins.set(key, copied);
    }
    if (!complete) {
      await session.query('ROLLBACK TO SAVEPOINT legacy_alert');
      result.kept.push(row.automation_id);
      continue;
    }
    for (const v of versions) if (isLegacyPin(v.spec.query)) await session.query('UPDATE acoes.alert_versions SET spec=$5::jsonb WHERE tenant_id=$1 AND workspace_id=$2 AND automation_id=$3 AND version_no=$4',
      [session.tenantId, row.workspace_id, row.automation_id, v.version_no, JSON.stringify({ ...v.spec, query: pins.get(pinKey(v.spec.query)) })]);
    const spec = { ...row.spec, query: pins.get(pinKey(row.spec.query))! }, revision = row.revision + 1;
    await session.query('UPDATE acoes.automations SET spec=$4::jsonb, revision=$5, updated_at=$6 WHERE tenant_id=$1 AND workspace_id=$2 AND automation_id=$3',
      [session.tenantId, row.workspace_id, row.automation_id, JSON.stringify(spec), revision, at]);
    await session.query(`INSERT INTO acoes.alert_versions (tenant_id,workspace_id,automation_id,version_no,spec,run_as_subject_id,saved_by,saved_at)
      SELECT $1::text,$2::text,$3::text,COALESCE(max(version_no),0)+1,$4::jsonb,$5::text,$6::text,$7::timestamptz FROM acoes.alert_versions WHERE tenant_id=$1::text AND workspace_id=$2::text AND automation_id=$3::text`,
      [session.tenantId, row.workspace_id, row.automation_id, JSON.stringify(spec), row.run_as_subject_id, actor.subjectId, at]);
    await indexUpsert(session, { workspaceId: row.workspace_id, kind: 'alert', id: row.automation_id, version: String(revision), title: row.spec.name, snippet: 'alert', ownerSubjectId: row.owner_subject_id, updatedAt: at, sourceRevision: revision, authorization: { revalidateCheck: 'alert' } });
    await record(session, { principal: actor, operation: 'alerts.migrated', resource: { kind: 'automation', id: row.automation_id }, decision: 'allowed', policyVersion: NO_POLICY, requestId,
      payload: { revision, state: row.state, status: row.status, from: { id: row.spec.query.id, version: row.spec.query.version }, to: spec.query.id, versions: versions.length } });
    await session.query('RELEASE SAVEPOINT legacy_alert');
    result.migrated.push(row.automation_id);
  }
  return result;
}
