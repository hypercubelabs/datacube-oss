// Object Explorer search around (DAT-248, EXP-09), as in Palantir Foundry: from a set of objects of one type, objects on the other
// side of each type of link, in both directions. Same authorisation as GET /v1/objects/{id}/relations, applied to the whole set
// in a link instruction: the type of departure and the other legible (with each one's line filter), the key of the visible link when the link
// is born from a property, the readable junction dataset when the link is supported by it. Subject of departure which the person does not read
// contributes; object on the other side that it does not read does not appear. Up to 10000 ids by link (the rest is cut and `truncated` says so).
import { record } from '@datacube/audit';
import { Denied, hidden } from '@datacube/catalog';
import { Refusal, assertValid, isValid } from '@datacube/contracts-ts';
import type { ObjectAroundRequest, ObjectAroundResult } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { joinAccess } from './join-access.ts';
import { typeOfObjectId } from './ids.ts';
import { loadHeads, relationsOf } from './model.ts';
import { Binder, policySql, scopeSql, typeAccess } from './query.ts';
import type { TypeAccess } from './query.ts';
import type { OntologyContext, Runtime } from './runtime.ts';

const invalid = (field: string): Refusal => new Refusal(400, 'invalid_schema', [{ field, reason: 'invalid' }]);
export const maxAroundObjects = 10000;

export async function searchAround(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, body: unknown, context: OntologyContext): Promise<ObjectAroundResult | Denied> {
  if (!isValid('ObjectAroundRequest', body)) throw invalid('body');
  const request = body as ObjectAroundRequest;
  const workspaceId = identity.principal.workspaceId;
  if (request.type.tenantId !== session.tenantId || request.type.workspaceId !== workspaceId) throw new Refusal(403, 'forbidden');
  if (request.type.kind !== 'object-type' || request.type.version !== 'current') throw invalid('type');
  const typeId = request.type.id;
  if (request.objectIds.some(id => typeOfObjectId(id) !== typeId)) throw invalid('objectIds');
  const root = await typeAccess(rt, session, identity, typeId, undefined, 'read', context);
  if (root instanceof Denied) return hidden();

  // Types that a person reads and, from each one, the links that he can follow (visible key and readable junction).
  const accesses = new Map<string, TypeAccess>();
  for (const head of await loadHeads(session, workspaceId)) {
    const access = head.type_id === typeId ? root : await typeAccess(rt, session, identity, head.type_id, undefined, 'read', context);
    if (!(access instanceof Denied)) accesses.set(head.type_id, access);
  }
  const links: { relationType: string; direction: 'outgoing' | 'incoming'; source: TypeAccess; target: TypeAccess }[] = [];
  for (const source of accesses.values()) for (const relation of relationsOf(source.row)) {
    const target = accesses.get(relation.targetType.id);
    if (!target || (source.row.type_id !== typeId && target.row.type_id !== typeId)) continue;
    if (relation.byKey && !source.visible.some(property => property.name === relation.sourceProperty)) continue;
    if (!await joinAccess(rt, session, identity, relation, context)) continue;
    if (source.row.type_id === typeId) links.push({ relationType: relation.name, direction: 'outgoing', source, target });
    if (target.row.type_id === typeId) links.push({ relationType: relation.name, direction: 'incoming', source, target });
  }

  const result: ObjectAroundResult['links'] = [];
  for (const link of links) {
    const binder = new Binder(session, workspaceId, typeId);
    const [from, to] = link.direction === 'outgoing' ? ['source', 'target'] : ['target', 'source'];
    const other = link.direction === 'outgoing' ? link.target : link.source;
    const otherType = other.row.type_id === typeId ? '$3' : binder.bind(other.row.type_id);
    const live = (type: string) => scopeSql().replace('o.type_id = $3', `o.type_id = ${type}`);
    const ids = binder.bind(request.objectIds);
    const rootFilter = policySql(binder, root.rowFilter);
    const otherFilter = policySql(binder, other.rowFilter);
    const { rows } = await session.query<{ id: string }>(
      `SELECT DISTINCT r.${to}_object_id AS id FROM ontologia.relations r
        WHERE r.tenant_id = $1 AND r.workspace_id = $2 AND NOT r.tombstone AND r.relation_type = ${binder.bind(link.relationType)}
          AND r.source_type_id = ${binder.bind(link.source.row.type_id)} AND r.target_type_id = ${binder.bind(link.target.row.type_id)}
          AND r.${from}_object_id = ANY(${ids}::text[])
          AND EXISTS (SELECT 1 FROM ontologia.objects o WHERE ${live('$3')} AND o.object_id = r.${from}_object_id AND ${rootFilter})
          AND EXISTS (SELECT 1 FROM ontologia.objects o WHERE ${live(otherType)} AND o.object_id = r.${to}_object_id AND ${otherFilter})
        ORDER BY 1 LIMIT ${binder.bind(maxAroundObjects + 1)}`,
      binder.values);
    result.push({ relationType: link.relationType, direction: link.direction, typeId: other.row.type_id, objectIds: rows.slice(0, maxAroundObjects).map(row => row.id), truncated: rows.length > maxAroundObjects });
  }
  // Track: the type of departure, how many objects and how many on the other side by link (never ids).
  await record(session, { principal: identity.principal, operation: 'ontology.object.around', resource: { kind: 'object-type', id: typeId, version: `v${root.row.version_no}` }, decision: 'allowed', policyVersion: root.decision.policyVersion,
    requestId: context.requestId, ...(context.traceId ? { traceId: context.traceId } : {}), payload: { objects: request.objectIds.length, links: result.map(link => ({ relationType: link.relationType, direction: link.direction, found: link.objectIds.length })) } });
  return assertValid<ObjectAroundResult>('ObjectAroundResult', { links: result, policyVersion: root.decision.policyVersion });
}
