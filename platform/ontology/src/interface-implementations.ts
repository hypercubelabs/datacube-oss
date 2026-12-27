import { Denied,hidden } from '@datacube/catalog';
import { Refusal } from '@datacube/contracts-ts';
import type { ObjectTypeRequest,ResourceRef } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { getInterface,loadInterface } from './interfaces-registry.ts';
import type { InterfaceSpec } from './interfaces-registry.ts';
import { loadHeads,loadType,relationsOf } from './model.ts';
import type { TypeDefinition } from './model.ts';
import { canReadType } from './query.ts';
import { joinAccess } from './join-access.ts';
import { sameOntologyShape } from './rich-columns.ts';
import type { Runtime,OntologyContext } from './runtime.ts';
export type Implementation=NonNullable<ObjectTypeRequest['interfaceImplementations']>[number];
export type ActionContract=InterfaceSpec['actions'][number];
export type ActionBinding=Implementation['actions'][string];
export interface InterfaceActionPort {
  admit?(s:TenantSession,workspaceId:string,ids:readonly string[]):Promise<void>;
  validate(s:TenantSession,i:ResolvedIdentity,typeId:string,contract:ActionContract,binding:ActionBinding,ctx:OntologyContext):Promise<void|Denied>;
  readable(s:TenantSession,i:ResolvedIdentity,binding:ActionBinding,ctx:OntologyContext):Promise<boolean>;
}
const invalid=()=>new Refusal(400,'invalid_schema',[{field:'interfaceImplementations',reason:'invalid'}]);
const unique=(map:Record<string,string>)=>new Set(Object.values(map)).size===Object.values(map).length;
function checkMap<T extends {name:string;required:boolean}>(members:T[],map:Record<string,unknown>):void{
 const declared=new Set(members.map(m=>m.name));if(Object.keys(map).some(k=>!declared.has(k))||members.some(m=>m.required&&!(m.name in map)))throw invalid();
}
export async function admitImplementationActions(rt:Runtime,s:TenantSession,workspaceId:string,request:ObjectTypeRequest):Promise<void>{
 const actionIds=(request.interfaceImplementations??[]).flatMap(v=>Object.values(v.actions).map(b=>b.definition.id));
 if(actionIds.length){if(!rt.interfaceActions?.admit)throw new Refusal(503,'dependency_unavailable');await rt.interfaceActions.admit(s,workspaceId,actionIds);}
}
export async function validateImplementations(rt:Runtime,s:TenantSession,i:ResolvedIdentity,request:ObjectTypeRequest,ctx:OntologyContext):Promise<void|Denied>{
 const implementations=request.interfaceImplementations??[];
 await admitImplementationActions(rt,s,i.principal.workspaceId,request);
 if(new Set(implementations.map(v=>v.interface.id)).size!==implementations.length)throw invalid();
 for(const imp of implementations){
  const ref=imp.interface;if(ref.kind!=='object-interface'||ref.tenantId!==s.tenantId||ref.workspaceId!==i.principal.workspaceId||!/^v[1-9][0-9]*$/.test(ref.version))throw invalid();
  const contract=await getInterface(rt,s,i,ref.id,ctx,ref.version);if(contract instanceof Denied)return hidden();
  const properties=contract.properties.map(p=>({name:p.column.name,required:p.required}));
  checkMap(properties,imp.properties);checkMap(contract.links,imp.links);checkMap(contract.actions,imp.actions);
  if(!unique(imp.properties)||!unique(imp.links))throw invalid();
  for(const [alias,local] of Object.entries(imp.properties)){
   const common=contract.properties.find(p=>p.column.name===alias)!,property=request.properties.find(p=>p.column.name===local);
   if(!property||!sameOntologyShape(common.column,property.column)||(!common.column.nullable&&property.column.nullable))throw invalid();
  }
  for(const [alias,local] of Object.entries(imp.links)){
   const common=contract.links.find(l=>l.name===alias)!,relation=request.relations.find(l=>l.name===local);
   if(!relation||relation.cardinality!==common.cardinality)throw invalid();
   if(common.target.kind==='object-type'){if(relation.targetType.id!==common.target.id)throw invalid();}
   else {
    const target=relation.targetType.id===request.typeId?{definition:request}:await loadType(s,i.principal.workspaceId,relation.targetType.id);
    if(!target || !(target.definition.interfaceImplementations??[]).some(other=>other.interface.id===common.target.id&&other.interface.version===common.target.version))throw invalid();
   }
  }
  if(Object.keys(imp.actions).length&&!rt.interfaceActions)throw new Refusal(503,'dependency_unavailable');
  for(const [alias,binding] of Object.entries(imp.actions)){
   const result=await rt.interfaceActions!.validate(s,i,request.typeId,contract.actions.find(a=>a.name===alias)!,binding,ctx);
   if(result instanceof Denied)return result;
  }
 }
}
export async function visibleImplementations(rt:Runtime,s:TenantSession,i:ResolvedIdentity,request:TypeDefinition,visible:ReadonlySet<string>|null,ctx:OntologyContext):Promise<Implementation[]>{
 const result:Implementation[]=[];
 for(const imp of request.interfaceImplementations??[]){
  if(await getInterface(rt,s,i,imp.interface.id,ctx,imp.interface.version) instanceof Denied)continue;
  const props=Object.fromEntries(Object.entries(imp.properties).filter(([,name])=>visible===null||visible.has(name)));
  const links:Implementation['links']={};
  for(const [alias,name] of Object.entries(imp.links)){
   const relation=relationsOf({definition:request}).find(r=>r.name===name);
   if(relation && (!relation.byKey||visible===null||visible.has(relation.sourceProperty!)) && await canReadType(rt,s,i,relation.targetType.id,ctx) && await joinAccess(rt,s,i,relation,ctx))links[alias]=name;
  }
  const actions:Implementation['actions']={};
  if(rt.interfaceActions)for(const [key,binding] of Object.entries(imp.actions))if(await rt.interfaceActions.readable(s,i,binding,ctx))actions[key]=binding;
  result.push({...imp,properties:props,links,actions});
 }
 return result;
}

/** Target updates cannot break contracts used by types that already reference it. */
export async function assertIncomingImplementations(s:TenantSession,ws:string,request:ObjectTypeRequest):Promise<void>{
 for(const source of await loadHeads(s,ws)){
  const definition=source.type_id===request.typeId?request:source.definition;
  for(const imp of definition.interfaceImplementations??[]){
   const contract=await loadInterface(s,ws,imp.interface.id,imp.interface.version);if(!contract)throw new Refusal(409,'revision_conflict');
   for(const [alias,name] of Object.entries(imp.links)){
    const common=contract.definition.links.find(link=>link.name===alias),relation=definition.relations.find(link=>link.name===name);
    if(common?.target.kind!=='object-interface'||relation?.targetType.id!==request.typeId)continue;
    if(!(request.interfaceImplementations??[]).some(target=>target.interface.id===common.target.id&&target.interface.version===common.target.version))throw new Refusal(409,'revision_conflict');
   }
  }
 }
}

export async function beforeArchiveActionDefinition(s:TenantSession,ws:string,id:string){
 const heads=await loadHeads(s,ws);if(heads.some(t=>(t.definition.interfaceImplementations??[]).some(v=>Object.values(v.actions).some(b=>b.definition.id===id))))throw new Refusal(409,'invalid_transition',[{field:'dependents',reason:'conflict'}]);
}
