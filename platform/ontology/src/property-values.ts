import {Refusal} from '@datacube/contracts-ts';
import type {TypedValue} from '@datacube/contracts-ts';
import type {TenantSession} from '@datacube/db';
import type {ResolvedIdentity} from '@datacube/identity';
import {propertyMediaReadable} from '@datacube/volumes';
import {assertRules,propertyConstraints} from './rich-schema.ts';
import type {PropertySpec} from './rich-schema.ts';
import type {Runtime,OntologyContext} from './runtime.ts';

export async function validatePropertyValue(rt:Runtime,session:TenantSession,identity:ResolvedIdentity,spec:PropertySpec,value:TypedValue,ctx:OntologyContext):Promise<void>{
  assertRules(value,spec.column,await propertyConstraints(session,identity.principal.workspaceId,spec));
  if(!await propertyMediaReadable(session,identity,value,ctx,{...rt.policy,now:rt.now}))throw new Refusal(403,'forbidden');
}

/** Only file references are redacted, preserving other permitted property values. */
export async function visiblePropertyValue(rt:Runtime,session:TenantSession,identity:ResolvedIdentity,value:TypedValue,ctx:OntologyContext):Promise<TypedValue>{
  if(value.type==='struct')return {type:'struct',value:Object.fromEntries(await Promise.all(Object.entries(value.value).map(async([key,item])=>[key,await visiblePropertyValue(rt,session,identity,item,ctx)])))};
  if(value.type==='array'){const items:TypedValue[]=[];for(const item of value.value)items.push(await visiblePropertyValue(rt,session,identity,item,ctx));return {type:'array',value:items};}
  if(!await propertyMediaReadable(session,identity,value,ctx,{...rt.policy,now:rt.now}))return {type:'null',value:null};
  return value;
}
