import {admitImplementationActions} from './interface-implementations.ts';
import { assertWritebackSchema,maxOverlayLength } from './writeback-queue.ts';
import { createHash } from 'node:crypto';
import { beginIdempotent,finishIdempotent,Denied,hidden,schemaResourceId,lockWorkspace } from '@datacube/catalog';
import { Refusal,digest,isValid,assertValid } from '@datacube/contracts-ts';
import type { ObjectWritebackRequest,ObjectWritebackStatus,ObjectTypeRequest,ObjectTypeVersion } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { ensureOwnerRead,publishPolicy } from '@datacube/policy';
import { loadType } from './model.ts';
import { typeAccess } from './query.ts';
import { authorize,policyRef } from './runtime.ts';
import { createTypeVersion, getTypeVersion } from './types.ts';
import { lockJoinWorkspace,maxProjectedRows } from './projection.ts';
import { lockTypeShape } from './shape-lock.ts';
import type { Runtime,OntologyContext } from './runtime.ts';

const columns=['object_id','type_id','object_revision','edit_sequence','operation','properties_json','changed_at'];
export async function fullTypeRead(rt:Runtime,s:TenantSession,i:ResolvedIdentity,type:string,ctx:OntologyContext):Promise<boolean>{
 const access=await typeAccess(rt,s,i,type,undefined,'read',ctx);return !(access instanceof Denied)&&access.rowFilter===null&&access.decision.rowFilterDigest===null&&access.visible.length===access.properties.size;
}
export async function writebackVisible(rt:Runtime,s:TenantSession,i:ResolvedIdentity,type:string,dataset:string,ctx:OntologyContext):Promise<boolean>{
 if(!await fullTypeRead(rt,s,i,type,ctx))return false;
 const decision=await authorize(rt,s,i,policyRef(s,i.principal.workspaceId,'dataset',dataset),'read',ctx);
 if(decision instanceof Denied||decision.rowFilterDigest!==null||columns.some(c=>!decision.allowedColumns.includes(c)))return false;
 const current=await rt.catalog.datasetHeadDetail(s,i.principal.workspaceId,dataset);
 if(!current)return !!await rt.catalog.datasetHead(s,i.principal.workspaceId,dataset);
 const access=await rt.catalog.datasetAccess(s,i,dataset,ctx);
 return !(access instanceof Denied)&&access.rowFilter===null&&access.decision.rowFilterDigest===null&&(!access.governance||access.governance.sql(()=>'$1').predicate==='TRUE')&&columns.every(c=>access.decision.allowedColumns.includes(c)&&!access.governance?.maskedColumns.has(c));
}
export async function getWritebackStatus(rt:Runtime,s:TenantSession,i:ResolvedIdentity,typeId:string,ctx:OntologyContext):Promise<ObjectWritebackStatus|Denied>{
 const ws=i.principal.workspaceId,row=(await s.query<{dataset_id:string;state:ObjectWritebackStatus['state'];edit_sequence:string;published_sequence:string;snapshot:ObjectWritebackStatus['snapshot'];updated_at:Date;error_code:string|null}>('SELECT dataset_id,state,edit_sequence,published_sequence,snapshot,updated_at,error_code FROM ontologia.writeback_targets WHERE tenant_id=$1 AND workspace_id=$2 AND type_id=$3',[s.tenantId,ws,typeId])).rows[0];
 if(!row||!await writebackVisible(rt,s,i,typeId,row.dataset_id,ctx))return hidden();
 return assertValid('ObjectWritebackStatus',{state:row.state,editSequence:Number(row.edit_sequence),publishedSequence:Number(row.published_sequence),snapshot:row.snapshot,updatedAt:row.updated_at.toISOString(),error:row.error_code});
}
/** First copy of the overlay, in the database: no object passes through the API heap, which meets the entire request in less than 35 s (DAT-345). */
async function seedEntries(s:TenantSession,ws:string,type:ObjectTypeRequest,at:Date):Promise<void>{
 const {rows:[total]}=await s.query<{n:number}>(`SELECT count(*)::int AS n FROM (SELECT 1 FROM ontologia.objects WHERE tenant_id=$1 AND workspace_id=$2 AND type_id=$3 AND lifecycle='live' LIMIT ${maxProjectedRows+1}) o`,[s.tenantId,ws,type.typeId]);
 if(total!.n>maxProjectedRows)throw new Refusal(429,'quota_exceeded',[],{message:`Writing edits back to a table works with object types of up to ${maxProjectedRows.toLocaleString('en-US')} objects. This one has more.`});
 const owned=(owner:'operational'|'source')=>type.properties.filter(p=>p.owner===owner).map(p=>p.column.name);
 const {rows:[seeded]}=await s.query<{oversized:boolean}>(`WITH entry AS (
   INSERT INTO ontologia.writeback_entries(tenant_id,workspace_id,type_id,object_id,object_revision,edit_sequence,operation,properties,changed_at)
   SELECT o.tenant_id,o.workspace_id,o.type_id,o.object_id,o.revision,1,'upsert',
    (SELECT coalesce(jsonb_object_agg(p.key,p.value),'{}'::jsonb) FROM jsonb_each(o.properties) p WHERE p.key=ANY($4::text[]) OR (p.key=ANY($5::text[]) AND p.key=ANY(o.edited_properties))),$6
   FROM ontologia.objects o WHERE o.tenant_id=$1 AND o.workspace_id=$2 AND o.type_id=$3 AND o.lifecycle='live' RETURNING properties)
  SELECT coalesce(bool_or(length(properties::text)>${maxOverlayLength}),false) AS oversized FROM entry`,[s.tenantId,ws,type.typeId,owned('operational'),owned('source'),at]);
 if(seeded!.oversized)throw new Refusal(422,'capability_unsupported');
}
/** Creates only new and unique destination; effect and new version of the definition confirm together. */
export async function configureWriteback(rt:Runtime,s:TenantSession,i:ResolvedIdentity,typeId:string,input:unknown,expected:number,key:string,ctx:OntologyContext):Promise<ObjectTypeVersion|Denied>{
 if(!isValid('ObjectWritebackRequest',input)||!Number.isSafeInteger(expected)||expected<1)throw new Refusal(400,'invalid_schema');
 const body=input as ObjectWritebackRequest,ws=i.principal.workspaceId,d=body.destination;
 if(d.mode!==undefined&&d.mode!=='create')throw new Refusal(400,'invalid_schema');
 await lockJoinWorkspace(s,ws);
 const head=await loadType(s,ws,typeId);if(!head)return hidden();
 await lockWorkspace(s,ws);await admitImplementationActions(rt,s,ws,head.definition);await lockTypeShape(s,ws,typeId,true);
 const allowed=await authorize(rt,s,i,policyRef(s,ws,'object-type',typeId),'write',ctx);if(allowed instanceof Denied)return allowed;
 if(!await fullTypeRead(rt,s,i,typeId,ctx))return hidden();
 const op='ontology.writeback.configure',hash=digest({ws,typeId,expected,body});const start=await beginIdempotent<ObjectTypeVersion>(s,i.principal.subjectId,op,key,hash);
 if(start.replay){const prior=await loadType(s,ws,typeId,Number(start.replay.ref.version.slice(1)));if(!prior?.definition.projection.writeback||!await writebackVisible(rt,s,i,typeId,prior.definition.projection.writeback.dataset.id,ctx))return hidden();return getTypeVersion(rt,s,i,typeId,start.replay.ref.version,ctx);}
 if(head.version_no!==expected)throw new Refusal(409,'revision_conflict');
 assertWritebackSchema(head.definition);
 if(head.definition.projection.writeback||await s.query('SELECT 1 FROM ontologia.writeback_targets WHERE tenant_id=$1 AND workspace_id=$2 AND type_id=$3',[s.tenantId,ws,typeId]).then(r=>!!r.rowCount))throw new Refusal(409,'revision_conflict');
 if(!await rt.catalog.schemaExists(s,ws,d.catalog,d.schema))return hidden();
 const schema=await authorize(rt,s,i,policyRef(s,ws,'schema',schemaResourceId(d.catalog,d.schema),'v1'),'create',ctx,()=>new Denied(403,'forbidden'));if(schema instanceof Denied)return schema;
 if(await rt.catalog.tableExists(s,ws,{catalog:d.catalog,schema:d.schema,table:d.table}))throw new Refusal(409,'revision_conflict');
 await s.query('SAVEPOINT configure_writeback');
 try {
  const childKey=`writeback-${createHash('sha256').update(key).digest('hex')}`;
  const asset=await rt.catalog.createAsset(s,i,{parent:null,kind:'dataset',name:d.table,classification:'restricted'},childKey,ctx);if(asset instanceof Denied)throw asset.refusal;
  const target=asset.ref;
  await rt.catalog.registerTable(s,ws,{catalog:d.catalog,schema:d.schema,table:d.table,datasetId:target.id,createdBy:i.principal.subjectId,now:rt.now(),ownershipActor:i.principal,requestId:ctx.requestId});
  await ensureOwnerRead(s,{actor:i.principal,requestId:ctx.requestId},{workspaceId:ws,datasetId:target.id,subject:{kind:i.principal.subjectKind,id:i.principal.subjectId},columns});
  await publishPolicy(s,{actor:i.principal,requestId:ctx.requestId},{policyId:`writeback-svc-${createHash('sha256').update(target.id).digest('hex').slice(0,40)}`,workspaceId:ws,subject:{kind:'service',id:'svc-ontology-writeback'},resource:{kind:'dataset',id:target.id},operations:['replace_snapshot'],allowedColumns:columns});
  await s.query("INSERT INTO ontologia.writeback_targets(tenant_id,workspace_id,type_id,dataset_id,state,created_by) VALUES($1,$2,$3,$4,'pending',$5)",[s.tenantId,ws,typeId,target.id,i.principal.subjectId]);
  await seedEntries(s,ws,head.definition,rt.now());
  const request={...head.definition,projection:{...head.definition.projection,writeback:{dataset:target,mode:'latest-overlay' as const}}};
  const created=await createTypeVersion(rt,s,i,typeId,request,expected,childKey,ctx);if(created instanceof Denied)throw created.refusal;
  await s.query("INSERT INTO fundacao.outbox(tenant_id,workspace_id,aggregate_id,aggregate_version,event_type,causation_id,correlation_id,payload) VALUES($1,$2,$3,$4,'ontology.writeback_pending',$5,$5,$6::jsonb)",[s.tenantId,ws,typeId,created.ref.version.slice(1),ctx.requestId,JSON.stringify({typeId,sequence:1})]);
  await finishIdempotent(s,i.principal.subjectId,op,key,hash,created);await s.query('RELEASE SAVEPOINT configure_writeback');return created;
 }catch(error){await s.query('ROLLBACK TO SAVEPOINT configure_writeback');await s.query('RELEASE SAVEPOINT configure_writeback');if(error instanceof Refusal && error.status===404)return hidden();throw error;}
}
