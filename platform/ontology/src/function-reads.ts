// ontology Reading Port for Functions (DAT-120): objects and links as the Main that CHAMA to Function (with Tess, the intersection), always by
// authorized service readings (getObject, listRelations), never by own SQL. Property without permission does not exist in the object delivered, object outside
// line filter does not exist, and the decision is valid at the time of call (repeal is valid next). The function never writes: this port only reads.
import { Denied } from '@datacube/catalog';
import type { TenantSession } from '@datacube/db';
import type { ObjectRecord, TypedValue } from '@datacube/contracts-ts';
import type { ResolvedIdentity } from '@datacube/identity';
import { typeOfObjectId } from './ids.ts';
import type { OntologyContext } from './runtime.ts';
import type { OntologyService } from './index.ts';

/** JSON value of a property: whole secure turns number, the rest of what is not native JSON (decimal, dates, binary, geometry) stays text. */
export type PlainValue = string | number | boolean | null | PlainValue[] | {[key:string]:PlainValue};
export interface FunctionObject {
  typeId: string;
  objectId: string;
  /** Only the properties that callers can read. */
  properties: Record<string, PlainValue>;
  /** Objects connected, by relation name: only the relations requested, only the tips that callers can read. */
  links: Record<string, Array<Omit<FunctionObject, 'links'>>>;
}
export interface ObjectReadRequest { objectId: string; objectType: string; links: readonly string[] }
/** Linked object limit read by relation (the relation reading page). */
export const maxLinkedObjects = 100;

export function plainValue(value: TypedValue): PlainValue {
  switch (value.type) {
    case 'struct':return Object.fromEntries(Object.entries(value.value).map(([name,item])=>[name,plainValue(item)]));
    case 'array':return value.value.map(plainValue);
    case 'media':case 'attachment':return {volume:{...value.value.volume},path:value.value.path,revision:value.value.revision,digest:value.value.digest};
    case 'null': return null;
    case 'boolean': return value.value;
    case 'integer': { const n = Number(value.value); return Number.isSafeInteger(n) ? n : value.value; }
    case 'double': return Number(value.value);
    default: return value.value;
  }
}
const plain = (record: ObjectRecord): Omit<FunctionObject, 'links'> => ({
  typeId: record.object.typeId, objectId: record.object.objectId,
  properties: Object.fromEntries(Object.entries(record.properties).map(([name, value]) => [name, plainValue(value)])),
});

/** Reads the object (of the declared type) and links requested as `identity`. Nonexistent object, of another type or invisible to those calling: null. */
export async function readObjectForFunction(service: OntologyService, session: TenantSession, identity: ResolvedIdentity, request: ObjectReadRequest, context: OntologyContext): Promise<FunctionObject | null> {
  if (typeOfObjectId(request.objectId) !== request.objectType) return null;
  const record = await service.getObject(session, identity, request.objectId, context);
  if (record instanceof Denied) return null;
  const links: FunctionObject['links'] = Object.fromEntries(request.links.map(name => [name, []]));
  if (request.links.length) {
    const relations = await service.listRelations(session, identity, request.objectId, { limit: maxLinkedObjects }, context);
    if (!(relations instanceof Denied)) {
      for (const relation of relations.items) {
        if (!request.links.includes(relation.relationType) || relation.tombstone) continue;
        const other = relation.source.objectId === request.objectId ? relation.target.objectId : relation.source.objectId;
        const linked = await service.getObject(session, identity, other, context);
        if (!(linked instanceof Denied)) links[relation.relationType]!.push(plain(linked));
      }
    }
  }
  return { ...plain(record), links };
}
