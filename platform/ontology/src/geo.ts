// DAT-129: paged map. Designs only authorized properties in SQL.
import { Denied, hidden } from '@datacube/catalog';
import { assertValid, digest, Refusal } from '@datacube/contracts-ts';
import type { AnalysisGeoQuery, GeoQuery, ObjectGeoResult, TypedValue } from '@datacube/contracts-ts';
import { signCursor, verifyCursor } from '@datacube/search';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import type { OntologyContext, Runtime } from './runtime.ts';
import { Binder, policySql, predicatesOf, requestSql, scopeSql, selectOf, typeAccess } from './query.ts';
import { parseTypeVersion } from './ids.ts';
import { freshnessOf } from './freshness.ts';
import { invalid } from './analysis-budget.ts';
import {visiblePropertyValue} from './property-values.ts';
import { geoAllowed, switchOff } from './type-metadata.ts';

export async function geoPage(rt: Runtime, s: TenantSession, identity: ResolvedIdentity, q: AnalysisGeoQuery | GeoQuery, ctx: OntologyContext): Promise<ObjectGeoResult | Denied> {
  const ws = identity.principal.workspaceId;
  if (q.type.tenantId !== s.tenantId || q.type.workspaceId !== ws) return hidden();
  const version = q.type.version === 'current' ? undefined : parseTypeVersion(q.type.version);
  if (q.type.kind !== 'object-type' || version === null) throw invalid('type');
  const access = await typeAccess(rt, s, identity, q.type.id, version, 'read', ctx);
  if (access instanceof Denied) return access.refusal.status === 403 ? access : hidden();
  // DAT-248 (ONT-15): Geospatial offline in Capabilities tab takes the type from the map.
  if (!geoAllowed(access.row.definition)) throw switchOff(access.row.definition.displayName ?? access.row.type_id, 'geo');
  const legacy = 'crs' in q;
  const chosen = access.row.definition.geoProperties;
  if (legacy && (q.provider !== null || q.egressAllowed)) throw new Refusal(422, 'capability_unsupported');
  if (!legacy && (q.grid || q.geometryProperty)) throw new Refusal(422, 'capability_unsupported');
  // The choice of latitude/longitude from the Capabilities tab commands; without choice, the legacy continues guessing by name.
  const latitude = legacy ? chosen?.latitude ?? access.visible.find(p => /^(lat|latitude|latitude_deg)$/i.test(p.name))?.name : q.latitudeProperty;
  const longitude = legacy ? chosen?.longitude ?? access.visible.find(p => /^(lon|lng|long|longitude|longitude_deg)$/i.test(p.name))?.name : q.longitudeProperty;
  for (const name of [latitude, longitude]) {
    const prop = access.visible.find(p => p.name === name);
    if (!prop || !['integer', 'decimal', 'double'].includes(prop.column.type)) throw invalid('property');
  }
  const bounds = legacy ? { west: q.bbox[0]!, south: q.bbox[1]!, east: q.bbox[2]!, north: q.bbox[3]! } : q.bounds;
  const { west, south, east, north } = bounds;
  if (south >= north || west === east || west > east && (!legacy || !q.crossesAntimeridian)) throw invalid('bounds');
  const names = !legacy && q.select ? selectOf(access, q.select) : access.visible.map(p => p.name);
  const filters = predicatesOf(access, legacy ? [] : q.filters);
  const text = legacy ? '' : q.q ?? '';
  const limit = q.limit ?? 500;
  const now = rt.now();
  const freshness = await freshnessOf(rt.catalog, s, ws, access.head);
  const binding = { u: 'geo-page', t: s.tenantId, w: ws, s: identity.principal.subjectId, d: identity.delegate?.subjectId ?? null,
    p: access.decision.policyVersion, f: digest({ bounds, names, filters, text, latitude, longitude, limit }),
    k: `${access.row.type_id}@v${access.row.version_no}`, m: freshness.projected?.snapshotId ?? '-' };
  const offset = q.cursor ? verifyCursor(rt.cursorKey, 'ontology-cursor', q.cursor, binding, now.getTime(), { staleKeys: ['p', 'm'] }) : 0;
  const b = new Binder(s, ws, access.row.type_id);
  const lat = `(o.properties -> ${b.bind(latitude)}::text ->> 'value')::double precision`, lon = `(o.properties -> ${b.bind(longitude)}::text ->> 'value')::double precision`;
  const spatial = `${lat} BETWEEN ${b.bind(south)} AND ${b.bind(north)} AND (${lon} >= ${b.bind(west)} ${west > east ? 'OR' : 'AND'} ${lon} <= ${b.bind(east)}) AND ${lat} BETWEEN -90 AND 90 AND ${lon} BETWEEN -180 AND 180`;
  const search = text ? `EXISTS (SELECT 1 FROM unnest(${b.bind(names.filter(name=>access.properties.get(name)?.column.type==='string'&&access.row.definition.properties.find(spec=>spec.column.name===name)?.searchable!==false))}::text[]) k WHERE position(lower(${b.bind(text)}::text) in lower(o.properties -> k ->> 'value')) > 0)` : 'TRUE';
  const shown = `(SELECT coalesce(jsonb_object_agg(k, o.properties -> k), '{}'::jsonb) FROM unnest(${b.bind(names)}::text[]) k WHERE o.properties ? k)`;
  // Policy/ledger/filtros/bbox are applied before count, order and LIMIT.
  const where = `${scopeSql()} AND ${policySql(b, access.rowFilter)} AND ${requestSql(b, filters)} AND ${spatial} AND ${search}`;
  const { rows } = await s.query<{ object_id: string; latitude: number; longitude: number; properties: Record<string, TypedValue>; matched: number }>(
    `SELECT o.object_id, ${lat} AS latitude, ${lon} AS longitude, ${shown} AS properties, count(*) OVER()::int AS matched FROM ontologia.objects o WHERE ${where} ORDER BY o.object_id COLLATE "C" LIMIT ${b.bind(limit + 1)} OFFSET ${b.bind(offset)}`, b.values);
  const nextCursor = rows.length > limit ? signCursor(rt.cursorKey, 'ontology-cursor', binding, offset + limit, now.getTime() + rt.cursorTtlSeconds * 1000) : null;
  for(const row of rows.slice(0,limit))for(const [name,value]of Object.entries(row.properties))row.properties[name]=await visiblePropertyValue(rt,s,identity,value,ctx);
  return assertValid<ObjectGeoResult>('ObjectGeoResult', { features: rows.slice(0, limit).map(r => ({ objectId: r.object_id, latitude: r.latitude, longitude: r.longitude, properties: r.properties })), cells: [], matchedCount: rows[0]?.matched ?? 0, exact: true, policyVersion: access.decision.policyVersion, nextCursor });
}
