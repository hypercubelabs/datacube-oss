// Ontology queries. Analyses persistence remains in the Public API Apps.
import { geoAllowed, switchOff } from './type-metadata.ts';
import { Denied, hidden } from '@datacube/catalog';
import { assertValid, isValid, Refusal } from '@datacube/contracts-ts';
import type { AnalysisAggregateQuery, AnalysisGeoQuery, ResourceRef, ObjectAggregateResult, ObjectGeoResult, ObjectQuery } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { Binder, policySql, predicatesOf, requestSql, scopeSql, typeAccess, valueSql } from './query.ts';
import type { TypeAccess } from './query.ts';
import type { Runtime, OntologyContext } from './runtime.ts';
import { parseTypeVersion, typeIdPattern } from './ids.ts';
import { isFilterable } from './typed.ts';
import { analysisBudget, exceeded, invalid } from './analysis-budget.ts';
import { geometryBounds } from './analysis-geometry.ts';
import { geoPage } from './geo.ts';
export { graphObjects, pathObjects } from './analysis-graph.ts';

async function accessFor(rt: Runtime, s: TenantSession, identity: ResolvedIdentity, ref: ResourceRef, ctx: OntologyContext) {
  if (ref.tenantId !== s.tenantId || ref.workspaceId !== identity.principal.workspaceId) return hidden();
  const version = ref.version === 'current' ? undefined : parseTypeVersion(ref.version);
  if (ref.kind !== 'object-type' || !typeIdPattern.test(ref.id) || version === null) throw invalid('type');
  const access = await typeAccess(rt, s, identity, ref.id, version, 'read', ctx);
  return access instanceof Denied ? hidden() : access;
}
function property(access: TypeAccess, name: string) {
  const p = access.visible.find(p => p.name === name);
  if (!p) throw invalid('property');
  return p;
}

/** The limit counts the authorized set before the filter requested. Even selective filter
 * does not transform an unlimited scan into a supposedly cheap analysis. Materialized
 * CTE fixes the universe and prevents the optimizer from moving filter above the limit.
 */
function universe(s: TenantSession, ws: string, access: TypeAccess, filters: ObjectQuery['filters']) {
  const b = new Binder(s, ws, access.row.type_id);
  const policy = policySql(b, access.rowFilter);
  const request = requestSql(b, predicatesOf(access, filters));
  return { b, prefix: `WITH authorized AS MATERIALIZED (SELECT o.* FROM ontologia.objects o WHERE ${scopeSql()} AND ${policy} LIMIT 10001), selected AS MATERIALIZED (SELECT o.* FROM authorized o WHERE ${request})`, size: '(SELECT count(*)::int FROM authorized)' };
}

export async function aggregateObjects(rt: Runtime, original: TenantSession, identity: ResolvedIdentity, body: unknown, ctx: OntologyContext, started?: number): Promise<ObjectAggregateResult | Denied> {
  if (!isValid('AnalysisAggregateQuery', body)) throw invalid('body');
  const q = body as AnalysisAggregateQuery;
  const budget = analysisBudget(original, started); const s = budget.session;
  const access = await accessFor(rt, s, identity, q.type, ctx);
  if (access instanceof Denied) return access;
  const { b, prefix, size } = universe(s, identity.principal.workspaceId, access, q.filters);
  const value = (name: string) => { const p = property(access, name); if (!isFilterable(p.column.type)) throw invalid('property'); return valueSql(b, name, p.column.type); };
  const groups = q.groupBy ?? [];
  if (new Set(groups).size !== groups.length) throw invalid('groupBy');
  const keys = groups.map(name => value(name));
  let time = 'NULL::text';
  if (q.timeSeries) {
    const p = property(access, q.timeSeries.property);
    if (!['date', 'timestamp'].includes(p.column.type)) throw invalid('timeSeries');
    const utc = p.column.type === 'date' ? `(${value(q.timeSeries.property)})::timestamp` : `(${value(q.timeSeries.property)}) AT TIME ZONE 'UTC'`;
    time = `to_char(date_trunc(${b.bind(q.timeSeries.interval)}::text, ${utc}), 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;
  }
  const measures = q.measures.map(m => {
    if (m.op === 'count' && !m.property) return 'count(*)::text';
    const p = property(access, m.property!);
    if (m.op === 'count') return `count(o.properties -> ${b.bind(p.name)}::text ->> 'value')::text`;
    if (['sum', 'avg'].includes(m.op) && !['integer', 'decimal', 'double'].includes(p.column.type)) throw invalid('measures');
    // Logical double is intentionally cast to numeric: finite input, decimal-string output.
    const expr = p.column.type === 'double' ? `(o.properties -> ${b.bind(p.name)}::text ->> 'value')::numeric` : value(p.name);
    if (['min', 'max'].includes(m.op) && p.column.type === 'boolean') throw invalid('measures');
    return `${m.op}(${expr})::text`;
  });
  const grouped = [...keys, ...(q.timeSeries ? [time] : [])];
  const limit = q.limit ?? 1000;
  const sql = `${prefix}, grouped AS MATERIALIZED (SELECT ARRAY[${keys.map(k => `(${k})::text`).join(',')}]::text[] AS keys, ${time} AS time_bucket, ARRAY[${measures.join(',')}]::text[] AS values FROM selected o ${grouped.length ? `GROUP BY ${grouped.join(',')}` : ''} ORDER BY keys, time_bucket LIMIT ${b.bind(limit + 1)}), cost AS (SELECT coalesce(sum(pg_column_size(g)), 0) AS bytes, count(*)::int AS buckets FROM grouped g) SELECT ${size} AS examined, bytes, buckets, CASE WHEN bytes <= 1048576 AND buckets <= ${b.bind(limit)} AND ${size} <= 10000 THEN coalesce((SELECT jsonb_agg(g) FROM grouped g), '[]'::jsonb) ELSE '[]'::jsonb END AS groups FROM cost`;
  const { rows } = await s.query<{ examined: number; bytes: number; buckets: number; groups: { keys: (string | null)[]; time_bucket: string | null; values: (string | null)[] }[] }>(sql, b.values);
  const result = rows[0]!;
  if (result.examined > 10000 || result.buckets > limit || Number(result.bytes) > 1048576) throw exceeded();
  budget.check();
  return assertValid<ObjectAggregateResult>('ObjectAggregateResult', { groups: result.groups.map(g => ({ keys: g.keys, timeBucket: g.time_bucket, values: g.values })), exact: true, policyVersion: access.decision.policyVersion });
}

export async function geoObjects(rt: Runtime, original: TenantSession, identity: ResolvedIdentity, body: unknown, ctx: OntologyContext, started?: number): Promise<ObjectGeoResult | Denied> {
  if (isValid('GeoQuery', body) || isValid('AnalysisGeoQuery', body) && Object.hasOwn(body as object, 'cursor')) {
    return geoPage(rt, analysisBudget(original, started).session, identity, body as import('@datacube/contracts-ts').GeoQuery | AnalysisGeoQuery, ctx);
  }
  if (!isValid('AnalysisGeoQuery', body)) {
    if (isValid('GeoQuery', body)) throw new Refusal(422, 'capability_unsupported');
    throw invalid('body');
  }
  const q = body as AnalysisGeoQuery;
  const { west, south, east, north } = q.bounds;
  if (west >= east || south >= north) throw invalid('bounds');
  if (q.geometryProperty ? q.latitudeProperty || q.longitudeProperty : !q.latitudeProperty || !q.longitudeProperty) throw invalid('property');
  if (q.grid && q.grid.columns * q.grid.rows > 1000) throw exceeded();
  const budget = analysisBudget(original, started); const s = budget.session;
  const access = await accessFor(rt, s, identity, q.type, ctx);
  if (access instanceof Denied) return access;
  // DAT-248 (ONT-15): Geospatial disconnected in Capabilities tab takes the type from the map (the page page page paged in geo.ts equal refusal).
  if (!geoAllowed(access.row.definition)) throw switchOff(access.row.definition.displayName ?? access.row.type_id, 'geo');
  const names = q.geometryProperty ? [q.geometryProperty] : [q.latitudeProperty!, q.longitudeProperty!];
  for (const name of names) {
    const p = property(access, name);
    if (q.geometryProperty ? p.column.type !== 'geometry' || !['EPSG:4326', 'WGS84'].includes(p.column.crs ?? '') : !['integer', 'decimal', 'double'].includes(p.column.type)) throw invalid('property');
  }
  const { b, prefix, size } = universe(s, identity.principal.workspaceId, access, q.filters);
  const shown = `(SELECT coalesce(jsonb_object_agg(k, o.properties -> k), '{}'::jsonb) FROM unnest(${b.bind(names)}::text[]) k WHERE o.properties ? k)`;
  // 1MiB limit before jsonb_agg/transference. Large geometry does not allocate
  // 10000 * 100KB in API memory, even when none intersects the bbox.
  const { rows } = await s.query<{ examined: number; bytes: number; items: { object_id: string; shown: Record<string, { value: unknown }> }[] }>(`${prefix}, projected AS MATERIALIZED (SELECT o.object_id, ${shown} AS shown FROM selected o), cost AS (SELECT coalesce(sum(pg_column_size(shown) + octet_length(object_id)), 0) AS bytes FROM projected) SELECT ${size} AS examined, bytes, CASE WHEN bytes <= 1048576 AND ${size} <= 10000 THEN coalesce((SELECT jsonb_agg(x) FROM (SELECT * FROM projected ORDER BY object_id) x), '[]'::jsonb) ELSE '[]'::jsonb END AS items FROM cost`, b.values);
  const data = rows[0]!;
  if (data.examined > 10000 || Number(data.bytes) > 1048576) throw exceeded();
  const features: ObjectGeoResult['features'] = []; const cells = new Map<string, { column: number; row: number; count: number }>();
  let matchedCount = 0;
  for (const item of data.items) {
    budget.check();
    let longitude: number, latitude: number;
    if (q.geometryProperty) {
      const raw = item.shown[q.geometryProperty]?.value;
      if (raw == null) continue;
      const bbox = geometryBounds(raw);
      if (bbox.east < west || bbox.west > east || bbox.north < south || bbox.south > north) continue;
      longitude = bbox.west;
      latitude = bbox.south;
    } else {
      const lat = item.shown[q.latitudeProperty!]?.value, lon = item.shown[q.longitudeProperty!]?.value;
      if (lat == null || lon == null) continue;
      latitude = Number(lat); longitude = Number(lon);
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) throw invalid('coordinates');
      if (longitude < west || longitude > east || latitude < south || latitude > north) continue;
    }
    matchedCount++;
    if (q.grid) {
      const column = Math.min(q.grid.columns - 1, Math.floor((longitude - west) / (east - west) * q.grid.columns));
      const row = Math.min(q.grid.rows - 1, Math.floor((latitude - south) / (north - south) * q.grid.rows));
      const key = `${column}/${row}`; const cell = cells.get(key) ?? { column, row, count: 0 }; cell.count++; cells.set(key, cell);
    } else {
      if (features.length >= (q.limit ?? 1000)) throw exceeded();
      features.push({ objectId: item.object_id, longitude, latitude });
    }
  }
  if (cells.size > (q.limit ?? 1000)) throw exceeded();
  return assertValid<ObjectGeoResult>('ObjectGeoResult', { features, cells: [...cells.values()].sort((a, b) => a.row - b.row || a.column - b.column), matchedCount, exact: true, policyVersion: access.decision.policyVersion });
}
