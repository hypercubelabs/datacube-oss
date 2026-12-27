import { Denied,hidden } from '@datacube/catalog';
import { Refusal,assertValid,digest,isValid } from '@datacube/contracts-ts';
import type { InterfaceQueryRequest,InterfaceObjectPage,ObjectRelationList,ObjectTypeRequest,ObjectTypeVersion,ResourceRef } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { getInterface } from './interfaces-registry.ts';
import { loadHeads,loadType } from './model.ts';
import { Binder,policySql,scopeSql,predicatesOf,requestSql,typeAccess } from './query.ts';
import type { TypeAccess } from './query.ts';
import { isFilterable,postgresType } from './typed.ts';
import { freshnessOf } from './freshness.ts';
import { getObject } from './objects.ts';
import { listRelations } from './relations.ts';
import { typeOfObjectId } from './ids.ts';
import { getTypeVersion } from './types.ts';
import { listPage } from './pagination.ts';
import type {ListOptions} from './pagination.ts';
import type { Runtime,OntologyContext } from './runtime.ts';
import type {Implementation} from './interface-implementations.ts';
const invalid=(field:string)=>new Refusal(400,'invalid_schema',[{field,reason:'invalid'}]);
function pinned(ref:ResourceRef,s:TenantSession,ws:string,id:string):boolean{return ref.tenantId===s.tenantId&&ref.workspaceId===ws&&ref.kind==='object-interface'&&ref.id===id&&/^v[1-9][0-9]*$/.test(ref.version);}
export async function queryInterface(rt:Runtime,s:TenantSession,i:ResolvedIdentity,id:string,input:unknown,ctx:OntologyContext):Promise<InterfaceObjectPage|Denied>{
 if(!isValid('InterfaceQueryRequest',input))throw invalid('body');const body=input as InterfaceQueryRequest,ws=i.principal.workspaceId;
 if(!pinned(body.interface,s,ws,id))return hidden();
 const common=await getInterface(rt,s,i,id,ctx,body.interface.version);if(common instanceof Denied)return hidden();
 const filters=body.filters??[],ordering=body.orderBy??[],limit=body.limit??50,q=body.q?.trim()??'';
 if(new Set(ordering.map(o=>o.property)).size!==ordering.length)throw invalid('orderBy');
 for(const entry of [...filters,...ordering]){const c=common.properties.find(p=>p.column.name===entry.property);if(!c||!isFilterable(c.column.type))throw invalid('property');}
 const members=[];
 for(const head of await loadHeads(s,ws)){
  const imp=head.definition.interfaceImplementations?.find(v=>v.interface.id===id&&v.interface.version===body.interface.version&&v.interface.tenantId===s.tenantId&&v.interface.workspaceId===ws);if(!imp)continue;
  const access=await typeAccess(rt,s,i,head.type_id,undefined,'read',ctx);if(access instanceof Denied)continue;
  const freshness=await freshnessOf(rt.catalog,s,ws,head);
  members.push({access,imp,freshness});if(members.length>50)throw new Refusal(429,'quota_exceeded');
 }
 for(const {access,imp} of members)for(const entry of [...filters,...ordering]){
  const name=imp.properties[entry.property];if(!name||!access.visible.some(p=>p.name===name))throw invalid('property');
 }
 const page=listPage(rt,s,i,{limit,cursor:body.cursor??null},{u:'interface-query',f:digest({ref:body.interface,filters,ordering,...(q?{q}:{})}),p:digest(members.map(v=>v.access.decision.policyVersion)),m:digest(members.map(v=>[v.access.row.type_id,v.access.row.version_no,v.freshness.vectorDigest]))});
 const b=new Binder(s,ws,members[0]?.access.row.type_id ?? 'interface');
 // Free text (Search Explorer): Unstanded and unchecked snippet in the object key or in a text property of the interface that the subject reads in the
 // type; hidden property never participates. fundacao.search_fold is the same fold as the general search.
 const text=q?b.bind(q):null;
 const textSql=(access:TypeAccess,imp:Implementation)=>{
  if(!text)return 'TRUE';
  const names=common.properties.filter(p=>p.column.type==='string').map(p=>imp.properties[p.column.name]).filter((name):name is string=>!!name&&access.visible.some(v=>v.name===name));
  const folded=`fundacao.search_fold(${text}::text)`;
  return `(position(${folded} in fundacao.search_fold(o.key_text))>0 OR EXISTS (SELECT 1 FROM unnest(${b.bind(names)}::text[]) k WHERE position(${folded} in fundacao.search_fold(o.properties->k->>'value'))>0))`;
 };
 const branches=members.map(({access,imp},index)=>{
  const t=index===0?'$3':b.bind(access.row.type_id),aliases=common.properties.filter(p=>ordering.some(o=>o.property===p.column.name)&&imp.properties[p.column.name]&&access.visible.some(v=>v.name===imp.properties[p.column.name]));
  const pairs=aliases.flatMap(p=>[`${b.bind(p.column.name)}::text`,`o.properties->${b.bind(imp.properties[p.column.name])}::text`]);
  const props=pairs.length?`jsonb_build_object(${pairs.join(',')})`:`'{}'::jsonb`;
  const predicates=predicatesOf(access,filters.map(f=>({...f,property:imp.properties[f.property]!})));
  return `SELECT o.object_id,o.type_id,${props} AS aliases FROM ontologia.objects o WHERE ${scopeSql().replace('o.type_id = $3',`o.type_id = ${t}`)} AND ${policySql(b,access.rowFilter)} AND ${requestSql(b,predicates)} AND ${textSql(access,imp)}`;
 });
 if(!branches.length)return assertValid<InterfaceObjectPage>('InterfaceObjectPage',{items:[],nextCursor:null,matchedCount:0});
 const sort=ordering.map(o=>{const column=common.properties.find(p=>p.column.name===o.property)!.column;const type=column.type as keyof typeof postgresType;const value=`(aliases->${b.bind(o.property)}::text->>'value')`;return `${type==='string'?`${value} COLLATE "C"`:`${value}::${postgresType[type]}`} ${o.direction==='desc'?'DESC':'ASC'} NULLS LAST`;});
 // matched: total of the types that implement (same policy, search and page filters), counted before LIMIT; the line without object (page beyond the
 // end) only takes the total.
 const order=[...sort,'type_id COLLATE "C" ASC','object_id COLLATE "C" ASC'].join(',');
 const result=await s.query<{object_id:string|null;type_id:string|null;matched:number}>(`WITH members AS (${branches.join(' UNION ALL ')}), counted AS (SELECT count(*)::int AS matched FROM members) SELECT p.object_id,p.type_id,c.matched FROM counted c LEFT JOIN LATERAL (SELECT object_id,type_id,aliases FROM members ORDER BY ${order} LIMIT ${b.bind(page.limit+1)} OFFSET ${b.bind(page.offset)}) p ON TRUE ORDER BY ${order}`,b.values);
 const matchedCount=result.rows[0]?.matched??0,rows=result.rows.filter((row):row is {object_id:string;type_id:string;matched:number}=>row.object_id!==null&&row.type_id!==null);
 const items:InterfaceObjectPage['items']=[];
 for(const row of rows.slice(0,page.limit)){
  const member=members.find(v=>v.access.row.type_id===row.type_id)!,record=await getObject(rt,s,i,row.object_id,ctx);if(record instanceof Denied)continue;
  const properties=Object.fromEntries(Object.entries(member.imp.properties).filter(([,local])=>local in record.properties).map(([alias,local])=>[alias,record.properties[local]!]));
  items.push({object:record.object,properties,implementation:{tenantId:s.tenantId,workspaceId:ws,kind:'object-type',id:row.type_id,version:`v${member.access.row.version_no}`}});
 }
 return assertValid('InterfaceObjectPage',{items,nextCursor:page.next(rows.length>page.limit),matchedCount});
}
export async function interfaceLinks(rt:Runtime,s:TenantSession,i:ResolvedIdentity,id:string,version:string,objectId:string,link:string,options:ListOptions,ctx:OntologyContext):Promise<ObjectRelationList|Denied>{
 const ws=i.principal.workspaceId,type=typeOfObjectId(objectId);if(!type)return hidden();
 const common=await getInterface(rt,s,i,id,ctx,version);if(common instanceof Denied||!common.links.some(l=>l.name===link))return hidden();
 const row=await loadType(s,ws,type),imp=row?.definition.interfaceImplementations?.find(x=>x.interface.id===id&&x.interface.version===version);const local=imp?.links[link];if(!row||!local)return hidden();
 const visible=[];let cursor:string|undefined;let pages=0;
 do{const result=await listRelations(rt,s,i,objectId,{limit:100,...(cursor?{cursor}:{})},ctx);if(result instanceof Denied)return result;visible.push(...result.items.filter(r=>r.source.objectId===objectId&&r.relationType===local));cursor=result.nextCursor??undefined;if(++pages>100)throw new Refusal(429,'quota_exceeded');}while(cursor);
 const page=listPage(rt,s,i,options,{u:'interface-links',f:digest({id,version,objectId,link}),m:digest(visible.map(r=>[r.ref.id,r.revision]))});
 return assertValid('ObjectRelationList',{items:visible.slice(page.offset,page.offset+page.limit),nextCursor:page.next(visible.length>page.offset+page.limit)});
}

/**
 * * Types that implement the interface in the given VERSION, in the current version of each type, as the person reads them (Actions on interfaces): only the types that it
 * reads, each with the implementation already filtered by the visible properties. The interface also needs to be readable; otherwise the list is empty.
 */
export async function implementingTypes(rt:Runtime,s:TenantSession,i:ResolvedIdentity,id:string,version:string,ctx:OntologyContext):Promise<ObjectTypeVersion[]>{
 const ws=i.principal.workspaceId;if(!/^v[1-9][0-9]{0,8}$/.test(version)||await getInterface(rt,s,i,id,ctx,version) instanceof Denied)return [];
 const found:ObjectTypeVersion[]=[];
 for(const head of await loadHeads(s,ws)){
  if(!head.definition.interfaceImplementations?.some(v=>v.interface.id===id&&v.interface.version===version&&v.interface.tenantId===s.tenantId&&v.interface.workspaceId===ws))continue;
  const type=await getTypeVersion(rt,s,i,head.type_id,'current',ctx);if(type instanceof Denied)continue;
  if(type.interfaceImplementations?.some(v=>v.interface.id===id&&v.interface.version===version))found.push(type);
  if(found.length>50)throw new Refusal(429,'quota_exceeded');
 }
 return found.sort((a,b)=>a.ref.id<b.ref.id?-1:a.ref.id>b.ref.id?1:0);
}

/**
 * * Implementation of an interface (version fixed) by type, as asked by LE type: the interface properties linked to the type that policy lets see. It serves Action
 * on interface in the proposal and application: whoever uses Action needs to read the concrete type, not the interface (who publishes Action a reads). Denied when he
 * does not read the type; null when the current version of the type does not implement the interface in this version.
 */
export async function interfaceImplementation(rt:Runtime,s:TenantSession,i:ResolvedIdentity,typeId:string,id:string,version:string,ctx:OntologyContext):Promise<{displayName:string;properties:Record<string,string>}|null|Denied>{
 const access=await typeAccess(rt,s,i,typeId,undefined,'read',ctx);if(access instanceof Denied)return access;
 const ws=i.principal.workspaceId,imp=access.row.definition.interfaceImplementations?.find(v=>v.interface.id===id&&v.interface.version===version&&v.interface.tenantId===s.tenantId&&v.interface.workspaceId===ws);
 if(!imp)return null;
 const visible=new Set(access.visible.map(p=>p.name));
 return {displayName:access.row.definition.displayName??typeId,properties:Object.fromEntries(Object.entries(imp.properties).filter(([,local])=>visible.has(local)))};
}
