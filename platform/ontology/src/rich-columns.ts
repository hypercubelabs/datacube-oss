import {Refusal,digest,isValid} from '@datacube/contracts-ts';
import type {OntologyColumn,OntologyElementType} from '@datacube/contracts-ts';
const invalid=()=>new Refusal(400,'invalid_schema',[{field:'properties',reason:'invalid'}]);
export const richType=(type:string)=>['struct','array','geometry','media','attachment'].includes(type);
export const shapeOf=(column:OntologyColumn)=>{const {name,nullable,...shape}=column;return shape;};
export const sameOntologyShape=(a:OntologyColumn,b:OntologyColumn,nullable=false)=>digest(shapeOf(a))===digest(shapeOf(b))&&(!nullable||a.nullable===b.nullable);
/** Shared by the registry and object-type definitions; no persistence dependencies. */
export function assertOntologyColumn(column:OntologyColumn):void{
  if(!isValid('OntologyColumn',column))throw invalid();
  const element=(type:OntologyElementType,structAllowed:boolean):void=>{
    if(type.type==='struct'){
      if(!structAllowed||!type.fields.length||type.fields.length>100)throw invalid();
      const names=new Set<string>();
      for(const field of type.fields){if(names.has(field.name)||['__proto__','prototype','constructor'].includes(field.name))throw invalid();names.add(field.name);element(field.type,false);}
    }else{
      if(type.type==='binary')throw invalid();
      if(type.type==='decimal'&&(!Number.isInteger(type.precision)||!Number.isInteger(type.scale)||type.precision!<1||type.precision!>38||type.scale!<0||type.scale!>type.precision!))throw invalid();
      if(type.type==='timestamp'&&!type.timezone)throw invalid();
      if(type.type==='geometry'&&!type.crs)throw invalid();
    }
  };
  if(column.type==='struct')element(column,true);
  else if(column.type==='array')element(column.elementType,true);
  else if(column.type!=='media'&&column.type!=='attachment')element(column as OntologyElementType,true);
}
