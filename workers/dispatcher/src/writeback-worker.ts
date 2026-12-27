import { createHash,randomUUID } from 'node:crypto';
import { canonical } from '../../../platform/contracts-ts/src/index.ts';
import type { LogicalSchema,ResourceRef,TypedValue } from '../../../platform/contracts-ts/src/index.ts';
import type { Database,TenantSession } from '../../../platform/db/src/index.ts';
import type { CatalogService } from '../../../platform/catalog/src/index.ts';
import { Denied } from '../../../platform/catalog/src/index.ts';
import { maxProjectedRows } from '../../../platform/ontology/src/index.ts';
import { emitCommitted } from '../../../platform/runs/src/index.ts';
import type { StageFn } from './staging.ts';

const service='svc-ontology-writeback';
export const writebackSchema:LogicalSchema={schemaVersion:'v1',columns:[
 {name:'object_id',type:'string',nullable:false},{name:'type_id',type:'string',nullable:false},{name:'object_revision',type:'integer',nullable:false},
 {name:'edit_sequence',type:'integer',nullable:false},{name:'operation',type:'string',nullable:false},{name:'properties_json',type:'string',nullable:false},
 {name:'changed_at',type:'timestamp',nullable:false,timezone:'UTC'},
]};
type Target={type_id:string;dataset_id:string;edit_sequence:string;published_sequence:string;state:string;error_code:string|null};
type Attempt={type_id:string;attempt_id:string;run_id:string;snapshot_id:string;expected_snapshot_id:string|null;through_sequence:string;payload_digest:string|null;stage_attempt_id:string|null;stage_fence:string|null;metadata_digest:string|null;state:string;fence:string;lease_owner:string|null;lease_until:Date|null};
type Entry={object_id:string;object_revision:number;edit_sequence:string;operation:string;properties:Record<string,TypedValue>;changed_at:Date};
export interface WritebackWorkerOptions {
 db:Pick<Database,'withTenant'>;catalog:CatalogService;stage:StageFn;tenants:()=>Promise<string[]>;workerId:string;
 gate?:{check():Promise<{open:boolean}>}; intervalMs?:number; now?:()=>Date;log?:(event:{type:string;tenantId?:string;detail?:string})=>void;
}
const ident=(tenantId:string,workspaceId:string)=>({principal:{tenantId,workspaceId,subjectId:service,subjectKind:'service' as const,groups:[],purpose:'writeback',sessionExpiresAt:'2099-12-31T23:59:59.000Z'},delegate:null,token:{jti:null,sid:null,fingerprint:'0'.repeat(64),expiresAt:0}});
const txt=(value:string):TypedValue=>({type:'string',value});
const integer=(value:string|number):TypedValue=>({type:'integer',value:String(value)});
const rowOf=(type:string,row:Entry):TypedValue[]=>[txt(row.object_id),txt(type),integer(row.object_revision),integer(row.edit_sequence),txt(row.operation),txt(canonical(row.properties)),{type:'timestamp',value:row.changed_at.toISOString(),timezone:'UTC'}];
const attemptCols='type_id,attempt_id,run_id,snapshot_id,expected_snapshot_id,through_sequence,payload_digest,stage_attempt_id,stage_fence,metadata_digest,state,fence,lease_owner,lease_until';
/** The preparation of a large table takes more than that, so it is renewed while it walks. */
const leaseMs=120_000,renewMs=30_000,entriesPage=2000;
/** Fate passed from the limit of lines; repeat would give the same. */
class OverlayTooLarge extends Error{}
const ref=(tenantId:string,workspaceId:string,id:string,kind='dataset'):ResourceRef=>({tenantId,workspaceId,kind,id,version:'current'});

export function createWritebackWorker(options:WritebackWorkerOptions){
 const now=options.now??(()=>new Date()), interval=options.intervalMs??5000,log=options.log??(()=>{});
 async function prepare(s:TenantSession):Promise<{target:Target;attempt:Attempt;ws:string}|null>{
  const target=(await s.query<Target & {workspace_id:string}>(`SELECT workspace_id,type_id,dataset_id,edit_sequence,published_sequence,state,error_code FROM ontologia.writeback_targets WHERE tenant_id=$1 AND (state IN('pending','publishing') OR (state='failed' AND error_code='temporary')) ORDER BY updated_at,type_id FOR UPDATE SKIP LOCKED LIMIT 1`,[s.tenantId])).rows[0];if(!target)return null;
  const ws=target.workspace_id, at=now();
  let attempt=(await s.query<Attempt>(`SELECT ${attemptCols} FROM ontologia.writeback_attempts WHERE tenant_id=$1 AND workspace_id=$2 AND type_id=$3 AND state IN('prepared','staged') FOR UPDATE`,[s.tenantId,ws,target.type_id])).rows[0];
  if(attempt?.lease_until && attempt.lease_until>at)return null;
  if(!attempt){
   const head=await options.catalog.datasetHead(s,ws,target.dataset_id);if(!head){await s.query("UPDATE ontologia.writeback_targets SET state='failed',error_code='destination_missing',updated_at=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND type_id=$3",[s.tenantId,ws,target.type_id,at]);return null;}
   const {rows:[total]}=await s.query<{n:number}>(`SELECT count(*)::int AS n FROM (SELECT 1 FROM ontologia.writeback_entries WHERE tenant_id=$1 AND workspace_id=$2 AND type_id=$3 LIMIT ${maxProjectedRows+1}) e`,[s.tenantId,ws,target.type_id]);
   if(total!.n>maxProjectedRows){await s.query("UPDATE ontologia.writeback_targets SET state='failed',error_code='too_large',updated_at=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND type_id=$3",[s.tenantId,ws,target.type_id,at]);return null;}
   const id=randomUUID(),run=`wb-${randomUUID()}`,snapshot=`snapshot-${id}`;
   attempt=(await s.query<Attempt>(`INSERT INTO ontologia.writeback_attempts(tenant_id,workspace_id,type_id,attempt_id,run_id,snapshot_id,expected_snapshot_id,through_sequence,state) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'prepared') RETURNING ${attemptCols}`,[s.tenantId,ws,target.type_id,id,run,snapshot,head.snapshotId,target.edit_sequence])).rows[0]!;
  }
  attempt=(await s.query<Attempt>(`UPDATE ontologia.writeback_attempts SET stage_attempt_id=CASE WHEN metadata_digest IS NULL THEN attempt_id || '-f' || (fence+1)::text ELSE stage_attempt_id END,stage_fence=CASE WHEN metadata_digest IS NULL THEN fence+1 ELSE stage_fence END,fence=fence+1,lease_owner=$4,lease_until=$5,updated_at=$6 WHERE tenant_id=$1 AND workspace_id=$2 AND attempt_id=$3 RETURNING ${attemptCols}`,[s.tenantId,ws,attempt.attempt_id,options.workerId,new Date(at.getTime()+leaseMs),at])).rows[0]!;
  await s.query("UPDATE ontologia.writeback_targets SET state='publishing',error_code=NULL,updated_at=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND type_id=$3",[s.tenantId,ws,target.type_id,at]);
  return {target,attempt,ws};
 }
 /**
  * * The overlay lines, by cursor, straight to the preparation file: the entire table does not pass through the heap. Sequence and lines leave the same query,
  * so they are from the same instant; editing during preparation is for the next attempt. While there is no metadata_digest anything has been published, and
  * repeating the preparation with newer lines is safe; after it the file already exists and the repetition only confirms what is in it.
  */
 function overlayFeed(tenant:string,ws:string,typeId:string){
  const content={through:'0',digest:''},hash=createHash('sha256');
  const feed=(write:(rows:TypedValue[][])=>Promise<void>)=>options.db.withTenant(tenant,async s=>{
   // The wait for the adapter between two lots counts as idle transaction.
   await s.query("SELECT set_config('idle_in_transaction_session_timeout','300s',true)");
   await s.query(`DECLARE overlay_rows NO SCROLL CURSOR FOR SELECT t.edit_sequence::text AS through,e.object_id,e.object_revision,e.edit_sequence,e.operation,e.properties,e.changed_at FROM ontologia.writeback_targets t LEFT JOIN ontologia.writeback_entries e ON e.tenant_id=t.tenant_id AND e.workspace_id=t.workspace_id AND e.type_id=t.type_id WHERE t.tenant_id=$1 AND t.workspace_id=$2 AND t.type_id=$3 ORDER BY e.object_id COLLATE "C"`,[tenant,ws,typeId]);
   let total=0;
   for(;;){
    const {rows}=await s.query<{through:string}&(Entry|{object_id:null})>(`FETCH ${entriesPage} FROM overlay_rows`);
    if(rows[0])content.through=rows[0].through;
    const page=rows.filter((row):row is {through:string}&Entry=>row.object_id!==null).map(row=>rowOf(typeId,row));
    total+=page.length;if(total>maxProjectedRows)throw new OverlayTooLarge();
    for(const row of page)hash.update(JSON.stringify(row)).update('\n');
    await write(page);
    if(rows.length<entriesPage)break;
   }
   content.digest=`sha256:${hash.digest('hex')}`;
  },{subject:service});
  return {feed,content};
 }
 /** He keeps his possession during preparation. Whoever has already lost it does not recover it: the condition is the same as the other writings. */
 async function whileLeased<T>(tenant:string,ws:string,attempt:Attempt,work:()=>Promise<T>):Promise<T>{
  const timer=setInterval(()=>{void options.db.withTenant(tenant,s=>s.query('UPDATE ontologia.writeback_attempts SET lease_until=$6 WHERE tenant_id=$1 AND workspace_id=$2 AND attempt_id=$3 AND fence=$4 AND lease_owner=$5',[tenant,ws,attempt.attempt_id,attempt.fence,options.workerId,new Date(now().getTime()+leaseMs)]),{subject:service}).catch(()=>{});},renewMs);
  try{return await work();}finally{clearInterval(timer);}
 }
 async function process(tenant:string):Promise<boolean>{
  const claimed=await options.db.withTenant(tenant,prepare,{subject:service});if(!claimed)return false;
  const {target,attempt,ws}=claimed,dataset=ref(tenant,ws,target.dataset_id),scope={requestId:`wb-${attempt.attempt_id}`};
  const physicalAttempt=attempt.stage_attempt_id,physicalFence=attempt.stage_fence;if(!physicalAttempt||!physicalFence)throw new Error('writeback_integrity');
  try{
   let metadata=attempt.metadata_digest,content={through:attempt.through_sequence,digest:attempt.payload_digest};
   if(!metadata){
    const source=overlayFeed(tenant,ws,target.type_id);
    const staged=await whileLeased(tenant,ws,attempt,()=>options.stage({operation:'replace_snapshot',dataset,runId:attempt.run_id,attemptId:physicalAttempt,snapshotId:attempt.snapshot_id,expectedSnapshotId:attempt.expected_snapshot_id,schema:writebackSchema,feed:source.feed}));
    if(!staged.ok){
     if(staged.error==='too_large')throw new OverlayTooLarge();
     if(staged.error==='base_mismatch')throw Object.assign(new Error('snapshot_conflict'),{conflict:true});
     throw new Error('writeback_stage');
    }
    metadata=staged.metadataDigest;content=source.content;
   }
   const contentDigest=content.digest;if(!contentDigest)throw new Error('writeback_integrity');
   // Fixed physical identity and digest in own transaction before the physical CAS; an expired leaase cannot fix its stage.
   const persisted=await options.db.withTenant(tenant,async s=>{
    await s.query('SELECT 1 FROM ontologia.writeback_targets WHERE tenant_id=$1 AND workspace_id=$2 AND type_id=$3 FOR UPDATE',[tenant,ws,target.type_id]);
    const current=(await s.query<Attempt>(`SELECT ${attemptCols} FROM ontologia.writeback_attempts WHERE tenant_id=$1 AND workspace_id=$2 AND attempt_id=$3 FOR UPDATE`,[tenant,ws,attempt.attempt_id])).rows[0];
    if(!current||current.fence!==attempt.fence||current.lease_owner!==options.workerId||current.stage_attempt_id!==physicalAttempt||current.stage_fence!==physicalFence||!current.lease_until||current.lease_until<=now())return false;
    if(current.metadata_digest&&current.metadata_digest!==metadata)throw new Error('writeback_integrity');
    await s.query("UPDATE ontologia.writeback_attempts SET metadata_digest=$4,payload_digest=$6,through_sequence=$7,state='staged',updated_at=$5 WHERE tenant_id=$1 AND workspace_id=$2 AND attempt_id=$3",[tenant,ws,attempt.attempt_id,metadata,now(),contentDigest,content.through]);
    return true;
   },{subject:service});
   if(!persisted)return true;
   await options.db.withTenant(tenant,async s=>{
    // Catalog serializes governance before the asset; preserve order also for the overlay destinations.
    await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`policies\n${tenant}\nmetastore`]);
    await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`policies\n${tenant}\n${ws}`]);
    await s.query('SELECT 1 FROM ontologia.writeback_targets WHERE tenant_id=$1 AND workspace_id=$2 AND type_id=$3 FOR UPDATE',[tenant,ws,target.type_id]);
    const locked=(await s.query<Attempt>(`SELECT ${attemptCols} FROM ontologia.writeback_attempts WHERE tenant_id=$1 AND workspace_id=$2 AND attempt_id=$3 FOR UPDATE`,[tenant,ws,attempt.attempt_id])).rows[0];
    if(!locked||locked.fence!==attempt.fence||locked.lease_owner!==options.workerId||!locked.lease_until||locked.lease_until<=now())return;
    if(locked.stage_attempt_id!==physicalAttempt||locked.stage_fence!==physicalFence||locked.metadata_digest!==metadata)return;
    const receipt=await options.catalog.commitSnapshot(s,ident(tenant,ws),{operation:'replace_snapshot',commit:{dataset,expectedSnapshotId:attempt.expected_snapshot_id,newSnapshotId:attempt.snapshot_id,metadataDigest:metadata,runId:attempt.run_id,attemptId:physicalAttempt,fencingToken:Number(physicalFence),idempotencyKey:`wb-${attempt.attempt_id}`,validatedOutputDigest:contentDigest},schema:writebackSchema,format:'iceberg',physicalBinding:ref(tenant,ws,target.dataset_id,'iceberg-binding')},scope);
    if(receipt instanceof Denied)throw new Error('writeback_access');
    // Like, job and pipeline that read the table only know of the new version by this event (DAT-354).
    await emitCommitted(s,{workspace_id:ws,run_id:attempt.run_id,trace_id:attempt.run_id},receipt,attempt.attempt_id);
    await s.query("UPDATE ontologia.writeback_attempts SET state='published',lease_owner=NULL,lease_until=NULL,updated_at=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND attempt_id=$3",[tenant,ws,attempt.attempt_id,now()]);
    await s.query("UPDATE ontologia.writeback_targets SET published_sequence=$4,snapshot=$5::jsonb,state=CASE WHEN edit_sequence>$4::bigint THEN 'pending' ELSE 'published' END,error_code=NULL,updated_at=$6 WHERE tenant_id=$1 AND workspace_id=$2 AND type_id=$3",[tenant,ws,target.type_id,content.through,JSON.stringify(receipt.outputs[0]),now()]);
   },{subject:service});
   return true;
  }catch(error){
   const tooLarge=error instanceof OverlayTooLarge,conflict=!!(error as {conflict?:boolean}).conflict||(error as {code?:string}).code==='snapshot_conflict';
   const code=tooLarge?'too_large':conflict?'snapshot_conflict':'temporary';
   await options.db.withTenant(tenant,async s=>{
    await s.query('SELECT 1 FROM ontologia.writeback_targets WHERE tenant_id=$1 AND workspace_id=$2 AND type_id=$3 FOR UPDATE',[tenant,ws,target.type_id]);
    const held=(await s.query<Attempt>(`SELECT ${attemptCols} FROM ontologia.writeback_attempts WHERE tenant_id=$1 AND workspace_id=$2 AND attempt_id=$3 FOR UPDATE`,[tenant,ws,attempt.attempt_id])).rows[0];
    if(!held||held.fence!==attempt.fence||held.lease_owner!==options.workerId)return;
    await s.query('UPDATE ontologia.writeback_attempts SET state=$4,lease_owner=NULL,lease_until=NULL,updated_at=$5 WHERE tenant_id=$1 AND workspace_id=$2 AND attempt_id=$3',[tenant,ws,attempt.attempt_id,conflict||tooLarge?'failed':held.state,now()]);
    await s.query("UPDATE ontologia.writeback_targets SET state='failed',error_code=$4,updated_at=$5 WHERE tenant_id=$1 AND workspace_id=$2 AND type_id=$3",[tenant,ws,target.type_id,code,now()]);
   },{subject:service});
   log({type:'failed',tenantId:tenant,detail:code});return false;
  }
 }
 return {
  async sweep(){if(options.gate&&!(await options.gate.check()).open)return;for(const tenant of await options.tenants())for(let n=0;n<20;n++){try{if(!await process(tenant))break;}catch{log({type:'failed',tenantId:tenant,detail:'temporary'});break;}}},
  async run(signal:AbortSignal){while(!signal.aborted){await this.sweep();await new Promise<void>(resolve=>{if(signal.aborted){resolve();return;}const done=()=>{clearTimeout(timer);signal.removeEventListener('abort',done);resolve();};const timer=setTimeout(done,interval);signal.addEventListener('abort',done,{once:true});if(signal.aborted)done();});}},
 };
}
