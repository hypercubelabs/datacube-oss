// Typed values that enter objects and queries. The rule is the same as the paged result of the catalog: value that PostgreSQL would not
// convert would break filter and order of all readers of the type, so it is rejected in the input (projection, writing and query), never in reading.
import { isValid } from '@datacube/contracts-ts';
import type { OntologyColumn, OntologyElementType, TypedValue } from '@datacube/contracts-ts';
import { isCivilDate, isUtcTimestamp } from '@datacube/catalog';
import {validWkt} from './wkt.ts';
import {assertVolumePath} from '@datacube/volumes';

/** Logical types that filter, sort and compare in SQL (binary and geometry stay out). */
export const filterableTypes = ['string', 'integer', 'decimal', 'boolean', 'date', 'timestamp'] as const;
export type FilterableType = (typeof filterableTypes)[number];
export const isFilterable = (type: string): type is FilterableType => (filterableTypes as readonly string[]).includes(type);

export const postgresType: Record<FilterableType, string> = { string: 'text', integer: 'numeric', decimal: 'numeric', boolean: 'boolean', date: 'date', timestamp: 'timestamptz' };

/** TypedValue is column type (or null, if the column accepts) and its content converts into PostgreSQL. */
type ValueColumn = Pick<OntologyColumn, 'type' | 'nullable'>;

function acceptsElement(type: OntologyElementType, nullable: boolean, value: TypedValue): boolean {
  if (value.type === 'null') return nullable;
  if (type.type === 'struct') {
    if (value.type !== 'struct' || Object.keys(value.value).length !== type.fields.length) return false;
    return type.fields.every(field => Object.prototype.hasOwnProperty.call(value.value, field.name) && acceptsElement(field.type, field.nullable, value.value[field.name]!));
  }
  return acceptsValue({ ...type, nullable }, value);
}

/** Validates all ontology values at ingress. Rich types are never SQL-filterable, so callers reject them before casts. */
export function acceptsValue(column: ValueColumn, value: unknown): value is TypedValue {
  // Bound recursion before the recursive JSON-schema validator touches untrusted values.
  const pending:Array<[unknown,number]>=[[value,0]];let count=0;
  while(pending.length){const [node,depth]=pending.pop()!;if(++count>4096||depth>3)return false;if(node&&typeof node==='object'&&'type' in node&&'value' in node){const typed=node as {type:string;value:unknown};if(typed.type==='array'&&Array.isArray(typed.value))for(const child of typed.value)pending.push([child,depth+1]);if(typed.type==='struct'&&typed.value&&typeof typed.value==='object')for(const child of Object.values(typed.value))pending.push([child,depth+1]);}}
  if (!isValid('TypedValue', value)) return false;
  const typed = value as TypedValue;
  if (typed.type === 'null') return column.nullable;
  if (typed.type !== column.type) return false;
  if (column.type === 'struct') {
    const rich = column as Extract<OntologyColumn, { type: 'struct' }>;
    return typed.type === 'struct' && Object.keys(typed.value).length === rich.fields.length && rich.fields.every(field => Object.prototype.hasOwnProperty.call(typed.value, field.name) && acceptsElement(field.type, field.nullable, typed.value[field.name]!));
  }
  if (column.type === 'array') {
    const rich = column as Extract<OntologyColumn, { type: 'array' }>;
    return typed.type === 'array' && typed.value.length <= 1000 && typed.value.every(item => acceptsElement(rich.elementType, false, item));
  }
  if (column.type === 'media' || column.type === 'attachment') {
    const rich = column as Extract<OntologyColumn, { type: 'media' | 'attachment' }>;
    if (typed.type !== column.type || typed.value.volume.kind !== 'volume') return false;
    try{assertVolumePath(typed.value.path);}catch{return false;}
    return rich.allowedVolumeIds.length === 0 || rich.allowedVolumeIds.some(ref => ref.tenantId === typed.value.volume.tenantId && ref.workspaceId === typed.value.volume.workspaceId && ref.id === typed.value.volume.id);
  }
  if (typed.type === 'string') return !typed.value.includes('\u0000');
  if (typed.type === 'integer') return typed.value.length <= 40;
  if(typed.type==='double')return Number.isFinite(Number(typed.value));
  if(typed.type==='decimal'&&'precision' in column&&'scale' in column){
    const [whole,fraction='']=typed.value.replace(/^-/,'').split('.'),integral=whole==='0'?0:whole!.length;
    if(integral>Number(column.precision)-Number(column.scale)||fraction.replace(/0+$/,'').length>Number(column.scale))return false;
  }
  if (typed.type === 'date') return isCivilDate(typed.value);
  if (typed.type === 'timestamp') return isUtcTimestamp(typed.value);
  if (typed.type === 'binary') return false;
  if (typed.type === 'geometry') {const geo=column as Extract<OntologyColumn,{type:'geometry'|string}>;return (!('crs' in geo)||typed.crs===geo.crs)&&validWkt(typed.value,typed.crs);}
  return true;
}

/** The comparison text of a filterable typed value (`value` of TypedValue in text). */
export function comparable(value: TypedValue): string {
  if (value.type === 'boolean') return value.value ? 'true' : 'false';
  if (value.type === 'null' || value.type === 'binary' || value.type === 'geometry' || value.type === 'struct' || value.type === 'array' || value.type === 'media' || value.type === 'attachment') throw new RangeError('non-comparable value');
  return String(value.value);
}

/** Text of an object key from the value of the identifier property (non-zero string or integer, without NUL and up to 512 characters). */
export function keyOf(value: TypedValue | undefined): string | null {
  if (!value || (value.type !== 'string' && value.type !== 'integer')) return null;
  const text = value.value;
  return text.length >= 1 && text.length <= 512 && !text.includes('\u0000') ? text : null;
}
