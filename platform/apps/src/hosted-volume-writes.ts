import {createHash,randomUUID} from 'node:crypto';
import {Denied} from '@datacube/catalog';
import {Refusal} from '@datacube/contracts-ts';
import type {Principal,VolumeEntry} from '@datacube/contracts-ts';
import type {Database,TenantSession} from '@datacube/db';
import {lockActiveServiceMembership} from '@datacube/identity';
import type {ResolvedIdentity} from '@datacube/identity';
import {assertVolumePath,maxFileBytes,maxPartBytes,maxParts} from '../../volumes/src/paths.ts';
import type {createVolumesService,PreparedHostedUpload} from '../../volumes/src/index.ts';
import {lockHostedApps} from './hosted-lock.ts';
import type {HostedResourceTarget} from './hosted-resources.ts';

export type HostedVolumeWriteOwner=Pick<ReturnType<typeof createVolumesService>,
  'createUpload'|'getUpload'|'putPart'|'complete'|'abortHostedUpload'|'drainCleanup'|'hasCleanup'|'get'|
  'hostedUploadObjects'|'queueUnreferencedHostedObject'|'directory'|'deleteEntry'>;
type WriteAccess={identity:ResolvedIdentity;volumeId:string};
type UploadState='open'|'cleanup'|'completed';
interface Upload {
  workspace_id:string;app_id:string;deployment_id:string;generation:number;alias:string;subject_id:string;
  volume_id:string;upload_id:string;request_key:string;request_digest:string;size_bytes:number;
  upload_revision:number;part_hashes:string[];coordinator:string;state:UploadState;
  attempt_id:string|null;attempt_part:number|null;attempt_until:Date|null;completed_entry:VolumeEntry|null;
  expired:boolean;idle:boolean;pending:boolean;
}
interface Options {
  db:Database;owner:HostedVolumeWriteOwner;coordinator:string;
  authorize(s:TenantSession,target:HostedResourceTarget,alias:string):Promise<WriteAccess|null>;
  cleanupOpen():Promise<boolean>;
  tenants():Promise<string[]>;
}
export interface HostedVolumeMutation {
  key:string;path:string;revision:number;
}
export interface HostedVolumeBegin extends HostedVolumeMutation {
  sizeBytes:number;contentType?:string;
}

const digest=(value:string|Uint8Array)=>createHash('sha256').update(value).digest('hex');
const conflict=()=>new Refusal(409,'revision_conflict');
const forbidden=()=>new Refusal(403,'forbidden');
const unavailable=()=>new Refusal(503,'dependency_unavailable');
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const table='aplicacoes.hosted_app_volume_uploads';
const flags=`deadline<=clock_timestamp() AS expired,
  heartbeat_at<clock_timestamp()-interval '60 seconds' AS idle,
  COALESCE(attempt_until>clock_timestamp(),false) AS pending`;
const partCount=(size:number)=>Math.max(1,Math.ceil(size/maxPartBytes));
const numberCommitted=(r:Upload)=>Math.min(r.size_bytes,r.part_hashes.length*maxPartBytes);
const uploadInfo=(r:Upload)=>({uploadId:r.upload_id,sizeBytes:r.size_bytes,committedBytes:numberCommitted(r),
  nextPart:r.part_hashes.length+1,entry:r.completed_entry});
const ctx=(key:string,revision:number)=>({requestId:key,key,revision});
function accepted<T>(result:T|Denied):T {
  if(result instanceof Denied)throw forbidden();
  return result;
}

export function createHostedVolumeWrites(o:Options){
  let scan:ReturnType<HostedVolumeWriteOwner['hostedUploadObjects']>|undefined;
  let nextScan=0;
  async function access(s:TenantSession,t:HostedResourceTarget,alias:string,signal:AbortSignal){
    if(signal.aborted)throw unavailable();
    const a=await o.authorize(s,t,alias);
    if(!a||signal.aborted)throw forbidden();
    return a;
  }
  const appScope=(t:HostedResourceTarget)=>[t.tenant,t.workspace,t.app];
  const uploadScope=(s:TenantSession,r:Upload)=>[s.tenantId,r.workspace_id,r.upload_id];
  async function select(s:TenantSession,workspace:string,id:string){
    await lockHostedApps(s,workspace);
    return (await s.query<Upload>(`SELECT *,${flags} FROM ${table}
      WHERE tenant_id=$1 AND workspace_id=$2 AND upload_id=$3 FOR UPDATE`,[s.tenantId,workspace,id])).rows[0];
  }
  function belongs(r:Upload|undefined,t:HostedResourceTarget,alias:string):r is Upload {
    return !!r&&r.app_id===t.app&&r.deployment_id===t.deployment&&r.generation===t.generation&&
      r.alias===alias&&r.coordinator===o.coordinator;
  }
  function matches(r:Upload|undefined,t:HostedResourceTarget,alias:string,a:WriteAccess):r is Upload {
    return belongs(r,t,alias)&&r.volume_id===a.volumeId&&r.subject_id===a.identity.principal.subjectId;
  }
  async function freshMembership(s:TenantSession,a:WriteAccess){
    const p=a.identity.principal;
    if(!await lockActiveServiceMembership(s,p.workspaceId,p.subjectId))throw forbidden();
  }
  async function lockedAccess(s:TenantSession,t:HostedResourceTarget,alias:string,signal:AbortSignal){
    await freshMembership(s,await access(s,t,alias,signal));
    // Membership can stay active while the group that granted WRITE changes.
    return access(s,t,alias,signal);
  }
  async function markCleanup(t:HostedResourceTarget,alias:string,id:string,attempt?:string){
    if(!await o.cleanupOpen())return;
    await o.db.withTenant(t.tenant,async s=>{
      const r=await select(s,t.workspace,id);
      if(!belongs(r,t,alias)||r.state!=='open'||(attempt&&r.attempt_id!==attempt))return;
      await s.query(`UPDATE ${table} SET state='cleanup' WHERE tenant_id=$1 AND workspace_id=$2 AND upload_id=$3`,uploadScope(s,r));
    });
  }
  // A client timeout cannot fence a server that completes PUT after the first DELETE.
  // Only the owner's isolated key family is scanned, with the same locks as publication.
  async function sweep(){
    scan??=o.owner.hostedUploadObjects();
    try{
      for(let n=0;n<16&&await o.cleanupOpen();n++){
        const item=await scan.next();
        if(item.done){scan=undefined;nextScan=Date.now()+30_000;return;}
        const object=item.value;
        const queued=await o.db.withTenant(object.tenant,async s=>{
          const r=await select(s,object.workspace,object.uploadId);
          if(!await o.cleanupOpen()||(r?.volume_id===object.volumeId&&r.attempt_id===object.attempt))return false;
          return o.owner.queueUnreferencedHostedObject(s,object.key);
        });
        if(queued&&await o.cleanupOpen()){
          await o.db.withTenant(object.tenant,s=>o.owner.drainCleanup(s,object.workspace,object.volumeId,o.cleanupOpen));
        }
      }
    }catch(error){
      scan=undefined;nextScan=Date.now()+30_000;
      throw error;
    }
  }

  // The first transaction commits the physical key before the second can send any bytes.
  async function publish(t:HostedResourceTarget,alias:string,id:string,part:number|null,bytes:Uint8Array|null,signal:AbortSignal){
    const attempt=randomUUID();
    const sha256=bytes?digest(bytes):null;
    const replay=await o.db.withTenant(t.tenant,async s=>{
      const a=await access(s,t,alias,signal),r=await select(s,t.workspace,id);
      if(!matches(r,t,alias,a)||r.expired)throw forbidden();
      if(part===null&&r.completed_entry)return r.completed_entry;
      if(r.state!=='open'||r.attempt_id||r.idle)throw conflict();
      if(part!==null&&part<=r.part_hashes.length){
        if(r.part_hashes[part-1]!==sha256)throw conflict();
        return uploadInfo(r);
      }
      const count=partCount(r.size_bytes);
      if(part===null?r.part_hashes.length!==count:part!==r.part_hashes.length+1||part>count||
        bytes!.byteLength!==Math.min(maxPartBytes,r.size_bytes-numberCommitted(r)))throw conflict();
      await s.query(`UPDATE ${table} SET attempt_id=$4,attempt_part=$5,attempt_until=clock_timestamp()+interval '45 seconds',
        heartbeat_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND upload_id=$3`,[...uploadScope(s,r),attempt,part]);
      return null;
    });
    if(replay!==null)return replay;
    try{
      return await o.db.withTenant(t.tenant,async s=>{
        const a=await access(s,t,alias,signal),r=await select(s,t.workspace,id);
        if(!matches(r,t,alias,a)||r.state!=='open'||r.attempt_id!==attempt||!r.pending||r.expired)throw conflict();
        const deadline=Math.min(Date.now()+28_000,r.attempt_until!.getTime()-10_000);
        if(deadline<=Date.now())throw unavailable();
        const prepared:PreparedHostedUpload={id:attempt,part,deadline,authorizePublication:async()=>{
          if(signal.aborted||Date.now()>=deadline)return false;
          await freshMembership(s,a);
          const current=await o.authorize(s,t,alias);
          return !!current&&matches(r,t,alias,current)&&!signal.aborted&&Date.now()<deadline;
        }};
        const mutation=ctx(attempt,r.upload_revision);
        const scope=uploadScope(s,r);
        if(part===null){
          const parts=r.part_hashes.map((hash,index)=>({partNumber:index+1,sha256:hash}));
          const entry=accepted(await o.owner.complete(s,a.identity,r.volume_id,id,{parts},mutation,prepared));
          await s.query(`UPDATE ${table} SET state='cleanup',completed_entry=$4,attempt_id=NULL,attempt_part=NULL,attempt_until=NULL
            WHERE tenant_id=$1 AND workspace_id=$2 AND upload_id=$3`,[...scope,JSON.stringify(entry)]);
          return entry;
        }
        const value=accepted(await o.owner.putPart(s,a.identity,r.volume_id,id,part,bytes!,mutation,prepared));
        const saved=(await s.query<Upload>(`UPDATE ${table} SET part_hashes=array_append(part_hashes,$4),upload_revision=$5,
          attempt_id=NULL,attempt_part=NULL,attempt_until=NULL,heartbeat_at=clock_timestamp()
          WHERE tenant_id=$1 AND workspace_id=$2 AND upload_id=$3 RETURNING *`,[...scope,sha256,value.revision])).rows[0]!;
        return uploadInfo(saved);
      });
    }catch(error){
      // On rollback or uncertain commit, the scanner still has the durable attempt.
      await markCleanup(t,alias,id,attempt).catch(()=>{});
      throw error;
    }
  }

  return {
    async stat(t:HostedResourceTarget,alias:string,signal:AbortSignal){
      return o.db.withTenant(t.tenant,async s=>{
        const a=await access(s,t,alias,signal);
        const volume=accepted(await o.owner.get(s,a.identity,a.volumeId,{requestId:'app-volume-stat'}));
        return {revision:volume.revision};
      });
    },
    async mutateEntry(t:HostedResourceTarget,alias:string,input:HostedVolumeMutation,operation:'mkdir'|'delete',signal:AbortSignal){
      const path=assertVolumePath(input.path);
      if(!uuid.test(input.key)||!Number.isSafeInteger(input.revision)||input.revision<1)throw new Refusal(400,'invalid_schema');
      return o.db.withTenant(t.tenant,async s=>{
        const a=await lockedAccess(s,t,alias,signal);
        if(signal.aborted||!await o.cleanupOpen())throw unavailable();
        const mutation=ctx(input.key,input.revision);
        const result=operation==='mkdir'?await o.owner.directory(s,a.identity,a.volumeId,{path},mutation):
          await o.owner.deleteEntry(s,a.identity,a.volumeId,path,mutation);
        if(signal.aborted||!await o.cleanupOpen())throw unavailable();
        return accepted(result);
      });
    },
    async begin(t:HostedResourceTarget,alias:string,input:HostedVolumeBegin,signal:AbortSignal){
      const {key,sizeBytes,contentType,revision}=input;
      const path=assertVolumePath(input.path);
      if(!uuid.test(key)||!Number.isSafeInteger(sizeBytes)||sizeBytes<0||sizeBytes>maxFileBytes||
        !Number.isSafeInteger(revision)||revision<1)throw new Refusal(400,'invalid_schema');
      const requestDigest='sha256:'+digest(JSON.stringify([t.deployment,t.generation,alias,path,sizeBytes,contentType??null,revision]));
      return o.db.withTenant(t.tenant,async s=>{
        const a=await lockedAccess(s,t,alias,signal);
        const prior=(await s.query<Upload>(`SELECT *,${flags} FROM ${table}
          WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3 AND request_key=$4 FOR UPDATE`,[...appScope(t),key])).rows[0];
        if(prior){
          if(!matches(prior,t,alias,a)||prior.request_digest!==requestDigest||prior.expired||
            (prior.state!=='open'&&!prior.completed_entry)||prior.idle&&!prior.completed_entry)throw conflict();
          if(prior.state==='open')await s.query(`UPDATE ${table} SET heartbeat_at=clock_timestamp()
            WHERE tenant_id=$1 AND workspace_id=$2 AND upload_id=$3`,uploadScope(s,prior));
          return uploadInfo(prior);
        }
        const used=(await s.query<{total:number;mine:boolean}>(`SELECT count(*)::int AS total,COALESCE(bool_or(workspace_id=$2 AND app_id=$3),false) AS mine
          FROM ${table} WHERE tenant_id=$1 AND state<>'completed'`,appScope(t))).rows[0]!;
        if(used.mine)throw conflict();
        if(used.total>=8)throw new Refusal(422,'quota_exceeded');
        if(signal.aborted)throw unavailable();
        const upload=accepted(await o.owner.createUpload(s,a.identity,a.volumeId,
          {path,sizeBytes,...(contentType===undefined?{}:{contentType})},ctx(key,revision)));
        const current=accepted(await o.owner.getUpload(s,a.identity,a.volumeId,upload.ref.id,{requestId:key}));
        if(current.state!=='open'||current.revision!==upload.revision)throw conflict();
        const saved=(await s.query<Upload>(`INSERT INTO ${table}
          (tenant_id,workspace_id,app_id,deployment_id,generation,alias,subject_id,volume_id,upload_id,request_key,request_digest,
            size_bytes,upload_revision,coordinator,deadline)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,clock_timestamp()+interval '5 minutes') RETURNING *`,
        [...appScope(t),t.deployment,t.generation,alias,a.identity.principal.subjectId,a.volumeId,upload.ref.id,key,requestDigest,
          sizeBytes,upload.revision,o.coordinator])).rows[0]!;
        return uploadInfo(saved);
      });
    },
    async heartbeat(t:HostedResourceTarget,alias:string,id:string,signal:AbortSignal){
      await o.db.withTenant(t.tenant,async s=>{
        const a=await access(s,t,alias,signal),r=await select(s,t.workspace,id);
        if(!matches(r,t,alias,a)||r.state!=='open'||r.expired||r.idle||signal.aborted)throw conflict();
        await s.query(`UPDATE ${table} SET heartbeat_at=clock_timestamp()
          WHERE tenant_id=$1 AND workspace_id=$2 AND upload_id=$3`,uploadScope(s,r));
      });
    },
    part(t:HostedResourceTarget,alias:string,id:string,part:number,bytes:Uint8Array,signal:AbortSignal){
      if(!Number.isInteger(part)||part<1||part>maxParts||bytes.byteLength>maxPartBytes)throw new Refusal(400,'invalid_schema');
      return publish(t,alias,id,part,bytes,signal);
    },
    complete(t:HostedResourceTarget,alias:string,id:string,signal:AbortSignal){
      return publish(t,alias,id,null,null,signal);
    },
    abort(t:HostedResourceTarget,alias:string,id:string){
      return markCleanup(t,alias,id);
    },
    sweep,
    async reconcile(force=false){
      if(!await o.cleanupOpen())return;
      for(const tenant of await o.tenants()){
        const rows=(await o.db.withTenant(tenant,s=>s.query<Pick<Upload,'workspace_id'|'upload_id'>>(`
          SELECT workspace_id,upload_id FROM ${table} WHERE tenant_id=$1 AND
          (state='cleanup' OR deadline<=clock_timestamp() OR (state='open' AND
            (heartbeat_at<clock_timestamp()-interval '60 seconds' OR ($2::boolean AND coordinator=$3))))
          AND (attempt_until IS NULL OR attempt_until<=clock_timestamp()) ORDER BY deadline,upload_id LIMIT 32`,
        [tenant,force,o.coordinator]))).rows;
        for(const row of rows){
          const staged=await o.db.withTenant(tenant,async s=>{
            const r=await select(s,row.workspace_id,row.upload_id);
            if(!r||r.pending||!await o.cleanupOpen())return null;
            const scope=uploadScope(s,r);
            if(r.state==='completed'){
              if(r.expired)await s.query(`DELETE FROM ${table} WHERE tenant_id=$1 AND workspace_id=$2 AND upload_id=$3`,scope);
              return null;
            }
            if(r.state==='open'&&!r.expired&&!r.idle&&!(force&&r.coordinator===o.coordinator))return null;
            const actor:Principal={tenantId:tenant,workspaceId:r.workspace_id,subjectId:r.subject_id,subjectKind:'service',
              groups:[],purpose:'service',sessionExpiresAt:new Date(Date.now()+30_000).toISOString()};
            const attempt=r.attempt_id?{id:r.attempt_id,part:r.attempt_part}:null;
            if(!await o.owner.abortHostedUpload(s,actor,r.volume_id,r.upload_id,attempt,{requestId:r.request_key}))return null;
            await s.query(`UPDATE ${table} SET state='cleanup',attempt_id=NULL,attempt_part=NULL,attempt_until=NULL
              WHERE tenant_id=$1 AND workspace_id=$2 AND upload_id=$3`,scope);
            return r;
          });
          if(!staged||!await o.cleanupOpen())continue;
          await o.db.withTenant(tenant,s=>o.owner.drainCleanup(s,staged.workspace_id,staged.volume_id,o.cleanupOpen));
          await o.db.withTenant(tenant,async s=>{
            const r=await select(s,staged.workspace_id,staged.upload_id);
            if(!r||r.state!=='cleanup'||!await o.cleanupOpen()||await o.owner.hasCleanup(s,r.workspace_id,r.volume_id))return;
            const scope=uploadScope(s,r);
            if(r.completed_entry&&!r.expired)await s.query(`UPDATE ${table} SET state='completed' WHERE tenant_id=$1 AND workspace_id=$2 AND upload_id=$3`,scope);
            else await s.query(`DELETE FROM ${table} WHERE tenant_id=$1 AND workspace_id=$2 AND upload_id=$3`,scope);
          });
        }
      }
      if(!force&&Date.now()>=nextScan)await sweep();
    },
  };
}
