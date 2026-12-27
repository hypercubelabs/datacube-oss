// Administrative catalogue of the environment, belonging to the Foundation. Published definition sets a version; never a tag.
import { digest, isValid, Refusal } from '@datacube/contracts-ts';
import type { ResourceRef, RuntimeSelection, RuntimeVersion } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import { record, NO_POLICY } from '@datacube/audit';
import type { AdminContext } from './registry.ts';

export function checkedRuntime(raw: unknown): RuntimeVersion {
  if (!isValid('RuntimeVersion', raw)) throw new Refusal(400, 'invalid_schema');
  const value = raw as RuntimeVersion;
  if (new Set(value.libraries.map(l => l.name)).size !== value.libraries.length
    || value.libraries.some(l => !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(l.name) || !/^[0-9][A-Za-z0-9.+_-]*$/.test(l.version))
    || digest(value.libraries) !== value.librariesDigest) throw new Refusal(400, 'invalid_schema');
  return value;
}

export async function getRuntimeVersion(s: TenantSession, ws: string, selection: RuntimeSelection): Promise<RuntimeVersion | null> {
  return (await s.query<{ descriptor: RuntimeVersion }>('SELECT descriptor FROM fundacao.runtime_versions WHERE tenant_id=$1 AND workspace_id=$2 AND name=$3 AND version=$4 AND retired_at IS NULL', [s.tenantId, ws, selection.name, selection.version])).rows[0]?.descriptor ?? null;
}

/** Only the installer calls this with an approved descriptor. Different content for the same name and version is a conflict. */
export async function registerRuntimeVersion(s: TenantSession, ctx: AdminContext, raw: unknown): Promise<RuntimeVersion> {
  const value = checkedRuntime(raw), ws = ctx.actor.workspaceId;
  if (ctx.actor.tenantId !== s.tenantId) throw new Refusal(404, 'not_found');
  await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`runtime:${s.tenantId}:${ws}:${value.name}:${value.version}`]);
  const prior = (await s.query<{ descriptor: RuntimeVersion; retired_at: Date | null }>('SELECT descriptor,retired_at FROM fundacao.runtime_versions WHERE tenant_id=$1 AND workspace_id=$2 AND name=$3 AND version=$4', [s.tenantId, ws, value.name, value.version])).rows[0];
  if (prior) {
    if (prior.retired_at || digest(prior.descriptor) !== digest(value)) throw new Refusal(409, 'revision_conflict');
    return prior.descriptor;
  }
  // The executable runtime needs to be registered, with the profile digest closed.
  const artifact = (await s.query<{ manifest: { digest: string } }>("SELECT manifest FROM fundacao.artifacts WHERE tenant_id=$1 AND workspace_id=$2 AND artifact_id=$3 AND version=$4 AND kind='runtime'", [s.tenantId, ws, value.name, value.version])).rows[0];
  if (!artifact || artifact.manifest.digest !== value.digest) throw new Refusal(422, 'capability_unsupported');
  const engine = await s.query("SELECT 1 FROM fundacao.engines WHERE tenant_id=$1 AND workspace_id=$2 AND engine_id=$3 AND capabilities->>'runtimeDigest'=$4", [s.tenantId, ws, value.engineId, value.digest]);
  if (!engine.rowCount) throw new Refusal(422, 'capability_unsupported');
  await s.query('INSERT INTO fundacao.runtime_versions(tenant_id,workspace_id,name,version,descriptor) VALUES($1,$2,$3,$4,$5)', [s.tenantId, ws, value.name, value.version, JSON.stringify(value)]);
  await record(s, { principal: ctx.actor, operation: 'runtime.register', resource: { kind: 'runtime', id: value.name }, decision: 'allowed', policyVersion: NO_POLICY, requestId: ctx.requestId, payload: { version: value.version, digest: value.digest, librariesDigest: value.librariesDigest } });
  return value;
}

export async function listRuntimeVersions(s: TenantSession, ws: string): Promise<{ items: RuntimeVersion[] }> {
  const rows = await s.query<{ descriptor: RuntimeVersion }>('SELECT descriptor FROM fundacao.runtime_versions WHERE tenant_id=$1 AND workspace_id=$2 AND retired_at IS NULL ORDER BY name,version LIMIT 1000', [s.tenantId, ws]);
  return { items: rows.rows.map(r => r.descriptor) };
}

/** Just adds the immutable link. FK prevents losing the version that a definition has published. */
export async function bindDefinitionRuntime(s: TenantSession, definition: ResourceRef, selection: RuntimeSelection): Promise<void> {
  if (definition.tenantId !== s.tenantId) throw new Refusal(404, 'not_found');
  await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`runtime:${s.tenantId}:${definition.workspaceId}:${selection.name}:${selection.version}`]);
  const version = await getRuntimeVersion(s, definition.workspaceId, selection);
  // Runtime that the installation did not register (or withdraw): the definition cannot choose it.
  if (!version) throw new Refusal(422, 'capability_unsupported', [{ field: 'runtime', reason: 'unsupported' }]);
  await s.query('INSERT INTO fundacao.runtime_bindings(tenant_id,workspace_id,definition_id,definition_version,runtime_name,runtime_version) VALUES($1,$2,$3,$4,$5,$6)', [s.tenantId, definition.workspaceId, definition.id, definition.version, selection.name, selection.version]);
}

/** The owner calls after saving the revision. The content remains in the owner; here is only the reference. */
export async function bindRuntimeReference(s:TenantSession,definition:ResourceRef,selection:RuntimeSelection):Promise<void>{
  if(definition.tenantId!==s.tenantId||!['job','pipeline'].includes(definition.kind))throw new Refusal(400,'invalid_schema');
  await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`runtime:${s.tenantId}:${definition.workspaceId}:${selection.name}:${selection.version}`]);
  const installed=await getRuntimeVersion(s,definition.workspaceId,selection);
  if(!installed){
    // Previous versions of the catalogue are not implicitly migrated. A record taken is never valid.
    const known=(await s.query('SELECT 1 FROM fundacao.runtime_versions WHERE tenant_id=$1 AND workspace_id=$2 AND name=$3 AND version=$4',[s.tenantId,definition.workspaceId,selection.name,selection.version])).rowCount;
    const legacy=selection.version==='1'&&(await s.query("SELECT 1 FROM fundacao.artifacts WHERE tenant_id=$1 AND workspace_id=$2 AND artifact_id=$3 AND version=$4 AND kind='runtime'",[s.tenantId,definition.workspaceId,selection.name,selection.version])).rowCount;
    if(!known&&legacy)return;
    throw new Refusal(404,'not_found');
  }
  await s.query('INSERT INTO fundacao.runtime_bindings(tenant_id,workspace_id,definition_kind,definition_id,definition_version,runtime_name,runtime_version) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING',[s.tenantId,definition.workspaceId,definition.kind,definition.id,definition.version,selection.name,selection.version]);
}

/** Removes from the catalog only unused version; the history and bytes remain immutable. */
export async function retireRuntimeVersion(s: TenantSession, ctx: AdminContext, selection: RuntimeSelection): Promise<void> {
  const ws = ctx.actor.workspaceId;
  if (ctx.actor.tenantId !== s.tenantId) throw new Refusal(404, 'not_found');
  await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`runtime:${s.tenantId}:${ws}:${selection.name}:${selection.version}`]);
  if (!await getRuntimeVersion(s, ws, selection)) throw new Refusal(404, 'not_found');
  const used = await s.query(`SELECT 1 FROM fundacao.runtime_bindings WHERE tenant_id=$1 AND workspace_id=$2 AND runtime_name=$3 AND runtime_version=$4
    UNION ALL SELECT 1 FROM fundacao.runs WHERE tenant_id=$1 AND workspace_id=$2 AND spec->'runtime'->>'id'=$3 AND spec->'runtime'->>'version'=$4 LIMIT 1`, [s.tenantId, ws, selection.name, selection.version]);
  // Default of the legated settings: does not depend on old code backfill.
  if (used.rowCount || selection.name === 'python-3.12' && selection.version === '1' || selection.name === 'duckdb' && selection.version === '1') throw new Refusal(409, 'revision_conflict');
  await s.query('UPDATE fundacao.runtime_versions SET retired_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND name=$3 AND version=$4', [s.tenantId, ws, selection.name, selection.version]);
  await record(s, { principal: ctx.actor, operation: 'runtime.retire', resource: { kind: 'runtime', id: selection.name }, decision: 'allowed', policyVersion: NO_POLICY, requestId: ctx.requestId, payload: { version: selection.version } });
}
