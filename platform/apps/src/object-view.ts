import {Denied,hidden,beginIdempotent,finishIdempotent} from '@datacube/catalog';
import {Refusal,isValid,digest,assertValid} from '@datacube/contracts-ts';
import type {ObjectViewLayout,ObjectViewLayoutRequest,ObjectViewWidget,ObjectTypeVersion} from '@datacube/contracts-ts';
import type {TenantSession} from '@datacube/db';
import type {ResolvedIdentity} from '@datacube/identity';
import {record} from '@datacube/audit';
import {currentPolicyVersion} from '@datacube/policy';
import type {Runtime,Context} from './runtime.ts';

const invalid=()=>new Refusal(400,'invalid_schema',[{field:'layout',reason:'invalid'}]);
type Row={revision:number;layout:ObjectViewLayoutRequest};
/** DAT-248 (ONT-17): full view (object page) or panel view (Map and Workshop). */
export type ObjectViewKind='full'|'panel';
function check(input:unknown):ObjectViewLayoutRequest{
 if(!isValid('ObjectViewLayoutRequest',input))throw invalid();const body=input as ObjectViewLayoutRequest;
 const tabs=new Set<string>(),widgets=new Set<string>();let count=0;
 for(const tab of body.tabs){if(tabs.has(tab.id)||!tab.name.trim())throw invalid();tabs.add(tab.id);for(const widget of tab.widgets){if(widgets.has(widget.id)||++count>100)throw invalid();widgets.add(widget.id);if(widget.kind==='properties'&&widget.binding&&new Set(widget.binding.properties).size!==widget.binding.properties.length)throw invalid();}}
 return body;
}
// Panel pattern: only properties and links, no comments or font (hang next to the map).
const fallback=(type:ObjectTypeVersion,view:ObjectViewKind='full'):ObjectViewLayoutRequest=>view==='panel'?{typeVersion:type.ref,tabs:[{id:'panel',name:'Overview',widgets:[{id:'properties',kind:'properties',width:12},{id:'links',kind:'links',width:12}]}]}:({typeVersion:type.ref,tabs:[{id:'overview',name:'Overview',widgets:[{id:'properties',kind:'properties',width:12},{id:'links',kind:'links',width:12},...(type.timeSeries?.length?[{id:'series',kind:'series' as const,width:12 as const}]:[]),{id:'comments',kind:'comments',width:12},{id:'source',kind:'source',width:12}]}]});
async function readable(rt:Runtime,s:TenantSession,i:ResolvedIdentity,sourceType:string,ctx:Context){
 if(!rt.objectViewOntology)throw new Refusal(503,'dependency_unavailable');return rt.objectViewOntology.objectViewType(s,i,sourceType,false,ctx);
}
async function filter(rt:Runtime,s:TenantSession,i:ResolvedIdentity,type:ObjectTypeVersion,layout:ObjectViewLayoutRequest,ctx:Context):Promise<{layout:ObjectViewLayoutRequest;hidden:boolean}>{
 let hidden=false;const port=rt.objectViewOntology!;
 const state=async(source:string,kind:'property'|'image'|'relation',name:string,target:string|null=null,pinned:string|null=null)=>{
  const result=await port.objectViewBindingState(s,i,source,kind,name,target,pinned,ctx);if(result==='hidden')hidden=true;return result==='visible';
 };
 const widgetAllowed=async(widget:ObjectViewWidget)=>{
  if(widget.kind==='properties'&&widget.binding){const states=await Promise.all(widget.binding.properties.map(name=>state(type.ref.id,'property',name)));return states.every(Boolean);}
  if(widget.kind==='image')return state(type.ref.id,'image',widget.binding.property);
  if(widget.kind==='links'&&widget.binding){const {sourceType,relation,direction}=widget.binding;if(direction==='outgoing'&&sourceType!==type.ref.id)return false;
   return state(sourceType,'relation',relation,direction==='incoming'?type.ref.id:null,direction==='outgoing'?layout.typeVersion.version:null);
  }
  return true;
 };
 const tabs=[];for(const tab of layout.tabs){const widgets=[];for(const widget of tab.widgets)if(await widgetAllowed(widget))widgets.push(widget);tabs.push({...tab,widgets});}
 return {layout:{...layout,tabs},hidden};
}
async function load(s:TenantSession,ws:string,type:string,view:ObjectViewKind,revision?:number):Promise<Row|null>{
 return (await s.query<Row>(`SELECT v.revision,v.layout FROM aplicacoes.object_view_layout_versions v JOIN aplicacoes.object_view_layouts h ON h.tenant_id=v.tenant_id AND h.workspace_id=v.workspace_id AND h.type_id=v.type_id AND h.view_kind=v.view_kind WHERE v.tenant_id=$1 AND v.workspace_id=$2 AND v.type_id=$3 AND v.view_kind=$5 AND v.revision=coalesce($4,h.revision)`,[s.tenantId,ws,type,revision??null,view])).rows[0]??null;
}
export async function getObjectView(rt:Runtime,s:TenantSession,i:ResolvedIdentity,typeId:string,ctx:Context,revision?:number,view:ObjectViewKind='full'):Promise<ObjectViewLayout|Denied>{
 const type=await readable(rt,s,i,typeId,ctx);if(type instanceof Denied)return hidden();
 // DAT-248 (ONT-13): Object views turned off in Capabilities tab: the object opens in the default view and nobody publishes layout until reconnects.
 const enabled=type.objectViewsEnabled!==false;
 const row=enabled||revision!==undefined?await load(s,i.principal.workspaceId,typeId,view,revision):null;if(revision!==undefined&&!row)return hidden();
 const original=row?.layout??fallback(type,view),filtered=await filter(rt,s,i,type,original,ctx);
 // Open an object is read: does not wait for publication locks, a large load holds for minutes (DAT-359).
 const writable=await rt.objectViewOntology!.objectViewWritable(s,i,typeId,ctx);
 // DAT-248 (OBJ-01): Standard view is the default type view, the same as before any publication; "Restore default" part of it.
 return assertValid('ObjectViewLayout',{revision:row?.revision??0,layout:filtered.layout,canEdit:enabled&&writable&&!filtered.hidden,isDefault:!row,standard:fallback(type,view)});
}
export async function publishObjectView(rt:Runtime,s:TenantSession,i:ResolvedIdentity,typeId:string,input:unknown,expected:number,key:string,ctx:Context,view:ObjectViewKind='full'):Promise<ObjectViewLayout|Denied>{
 const body=check(input),ws=i.principal.workspaceId;if(!Number.isSafeInteger(expected)||expected<0)throw invalid();
 if(!rt.objectViewOntology)throw new Refusal(503,'dependency_unavailable');
 const type=await rt.objectViewOntology.objectViewType(s,i,typeId,true,ctx);if(type instanceof Denied)return hidden();
 if(type.objectViewsEnabled===false)throw new Refusal(422,'capability_unsupported',[{field:'layout',reason:'unsupported'}],{message:`Object views is turned off for ${type.displayName??typeId} (Ontology Manager, Capabilities).`});
 // The full view keeps the old hash (replays from before the panel continue to be valid).
 const hash=digest(view==='full'?{ws,typeId,body,expected}:{ws,typeId,body,expected,view}),op='object-view.publish';const begun=await beginIdempotent<ObjectViewLayout>(s,i.principal.subjectId,op,key,hash);
 if(begun.replay)return getObjectView(rt,s,i,typeId,ctx,begun.replay.revision,view);
 await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`object-view\n${s.tenantId}\n${ws}\n${typeId}\n${view}`]);
 const previous=await load(s,ws,typeId,view);if((previous?.revision??0)!==expected)throw new Refusal(409,'revision_conflict');
 if(previous&&(await filter(rt,s,i,type,previous.layout,ctx)).hidden)return hidden();
 if(digest(body.typeVersion)!==digest(type.ref))throw new Refusal(409,'revision_conflict');
 if(digest(body)!==digest((await filter(rt,s,i,type,body,ctx)).layout))throw invalid();
 const revision=expected+1;
 await s.query(`INSERT INTO aplicacoes.object_view_layouts(tenant_id,workspace_id,type_id,revision,view_kind) VALUES($1,$2,$3,$4,$5) ON CONFLICT(tenant_id,workspace_id,type_id,view_kind) DO UPDATE SET revision=EXCLUDED.revision`,[s.tenantId,ws,typeId,revision,view]);
 await s.query('INSERT INTO aplicacoes.object_view_layout_versions(tenant_id,workspace_id,type_id,revision,layout,created_by,view_kind) VALUES($1,$2,$3,$4,$5::jsonb,$6,$7)',[s.tenantId,ws,typeId,revision,JSON.stringify(body),i.principal.subjectId,view]);
 await record(s,{principal:i.principal,operation:'object-view.publish',resource:{kind:'object-type',id:typeId,version:type.ref.version},decision:'allowed',policyVersion:await currentPolicyVersion(s,ws,rt.policy.versionKey),requestId:ctx.requestId,...(ctx.traceId?{traceId:ctx.traceId}:{}),payload:{revision,layout:digest(body),...(view==='full'?{}:{view})}});
 const result=assertValid<ObjectViewLayout>('ObjectViewLayout',{revision,layout:body,canEdit:true,isDefault:false,standard:fallback(type,view)});await finishIdempotent(s,i.principal.subjectId,op,key,hash,result);return result;
}
