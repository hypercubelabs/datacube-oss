// Validation of the definition of an object type (ObjectTypeRequest) against the contract, source dataset and other types.
// Every refusal is 400 `invalid_schema` pointing only the field (never the value), 403 for reference of another scope, 404 for nonexistent
// tipo-alvo and 422 `capability_unsupported` for what the contract accepts and this version does not yet do (strategy `virtual`).
import { Denied } from '@datacube/catalog';
import type { DatasetAccess } from '@datacube/catalog';
import { Refusal, digest, isValid } from '@datacube/contracts-ts';
import type { OntologyColumn, ObjectTypeRequest, ResourceRef } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import { derivationOperands, derivationResult, expressionDigestOf } from './derive.ts';
import { propertyPattern, typeIdPattern } from './ids.ts';
import { loadType, propertiesOf, relationsOf } from './model.ts';
import type { PropertyInfo, TypeRow, RelationBacking, TypeDefinition } from './model.ts';
import { isFilterable } from './typed.ts';
import {assertOntologyColumn,sameOntologyShape,richType} from './rich-columns.ts';
import {propertyConstraints,assertRules} from './rich-schema.ts';
import {convertibleSource,needsConversion} from './source-conversion.ts';

const invalid = (field: string): Refusal => new Refusal(400, 'invalid_schema', [{ field, reason: 'invalid' }]);

/**
 * * Same logical form: type and parameters that the type requires (precision, scale, spindle, CRS). With `nullability`, nullity also has to be equal (property of origin
 * between versions: loosen or tighten changes which lines of snapshot the projection accepts). Without it, nullibility follows the proper rule of definition against dataset.
 */
const sameShape=sameOntologyShape;

export function validatedTypeInput(request: unknown): {definition: TypeDefinition; clearTitle: boolean} {
  if (!isValid('ObjectTypeRequest', request)) throw invalid('body');
  const {titleProperty, ...definition} = request as ObjectTypeRequest;
  return {definition: typeof titleProperty === 'string' ? {...definition, titleProperty} : definition, clearTitle: titleProperty === null};
}
export const validRequest = (request: unknown): TypeDefinition => validatedTypeInput(request).definition;

export interface DefinitionInput {
  session: TenantSession;
  workspaceId: string;
  request: TypeDefinition;
  /** Creator access to source dataset (reading, allowed columns and line filter). */
  access: DatasetAccess;
  /** Columns that politics lets the creator read from dataset. */
  readableColumns: ReadonlySet<string>;
  /** Can the creator read the tipo-alvo of a relationship? Nonexistent type and forbidden type respond equal (404): declaring relationship for a type requires being able to read it. */
  canReadTarget: (typeId: string) => Promise<boolean>;
  joinAccess: (datasetId: string) => Promise<DatasetAccess | Denied>;
  canReadDefinition?: (ref:ResourceRef) => Promise<boolean>;
  canReadVolume?: (ref:ResourceRef) => Promise<boolean>;
}

/**
 * * Checks the entire definition. Returns the standard properties. Do not touch the database beyond reading the tipos-alvo of the relationships.
 * Rules: identifier is property of origin, string or integer (the column can be unspeakable, such as that of a sent CSV: keyless line makes the projection fail whole
 * with `invalid_row`, never creates object without id; DAT-111, decision of the project in 29/10/2026); source matches the dataset column (name, type, nullibility)
 * and the creator needs to be able to read the column; operational and derivative start null (unable columns); derivative uses only function and
 * known operands; projected ratio (property of the same name) is of cardinality `one` and of the same type as the target key.
 */
export async function checkDefinition(input: DefinitionInput): Promise<PropertyInfo[]> {
  const { session, workspaceId, request, access } = input;
  if (!typeIdPattern.test(request.typeId)) throw invalid('typeId');
  if (request.projection.strategy !== 'materialized') throw new Refusal(422, 'capability_unsupported', [{ field: 'projection', reason: 'unsupported' }]);
  const dataset = request.projection.dataset;
  if (dataset.tenantId !== session.tenantId || dataset.workspaceId !== workspaceId) throw new Refusal(403, 'forbidden');
  if (dataset.kind !== 'dataset') throw invalid('projection');
  // Set type over PUBLICA dataset its lines (the projection reads everything): whoever defines cannot have line filter-restricted reading.
  if (access.rowFilter !== null || access.decision.rowFilterDigest !== null) throw new Refusal(403, 'forbidden');

  const properties = propertiesOf({ definition: request });
  const names = new Set<string>();
  const byName = new Map<string, PropertyInfo>();
  for (const property of properties) {
    if (!propertyPattern.test(property.name) || names.has(property.name)) throw invalid('properties');
    names.add(property.name);
    byName.set(property.name, property);
  }
  const identifier = byName.get(request.identifierProperty);
  if (!identifier || identifier.owner !== 'source' || (identifier.column.type !== 'string' && identifier.column.type !== 'integer')) throw invalid('identifierProperty');
  // DAT-111: The title (the property that names the object on the screens) is one of the properties of the type.
  if (request.titleProperty !== undefined && (!byName.has(request.titleProperty)||richType(byName.get(request.titleProperty)!.column.type))) throw invalid('titleProperty');
  // DAT-248 (ONT-15): Map latitude and longitude are distinct numerical properties of the type.
  if (request.geoProperties) {
    const { latitude, longitude } = request.geoProperties;
    if (latitude === longitude || [latitude, longitude].some(name => !['integer', 'decimal', 'double'].includes(byName.get(name)?.column.type ?? ''))) throw invalid('geoProperties');
  }

  const datasetColumns = new Map(access.schema.columns.map(column => [column.name, column]));
  for (const property of properties) {
    const { column } = property;
    assertOntologyColumn(column);
    const spec=request.properties.find(entry=>entry.column.name===column.name)!;
    // Currency formatting and percentage only applies to number and link only to text (Foundry: Value formatting); the saved value does not change.
    if(spec.valueFormatting&&!(spec.valueFormatting.kind==='link'?column.type==='string':['integer','decimal','double'].includes(column.type)))throw invalid('properties');
    // DAT-248: only text enters the search; derivative is calculated (never mandatory); key is the public id of the object (never sensitive).
    if(spec.searchable===true&&column.type!=='string')throw invalid('properties');
    if(spec.required===true&&property.owner==='derived')throw invalid('properties');
    if(spec.sensitive===true&&column.name===request.identifierProperty)throw invalid('properties');
    for(const reference of [spec.valueType,spec.sharedProperty])if(reference&&(!input.canReadDefinition||!await input.canReadDefinition(reference)))throw new Refusal(404,'not_found');
    if(column.type==='media'||column.type==='attachment')for(const reference of column.allowedVolumeIds)if(!input.canReadVolume||!await input.canReadVolume(reference))throw new Refusal(404,'not_found');
    await propertyConstraints(session,workspaceId,spec);
    if(spec.sourceEncoding&&(property.owner!=='source'||!richType(column.type)))throw invalid('properties');
    if (property.owner === 'source') {
      const source = datasetColumns.get(column.name);
      // Nonexistent column and column that the creator does not read respond equal (400): no oracle on schema.
      // DAT-248 (ONT-04): the base type may differ from the column when the conversion is secure (source-conversion.ts); the key and the link key follow the column.
      const matching=spec.sourceEncoding==='json'?richType(column.type)&&source?.type==='string':source&&convertibleSource(source,column);
      if (!source || !input.readableColumns.has(column.name) || !matching || (column.nullable === false && source.nullable)) throw invalid('properties');
      if (spec.sourceEncoding!=='json' && needsConversion(source,column) && (column.name===request.identifierProperty || request.relations.some(r=>!(r as {backing?:unknown}).backing&&(r.sourceProperty??r.name)===column.name))) throw invalid('properties');
      if (request.properties.find(entry => entry.column.name === column.name)!.derivation !== null) throw invalid('properties');
    } else if (!column.nullable) {
      // Operational and derivative are born worthless.
      throw invalid('properties');
    } else if (property.owner === 'operational') {
      if (request.properties.find(entry => entry.column.name === column.name)!.derivation !== null) throw invalid('properties');
    } else {
      const derivation = property.derivation;
      if (!derivation || column.type !== derivationResult[derivation.function]) throw invalid('properties');
      for (const argument of derivation.arguments) {
        const operand = byName.get(argument);
        // Operating: properties of the type that are not derived (no chain) and of the type date or instant.
        if (!operand || operand.owner === 'derived' || !derivationOperands.has(operand.column.type)) throw invalid('properties');
      }
    }
    if (property.owner === 'derived' && !isFilterable(column.type)) throw invalid('properties');
  }

  const interfaces = new Set(request.interfaces);
  if (interfaces.size !== request.interfaces.length) throw invalid('interfaces');

  const relationNames = new Set<string>();
  for (const relation of request.relations) {
    if (!propertyPattern.test(relation.name) || relationNames.has(relation.name)) throw invalid('relations');
    relationNames.add(relation.name);
    const target = relation.targetType;
    if (target.tenantId !== session.tenantId || target.workspaceId !== workspaceId) throw new Refusal(403, 'forbidden');
    if (target.kind !== 'object-type' || !typeIdPattern.test(target.id)) throw invalid('relations');
    const targetRow = target.id === request.typeId ? null : await loadType(session, workspaceId, target.id);
    // The relationship points to tipo-alvo and, with `restrict`, it bar the removal of its objects: only those who read the target can declare it.
    if (target.id !== request.typeId && (!targetRow || !(await input.canReadTarget(target.id)))) throw new Refusal(404, 'not_found', [{ field: 'relations', reason: 'invalid' }]);
    const backing = (relation as typeof relation & {backing?: RelationBacking}).backing;
    if (backing) {
      if (relation.sourceProperty !== undefined || relation.cardinality !== 'many' || byName.has(relation.name) || backing.sourceColumn === backing.targetColumn || backing.dataset.kind !== 'dataset' || backing.dataset.tenantId !== session.tenantId || backing.dataset.workspaceId !== workspaceId) throw invalid('relations');
      const join = await input.joinAccess(backing.dataset.id);
      if (join instanceof Denied) throw new Refusal(404, 'not_found');
      const cols = new Map(join.schema.columns.map(c => [c.name,c]));
      const targetIdentifier = targetRow ? propertiesOf(targetRow).find(entry => entry.name === targetRow.definition.identifierProperty) : identifier;
      const left = cols.get(backing.sourceColumn), right = cols.get(backing.targetColumn);
      const names = [backing.sourceColumn, backing.targetColumn, ...backing.properties.map(c=>c.name)];
      if (new Set(names).size !== names.length || !left || !right || left.type !== identifier.column.type || right.type !== targetIdentifier?.column.type) throw invalid('relations');
      if (join.rowFilter !== null || join.decision.rowFilterDigest !== null || (join.governance && join.governance.sql(()=>'$1').predicate !== 'TRUE') || names.some(name => !join.decision.allowedColumns.includes(name) || join.governance?.maskedColumns.has(name))) throw new Refusal(404,'not_found');
      for (const column of backing.properties) if (!cols.has(column.name) || !sameShape(cols.get(column.name)!, column, true)) throw invalid('relations');
      continue;
    }
    const foreignKey = byName.get(relation.sourceProperty ?? relation.name);
    if (relation.sourceProperty !== undefined && !foreignKey) throw invalid('relations');
    if (foreignKey) {
      // Designed interface: the property guards the target key. A scalar key only points to an object.
      if (relation.cardinality !== 'one' || foreignKey.owner !== 'source' || foreignKey.name === request.identifierProperty) throw invalid('relations');
      const targetIdentifier = targetRow ? propertiesOf(targetRow).find(entry => entry.name === targetRow.definition.identifierProperty) : identifier;
      if (!targetIdentifier || foreignKey.column.type !== targetIdentifier.column.type) throw invalid('relations');
    }
  }
  return properties;
}

/** Canon Digest of the definition: which makes the version comparable and repeated creation recognisable. */
export const definitionDigest = (request: TypeDefinition): string => digest(request);

/** The `expressionDigest` of each property for the contract (nil when it is not derived). */
export const expressionDigestFor = (property: PropertyInfo): string | null => (property.derivation ? expressionDigestOf(property.derivation) : null);

/**
 * Validate the next version against the current type and its full history. Allow adding or removing properties
 * and relationships. Changing the source dataset requires a new type.
 * Existing properties retain their types and owners to preserve projections, filters and sorting.
 * Source properties retain nullability. Keep identifiers stable because changing them affects every object ID.
 * DAT-248 permits safe source column conversions (ONT-04) and new identifiers when nothing depends
 * on the old IDs (ONT-05). See key-change.ts. Rewrite projected objects in the same transaction.
 * Check every prior definition of a property. Otherwise removing a string property and reintroducing it
 * as an integer could expose a stored operational value with the wrong type.
 */
/** `retypable`: Empty operating properties that can change the base type in this version (DAT-248, ONT-04; caller already checked that there is no value). */
/** `keyChange`: The Primary key exchange was checked by caller (DAT-248, ONT-05: nothing depends on the current ids and the new key is unique in the source). */
export function assertEvolution(current: TypeRow, history: readonly Pick<TypeRow, 'definition'>[], next: TypeDefinition, retypable: ReadonlySet<string> = new Set(), keyChange = false): void {
  if (!keyChange && next.identifierProperty !== current.definition.identifierProperty) throw invalid('identifierProperty');
  if (!next.projection.sources && next.projection.dataset.id !== current.source_dataset_id) throw invalid('projection');
  for (const version of history) for (const relation of version.definition.relations) {
    const nextRelation = next.relations.find(r => r.name === relation.name);
    if (!nextRelation) continue;
    const previous = relation as typeof relation & {backing?: RelationBacking};
    const future = nextRelation as typeof nextRelation & {backing?: RelationBacking};
    if ((previous.backing || future.backing) && (digest(previous.backing ?? null) !== digest(future.backing ?? null) || previous.targetType.id !== future.targetType.id || previous.cardinality !== future.cardinality)) throw invalid('relations');
    const before=relationsOf(version).find(r=>r.name===relation.name)!;
    const after=relationsOf({definition:next}).find(r=>r.name===nextRelation.name)!;
    if(before.sourceProperty!==after.sourceProperty || ((before.byKey||after.byKey) && (before.targetType.id!==after.targetType.id || before.cardinality!==after.cardinality)))throw invalid('relations');
  }
  const earlier = new Map<string, PropertyInfo[]>();
  const present = new Map(propertiesOf(current).map(property => [property.name, property]));
  for (const version of history) {
    for (const property of propertiesOf(version)) earlier.set(property.name, [...(earlier.get(property.name) ?? []), property]);
  }
  for (const property of propertiesOf({ definition: next })) {
    // An already published operational conversion is the current format of values. Maintaining it is no other conversion;
    // removed properties remain subject to history, and any new change requires the examination of caller values.
    const active = present.get(property.name);
    const retainedOperational = property.owner === 'operational' && active?.owner === 'operational' && sameShape(active.column, property.column);
    for (const old of earlier.get(property.name) ?? []) {
      // DAT-248 (ONT-04): in the property of the source the value always comes from the column, converted to the base type of the version (checkDefinition confers the conversion);
      // between versions only the nullibility stays (she decides which lines the projection accepts).
      const fromColumn = property.owner === 'source' && old.owner === 'source' && property.sourceEncoding !== 'json' && old.sourceEncoding !== 'json';
      if (old.owner !== property.owner || (fromColumn ? old.column.nullable !== property.column.nullable : !retypable.has(property.name) && !retainedOperational && !sameShape(old.column, property.column, property.owner === 'source'))) throw invalid('properties');
    }
  }
}
