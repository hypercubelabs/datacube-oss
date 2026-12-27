import { Refusal,canonical } from '@datacube/contracts-ts';
import type { TypedValue,ObjectTypeRequest } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import { pages } from './cursor.ts';

/** Maximum overlay size of an object in JSON characters. */
export const maxOverlayLength=100_000;
/** It explicitly excludes effects whose overlay format does not yet represent them. */
export async function assertWritebackSupports(s:TenantSession,ws:string,typeIds:readonly string[]):Promise<void>{
 if(!typeIds.length)return;
 const result=await s.query('SELECT 1 FROM ontologia.writeback_targets WHERE tenant_id=$1 AND workspace_id=$2 AND type_id=ANY($3::text[]) LIMIT 1',[s.tenantId,ws,[...new Set(typeIds)]]);
 if(result.rowCount)throw new Refusal(422,'capability_unsupported');
}
/** Captures the last entire edition after local change, in the same transaction and in the same Savepoint of Action. */
export async function enqueueWriteback(s:TenantSession,ws:string,type:ObjectTypeRequest,objectId:string,revision:number,properties:Record<string,TypedValue>,at:Date,requestId:string,operation:'upsert'|'delete'='upsert',edited:readonly string[]=[]):Promise<void>{
 const target=(await s.query<{edit_sequence:string}>('UPDATE ontologia.writeback_targets SET edit_sequence=edit_sequence+1,state=CASE WHEN error_code=\'snapshot_conflict\' THEN \'failed\' ELSE \'pending\' END,error_code=CASE WHEN error_code=\'snapshot_conflict\' THEN error_code ELSE NULL END,updated_at=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND type_id=$3 RETURNING edit_sequence',[s.tenantId,ws,type.typeId,at])).rows[0];
 if(!target)return;
 const overlay=operation==='delete'?{}:overlayOf(type,properties,edited);
 if(canonical(overlay).length>maxOverlayLength)throw new Refusal(422,'capability_unsupported');
 await s.query(`INSERT INTO ontologia.writeback_entries(tenant_id,workspace_id,type_id,object_id,object_revision,edit_sequence,operation,properties,changed_at) VALUES($1,$2,$3,$4,$5,$6,$9,$7::jsonb,$8)
 ON CONFLICT(tenant_id,workspace_id,type_id,object_id) DO UPDATE SET object_revision=EXCLUDED.object_revision,edit_sequence=EXCLUDED.edit_sequence,operation=EXCLUDED.operation,properties=EXCLUDED.properties,changed_at=EXCLUDED.changed_at`,[s.tenantId,ws,type.typeId,objectId,revision,target.edit_sequence,JSON.stringify(overlay),at,operation]);
 await s.query("INSERT INTO fundacao.outbox(tenant_id,workspace_id,aggregate_id,aggregate_version,event_type,causation_id,correlation_id,payload) VALUES($1,$2,$3,$4,'ontology.writeback_pending',$5,$5,$6::jsonb)",[s.tenantId,ws,type.typeId,revision,requestId,JSON.stringify({typeId:type.typeId,sequence:target.edit_sequence})]);
}

interface OverlayChange{objectId:string;revision:number;operation:'upsert'|'delete';properties:Record<string,TypedValue>}
/** The same as enqueueWriteback, for a whole page of objects: a sequence per object and a single event (it only wakes up publication). */
async function enqueuePage(s:TenantSession,ws:string,typeId:string,changes:readonly OverlayChange[],at:Date,requestId:string):Promise<void>{
 if(!changes.length)return;
 const target=(await s.query<{edit_sequence:string}>('UPDATE ontologia.writeback_targets SET edit_sequence=edit_sequence+$5,state=CASE WHEN error_code=\'snapshot_conflict\' THEN \'failed\' ELSE \'pending\' END,error_code=CASE WHEN error_code=\'snapshot_conflict\' THEN error_code ELSE NULL END,updated_at=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND type_id=$3 RETURNING edit_sequence',[s.tenantId,ws,typeId,at,changes.length])).rows[0];
 if(!target)return;
 await s.query(`INSERT INTO ontologia.writeback_entries(tenant_id,workspace_id,type_id,object_id,object_revision,edit_sequence,operation,properties,changed_at)
  SELECT $1,$2,$3,x.id,x.revision,$4::bigint-$5::int+x.position,x.operation,x.properties::jsonb,$6 FROM unnest($7::text[],$8::int[],$9::text[],$10::text[]) WITH ORDINALITY AS x(id,revision,operation,properties,position)
  ON CONFLICT(tenant_id,workspace_id,type_id,object_id) DO UPDATE SET object_revision=EXCLUDED.object_revision,edit_sequence=EXCLUDED.edit_sequence,operation=EXCLUDED.operation,properties=EXCLUDED.properties,changed_at=EXCLUDED.changed_at`,
  [s.tenantId,ws,typeId,target.edit_sequence,changes.length,at,changes.map(c=>c.objectId),changes.map(c=>c.revision),changes.map(c=>c.operation),changes.map(c=>JSON.stringify(c.properties))]);
 await s.query("INSERT INTO fundacao.outbox(tenant_id,workspace_id,aggregate_id,aggregate_version,event_type,causation_id,correlation_id,payload) VALUES($1,$2,$3,$4,'ontology.writeback_pending',$5,$5,$6::jsonb)",[s.tenantId,ws,typeId,Math.max(...changes.map(c=>c.revision)),requestId,JSON.stringify({typeId,sequence:target.edit_sequence})]);
}

/** The object overlay: operating properties and those of origin with user editing (the edited value, which is above the table). */
function overlayOf(type:ObjectTypeRequest,properties:Record<string,TypedValue>,edited:readonly string[]):Record<string,TypedValue>{
 return Object.fromEntries(type.properties.filter(p=>(p.owner==='operational'||(p.owner==='source'&&edited.includes(p.column.name))) && properties[p.column.name]!==undefined).map(p=>[p.column.name,properties[p.column.name]!]));
}
/**
 * * The types whose objects a projection can change: the designed ones and those that have `inconsistent` object, which it can release. Lock their
 * destinations in stable order before the lines of objects. The other types continue to accept editing during a load of minutes (DAT-359).
 */
export async function lockWritebackTargets(s:TenantSession,ws:string,typeIds:readonly string[]):Promise<Set<string>>{
 const waiting=(await s.query<{type_id:string}>("SELECT DISTINCT type_id FROM ontologia.objects WHERE tenant_id=$1 AND workspace_id=$2 AND lifecycle='inconsistent'",[s.tenantId,ws])).rows;
 const scope=new Set([...typeIds,...waiting.map(row=>row.type_id)]);
 await s.query('SELECT type_id FROM ontologia.writeback_targets WHERE tenant_id=$1 AND workspace_id=$2 AND type_id=ANY($3::text[]) ORDER BY type_id FOR UPDATE',[s.tenantId,ws,[...scope]]);
 return scope;
}
/** Reconciliates the overlay of `scope` types (lockWritebackTargets types) after projection and cascades, including tombstones and changes in properties. */
export async function reconcileWriteback(s:TenantSession,ws:string,scope:ReadonlySet<string>,at:Date,requestId:string):Promise<void>{
 const targets=(await s.query<{type_id:string;definition:ObjectTypeRequest}>(`SELECT t.type_id,v.definition FROM ontologia.writeback_targets t JOIN ontologia.object_type_versions v ON v.tenant_id=t.tenant_id AND v.workspace_id=t.workspace_id AND v.type_id=t.type_id WHERE t.tenant_id=$1 AND t.workspace_id=$2 AND t.type_id=ANY($3::text[]) AND v.version_no=(SELECT max(v2.version_no) FROM ontologia.object_type_versions v2 WHERE v2.tenant_id=t.tenant_id AND v2.workspace_id=t.workspace_id AND v2.type_id=t.type_id) ORDER BY t.type_id`,[s.tenantId,ws,[...scope]])).rows;
 for(const target of targets){
  // On pages: the objects of a large table do not fit together in the heap. The entries of each page exit through the entire key, not by merge: soon after
  // connecting the script back the database does not yet know the size of the overlay and scans the table with each page (DAT-345).
  type Row={object_id:string;revision:number;properties:Record<string,TypedValue>;edited_properties:string[];lifecycle:string};
  for await(const rows of pages<Row>(s,'writeback_objects','SELECT object_id,revision,properties,edited_properties,lifecycle FROM ontologia.objects WHERE tenant_id=$1 AND workspace_id=$2 AND type_id=$3',[s.tenantId,ws,target.type_id])){
   const entries=new Map((await s.query<{object_id:string;object_revision:number;operation:string;properties:Record<string,TypedValue>}>('SELECT object_id,object_revision,operation,properties FROM ontologia.writeback_entries WHERE tenant_id=$1 AND workspace_id=$2 AND type_id=$3 AND object_id=ANY($4::text[])',[s.tenantId,ws,target.type_id,rows.map(row=>row.object_id)])).rows.map(entry=>[entry.object_id,entry] as const));
   const changed:OverlayChange[]=[];
   for(const row of rows){
    const op=row.lifecycle==='live'?'upsert':'delete',entry=entries.get(row.object_id);
    if(op==='delete'&&!entry)continue;
    const props=op==='delete'?{}:overlayOf(target.definition,row.properties,row.edited_properties);
    if(entry&&entry.object_revision===row.revision&&entry.operation===op&&canonical(entry.properties)===canonical(props))continue;
    if(canonical(props).length>maxOverlayLength)throw new Refusal(422,'capability_unsupported');
    changed.push({objectId:row.object_id,revision:row.revision,operation:op,properties:props});
   }
   await enqueuePage(s,ws,target.type_id,changed,at,requestId);
  }
 }
}

/** Overlay does not inherit volume permissions; types that may contain media cannot be published on it. */
export function assertWritebackSchema(type:ObjectTypeRequest):void {
 const containsMedia=(value:unknown):boolean=>{
  if(!value||typeof value!=='object')return false;
  if(Array.isArray(value))return value.some(containsMedia);
  const node=value as Record<string,unknown>;
  if(node.type==='media'||node.type==='attachment')return true;
  return Object.values(node).some(containsMedia);
 };
 if(type.properties.some(p=>p.owner==='operational'&&containsMedia(p.column)))throw new Refusal(422,'capability_unsupported');
}
