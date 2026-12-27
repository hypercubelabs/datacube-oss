import { Refusal } from '@datacube/contracts-ts';
import type { OntologyColumn, OntologyElementType, ObjectTypeRequest, TypedValue, ValueTypeConstraint } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import { resolvePropertyDefinition, assertPropertyConstraints } from './property-definitions.ts';
import {sameOntologyShape} from './rich-columns.ts';
export {assertOntologyColumn,richType,sameOntologyShape,shapeOf} from './rich-columns.ts';

const invalid = () => new Refusal(400,'invalid_schema',[{field:'properties',reason:'invalid'}]);
export type PropertySpec=ObjectTypeRequest['properties'][number];
export async function propertyConstraints(session:TenantSession,ws:string,property:PropertySpec):Promise<ValueTypeConstraint[]> {
  if(property.valueType&&property.sharedProperty)throw invalid();
  const rules:ValueTypeConstraint[]=[];
  const visit=async(ref:NonNullable<PropertySpec['valueType']>,nested=false):Promise<void>=>{
    const item=await resolvePropertyDefinition(session,ws,ref);
    if(!item||!item.definition.column||!sameOntologyShape(property.column,item.definition.column as OntologyColumn))throw invalid();
    rules.push((item.definition.constraints||{}) as ValueTypeConstraint);
    const valueType=item.definition.valueType as PropertySpec['valueType'];
    if(valueType){if(nested||valueType.kind!=='value-type')throw invalid();await visit(valueType,true);}
  };
  if(property.valueType){if(property.valueType.kind!=='value-type')throw invalid();await visit(property.valueType);}
  if(property.sharedProperty){if(property.sharedProperty.kind!=='shared-property')throw invalid();await visit(property.sharedProperty);}
  return rules;
}

export function assertRules(value:TypedValue,column:OntologyColumn,rules:readonly ValueTypeConstraint[]):void {
  for(const rule of rules)assertPropertyConstraints(value,column,rule);
}
export function mediaScopeMatches(value:TypedValue,tenant:string,workspace:string):boolean{
  if(value.type==='struct')return Object.values(value.value).every(item=>mediaScopeMatches(item,tenant,workspace));
  if(value.type==='array')return value.value.every(item=>mediaScopeMatches(item,tenant,workspace));
  if(value.type==='media'||value.type==='attachment')return value.value.volume.tenantId===tenant&&value.value.volume.workspaceId===workspace;
  return true;
}

/** Native JSON backing data is converted through the declared schema, never inferred. */
export function decodeSource(column:OntologyColumn,cell:TypedValue):TypedValue {
  if(cell.type==='null')return cell;
  if(cell.type!=='string'||cell.value.length>100_000)throw invalid();
  let raw:unknown;try{raw=JSON.parse(cell.value);}catch{throw invalid();}
  const convert=(shape:OntologyElementType|OntologyColumn,value:unknown,nullable:boolean):TypedValue=>{
    if(value===null){if(!nullable)throw invalid();return {type:'null',value:null};}
    if(shape.type==='struct'){
      if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==shape.fields.length)throw invalid();
      const fields=value as Record<string,unknown>;
      return {type:'struct',value:Object.fromEntries(shape.fields.map(field=>{if(!Object.hasOwn(fields,field.name))throw invalid();return [field.name,convert(field.type,fields[field.name],field.nullable)];}))};
    }
    if(shape.type==='array'){
      if(!Array.isArray(value)||value.length>1000)throw invalid();
      return {type:'array',value:value.map(item=>convert(shape.elementType,item,false))};
    }
    if(shape.type==='media'||shape.type==='attachment')return {type:shape.type,value:value as Extract<TypedValue,{type:'media'}>['value']};
    if(shape.type==='boolean'){if(typeof value!=='boolean')throw invalid();return {type:'boolean',value};}
    if(shape.type==='geometry'){if(typeof value!=='string')throw invalid();return {type:'geometry',encoding:'wkt',crs:shape.crs!,value};}
    if(shape.type==='timestamp'){if(typeof value!=='string')throw invalid();return {type:'timestamp',timezone:shape.timezone!,value};}
    if(shape.type==='decimal'&&typeof value!=='string')throw invalid();
    if(shape.type==='integer'&&typeof value==='number'&&!Number.isSafeInteger(value))throw invalid();
    if(typeof value!=='string'&&typeof value!=='number')throw invalid();
    if(shape.type==='string'&&typeof value!=='string')throw invalid();
    return {type:shape.type,value:String(value)} as TypedValue;
  };
  return convert(column,raw,column.nullable);
}
