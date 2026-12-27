// DAT-248 (ONT-01, ONT-02, ONT-11): Health issues, Cleanup and Sync now of Ontology Manager.
// Health and Cleanup are calculated at each reading, only on the types that the person reads from the versions, objects and outbox (no saved copy).
// "Sync now" records the `ontology.type_sync_requested` event in the output: the projection (which runs on the worker with the snapshot reader) consumes the
// event and takes the type to the current font snapshot, including when the type is manually synchronised.
import { record } from '@datacube/audit';
import { Denied, beginIdempotent, finishIdempotent, hidden } from '@datacube/catalog';
import { Refusal, assertValid, digest } from '@datacube/contracts-ts';
import type { ObjectTypeVersion, OntologyCleanupCandidate, OntologyCleanupList, OntologyHealthIssue, OntologyHealthReport } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { typeIdPattern, typeVersionLabel } from './ids.ts';
import { loadHeads, loadType, propertiesOf, relationsOf, sourceRefs, typeRef } from './model.ts';
import { typeAccess } from './query.ts';
import { decide } from '@datacube/policy';
import type { TypeAccess } from './query.ts';
import { convertibleSource } from './source-conversion.ts';
import { authorize, policyRef } from './runtime.ts';
import type { OntologyContext, Runtime } from './runtime.ts';
import { manualSync } from './type-metadata.ts';
import { countObjects } from './objects.ts';
import { getTypeVersion } from './types.ts';

const limit = 2000;

async function deleted(s: TenantSession, ws: string, kind: 'dataset' | 'object-type', id: string): Promise<boolean> {
  return ((await s.query('SELECT 1 FROM fundacao.deletion_ledger WHERE tenant_id=$1 AND workspace_id=$2 AND resource_kind=$3 AND resource_id=$4', [s.tenantId, ws, kind, id])).rowCount ?? 0) > 0;
}

/** Types that a person reads, in the order of the Ontology Manager lists. */
async function readableTypes(rt: Runtime, s: TenantSession, i: ResolvedIdentity, ctx: OntologyContext): Promise<TypeAccess[]> {
  const result: TypeAccess[] = [];
  for (const head of await loadHeads(s, i.principal.workspaceId)) {
    const access = await typeAccess(rt, s, i, head.type_id, undefined, 'read', ctx);
    if (!(access instanceof Denied)) result.push(access);
  }
  return result;
}

/** Live objects of the worthless type on the property. Only without line filter: the count cannot reveal object that the person does not see. */
async function emptyCount(s: TenantSession, ws: string, access: TypeAccess, name: string): Promise<number | null> {
  if (access.rowFilter !== null || access.decision.rowFilterDigest !== null) return null;
  return (await s.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM ontologia.objects WHERE tenant_id=$1 AND workspace_id=$2 AND type_id=$3 AND lifecycle<>'tombstone' AND (NOT properties ? $4 OR properties->$4->>'type'='null')`,
    [s.tenantId, ws, access.row.type_id, name])).rows[0]!.n;
}

async function liveCount(rt: Runtime, s: TenantSession, i: ResolvedIdentity, access: TypeAccess, ctx: OntologyContext): Promise<number | null> {
  const counted = await countObjects(rt, s, i, { type: typeRef(s, i.principal.workspaceId, access.row) }, ctx);
  return counted instanceof Denied ? null : counted.count;
}

/** GET /v1/ontology-health: problems of the types that the person reads. Error first, then warning and information; within the group, in the order of the types. */
export async function ontologyHealth(rt: Runtime, s: TenantSession, i: ResolvedIdentity, ctx: OntologyContext): Promise<OntologyHealthReport> {
  const ws = i.principal.workspaceId, items: OntologyHealthIssue[] = [];
  const push = (issue: OntologyHealthIssue) => { if (items.length < limit) items.push(issue); };
  for (const access of await readableTypes(rt, s, i, ctx)) {
    const typeId = access.row.type_id, definition = access.row.definition;
    const visible = new Map(access.visible.map(property => [property.name, property]));
    // The projection failure only appears for those who already show it (the same Overview rule).
    const version = await getTypeVersion(rt, s, i, typeId, 'current', ctx);
    if (!(version instanceof Denied) && (version.projection as { failure?: unknown }).failure) push({ severity: 'error', code: 'projection_failed', typeId });
    const columns = new Map<string, { name: string; type: string }[]>();
    let allSourcesRead = true;
    for (const ref of sourceRefs(access.row)) {
      if (await deleted(s, ws, 'dataset', ref.id)) { push({ severity: 'error', code: 'source_deleted', typeId }); allSourcesRead = false; continue; }
      const dataset = await rt.catalog.datasetAccess(s, i, ref.id, ctx);
      if (dataset instanceof Denied) { allSourcesRead = false; continue; }
      for (const column of dataset.schema.columns) if (dataset.decision.allowedColumns.includes(column.name)) columns.set(column.name, [...(columns.get(column.name) ?? []), column]);
    }
    for (const property of propertiesOf(access.row)) {
      if (property.owner !== 'source' || !visible.has(property.name)) continue;
      const spec = definition.properties.find(entry => entry.column.name === property.name);
      const found = columns.get(property.name);
      if (!found) { if (allSourcesRead) push({ severity: 'error', code: 'source_column_missing', typeId, property: property.name }); continue; }
      if (spec?.sourceEncoding === 'json') continue;
      if (!found.some(column => convertibleSource(column as never, property.column))) push({ severity: 'warning', code: 'source_column_changed', typeId, property: property.name });
    }
    for (const relation of relationsOf(access.row)) {
      if (relation.targetType.id !== typeId && await deleted(s, ws, 'object-type', relation.targetType.id)) push({ severity: 'error', code: 'link_target_missing', typeId, relation: relation.name });
    }
    for (const spec of definition.properties) {
      if (spec.required !== true || !visible.has(spec.column.name)) continue;
      const missing = await emptyCount(s, ws, access, spec.column.name);
      if (missing) push({ severity: 'warning', code: 'required_values_missing', typeId, property: spec.column.name, count: missing });
    }
    if (manualSync(definition)) {
      const waiting = (await s.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM fundacao.outbox e WHERE e.tenant_id=$1 AND e.workspace_id=$2 AND e.event_type='dataset.snapshot_committed' AND e.aggregate_id = ANY($3::text[])
            AND NOT EXISTS (SELECT 1 FROM ontologia.projection_runs r WHERE r.tenant_id=e.tenant_id AND r.workspace_id=e.workspace_id AND r.event_id=e.event_id AND r.type_id=$4)
            AND e.sequence > coalesce((SELECT max(x.sequence) FROM fundacao.outbox x JOIN ontologia.projection_runs r ON r.tenant_id=x.tenant_id AND r.workspace_id=x.workspace_id AND r.event_id=x.event_id
                                        WHERE x.tenant_id=$1 AND x.workspace_id=$2 AND r.type_id=$4), 0)`,
        [s.tenantId, ws, sourceRefs(access.row).map(ref => ref.id), typeId])).rows[0]!.n;
      if (waiting) push({ severity: 'info', code: 'sync_waiting', typeId, count: waiting });
    }
    if (definition.titleProperty === undefined) push({ severity: 'info', code: 'no_title', typeId });
    if (!definition.description?.trim()) push({ severity: 'info', code: 'no_description', typeId });
    if (await liveCount(rt, s, i, access, ctx) === 0) push({ severity: 'info', code: 'no_objects', typeId });
  }
  const rank = { error: 0, warning: 1, info: 2 } as const;
  items.sort((a, b) => rank[a.severity] - rank[b.severity]);
  return assertValid<OntologyHealthReport>('OntologyHealthReport', { items, checkedAt: rt.now().toISOString() });
}

/**
 * * GET /v1/ontology-cleanup: which can leave without breaking anything. Type without object, without Action and without link (of no type); valueless
 * property in any object, which is not key, title, latitude/longitude, link key, series or derivative operating. Only for those who can exclude the type (type) or edit
 * it (property): is the list of those who clean. `actionsUsing` comes from the owner of the actions.
 */
export async function ontologyCleanup(rt: Runtime, s: TenantSession, i: ResolvedIdentity, actionsUsing: (typeId: string) => Promise<readonly string[]>, ctx: OntologyContext): Promise<OntologyCleanupList> {
  const ws = i.principal.workspaceId, items: OntologyCleanupCandidate[] = [];
  const heads = await loadHeads(s, ws);
  for (const access of await readableTypes(rt, s, i, ctx)) {
    if (items.length >= limit) break;
    const typeId = access.row.type_id, definition = access.row.definition, version = typeVersionLabel(access.row.version_no);
    // Unaudited decisions (such as withoutSensitive): they only choose what is on the list, they don't release anything.
    const can = async (operation: 'write' | 'delete') => (await decide(s, i, { resource: policyRef(s, ws, 'object-type', typeId), operation, purpose: i.principal.purpose }, { ...rt.policy, now: rt.now })).allow;
    if (!await can('write')) continue;
    const count = await liveCount(rt, s, i, access, ctx);
    if (count === null) continue;
    const linked = relationsOf(access.row).length > 0 || heads.some(head => head.type_id !== typeId && relationsOf(head).some(relation => relation.targetType.id === typeId));
    if (count === 0 && !linked && (await actionsUsing(typeId)).length === 0 && await can('delete')) {
      items.push({ kind: 'object-type', typeId, reason: 'type_unused', version });
      continue;
    }
    if (count === 0) continue;
    const kept = new Set<string>([definition.identifierProperty, ...(definition.titleProperty ? [definition.titleProperty] : []),
      ...(definition.geoProperties ? [definition.geoProperties.latitude, definition.geoProperties.longitude] : []),
      ...relationsOf(access.row).flatMap(relation => relation.sourceProperty ? [relation.sourceProperty] : []),
      ...(definition.timeSeries ?? []).flatMap(item => [item.name, item.seriesIdProperty]),
      ...propertiesOf(access.row).flatMap(property => property.derivation?.arguments ?? [])]);
    for (const property of access.visible) {
      if (kept.has(property.name) || items.length >= limit) continue;
      if (await emptyCount(s, ws, access, property.name) === count) items.push({ kind: 'property', typeId, property: property.name, reason: 'property_empty', version });
    }
  }
  return assertValid<OntologyCleanupList>('OntologyCleanupList', { items, checkedAt: rt.now().toISOString() });
}

/**
 * * POST /v1/object-types/{id}/sync (Data sources, "Sync now"). Requires type writing, If-Match with current version and Idempotency-Key. Do not create version:
 * record the request in the outbox (the projection worker consumes) and cleans the type failure retreat for the next pass try already.
 */
export async function requestTypeSync(rt: Runtime, s: TenantSession, i: ResolvedIdentity, typeId: string, expectedVersion: number, key: string, ctx: OntologyContext): Promise<ObjectTypeVersion | Denied> {
  const ws = i.principal.workspaceId;
  if (!typeIdPattern.test(typeId) || !await loadType(s, ws, typeId)) return hidden();
  const decision = await authorize(rt, s, i, policyRef(s, ws, 'object-type', typeId), 'write', ctx);
  if (decision instanceof Denied) return decision;
  const hash = digest({ ws, typeId, expectedVersion });
  const started = await beginIdempotent<ObjectTypeVersion>(s, i.principal.subjectId, 'ontology.type.sync', key, hash);
  if (started.replay) return getTypeVersion(rt, s, i, typeId, 'current', ctx);
  await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`ontology-type\n${s.tenantId}\n${ws}\n${typeId}`]);
  const current = await loadType(s, ws, typeId);
  if (!current) return hidden();
  if (current.version_no !== expectedVersion) throw new Refusal(409, 'revision_conflict', [{ field: 'if-match', reason: 'conflict' }]);
  await s.query(
    `INSERT INTO fundacao.outbox(tenant_id,workspace_id,aggregate_id,aggregate_version,event_type,causation_id,correlation_id,payload) VALUES($1,$2,$3,$4,'ontology.type_sync_requested',$5,$6,$7::jsonb)`,
    [s.tenantId, ws, typeId, current.version_no, ctx.requestId, ctx.traceId ?? ctx.requestId, JSON.stringify({ typeId, version: current.version_no })]);
  await s.query('DELETE FROM ontologia.projection_failures WHERE tenant_id=$1 AND workspace_id=$2 AND type_id=$3', [s.tenantId, ws, typeId]);
  await record(s, { principal: i.principal, operation: 'ontology.type.sync', resource: { kind: 'object-type', id: typeId, version: typeVersionLabel(current.version_no) }, decision: 'allowed', policyVersion: decision.policyVersion, requestId: ctx.requestId, ...(ctx.traceId ? { traceId: ctx.traceId } : {}), payload: { sources: sourceRefs(current).map(ref => ref.id), sourceSync: current.definition.sourceSync ?? 'automatic' } });
  const result = await getTypeVersion(rt, s, i, typeId, 'current', ctx);
  if (result instanceof Denied) return result;
  await finishIdempotent(s, i.principal.subjectId, 'ontology.type.sync', key, hash, result);
  return result;
}
