// User Editions by Action (Palantir Foundry rule, "Apply user edits"): an Action can change operational property and also
// property of ORIGEM (the one that comes from the table). The source edition is stored in the object itself (ontologia.objects:
// effective value in `properties`, name in `edited_properties`) and is above the value of the table, including after a referral.
// The source table is never rewritten. They are left out: the primary key (it is the identity of the object), the foreign link key designed
// (the connection is calculated by projection from it) and property with media/Annex (writeback overlay does not inherit the writing by file).

import { Refusal } from '@datacube/contracts-ts';

interface PropertyShape { column: { name: string }; owner: 'source' | 'operational' | 'derived'; editable?: boolean; required?: boolean; displayName?: string }
interface RelationShape { name: string; sourceProperty?: string; backing?: unknown }
interface TypeShape { identifierProperty: string; properties: readonly PropertyShape[]; relations?: readonly RelationShape[] }

/** The node (column, structure, array, definition) contains media or attachment at any level. */
export function containsMedia(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some(containsMedia);
  const node = value as Record<string, unknown>;
  if (node.type === 'media' || node.type === 'attachment') return true;
  return Object.values(node).some(containsMedia);
}

/** Source properties that an Action can edit in this type. */
export function userEditableSources(type: TypeShape): Set<string> {
  const names = new Set(type.properties.map(p => p.column.name));
  const foreignKeys = new Set((type.relations ?? []).filter(r => !r.backing).map(r => r.sourceProperty ?? (names.has(r.name) ? r.name : '')).filter(Boolean));
  return new Set(type.properties
    .filter(p => p.owner === 'source' && p.column.name !== type.identifierProperty && !foreignKeys.has(p.column.name) && !containsMedia(p.column))
    .map(p => p.column.name));
}

/** An Action can write this property: operating (outside key) or editable source, with "Users can edit through actions" on. Never Derived. */
export function actionWritable(type: TypeShape, name: string): boolean {
  const property = type.properties.find(p => p.column.name === name);
  if (!property || name === type.identifierProperty || property.editable === false) return false;
  if (property.owner === 'operational') return true;
  return property.owner === 'source' && userEditableSources(type).has(name);
}

/**
 * * DAT-248 (ONT-07): The property has "Users can edit through actions" turned off in the Properties tab. Refuses (422) with the type and property name and where to reconnect;
 * callers have already authorized type reading (the message does not reveal type that the person does not read).
 */
export function editOff(type: { identifierProperty?: string; displayName?: string; typeId?: string; ref?: { id: string }; properties: readonly PropertyShape[] }, name: string, field = 'rules'): Refusal | null {
  const property = type.properties.find(p => p.column.name === name);
  // The key may have changed after Action was created (DAT-362): the refusal says which property to take.
  if (field === 'rules' && property && name === type.identifierProperty) return new Refusal(400, 'invalid_schema', [{ field, reason: 'invalid' }], { message: `${property.displayName ?? name} is the primary key of ${type.displayName ?? type.typeId ?? type.ref?.id ?? 'this object type'}, and an Action cannot change it. Remove it from the rules of the Action.` });
  if (property?.editable !== false) return null;
  return new Refusal(422, 'capability_unsupported', [{ field, reason: 'unsupported' }], { message: `Users cannot edit ${property.displayName ?? name} of ${type.displayName ?? type.typeId ?? type.ref?.id ?? 'this object type'} through actions (Ontology Manager, Properties).` });
}

/** DAT-248 (ONT-09): Compulsory property that Action would leave worthless. Refuse (422) with name; null when all have value. */
export function requiredMissing(type: { displayName?: string; typeId?: string; ref?: { id: string }; properties: readonly PropertyShape[] }, values: Readonly<Record<string, { type: string } | undefined>>, names?: readonly string[]): Refusal | null {
  const missing = type.properties.find(p => p.required === true && p.owner !== 'derived' && (names === undefined || names.includes(p.column.name)) && (values[p.column.name]?.type ?? 'null') === 'null');
  if (!missing) return null;
  return new Refusal(422, 'invalid_schema', [{ field: 'rules', reason: 'required' }], { message: `${missing.displayName ?? missing.column.name} of ${type.displayName ?? type.typeId ?? type.ref?.id ?? 'this object type'} is required.` });
}
