import {createHash} from 'node:crypto';
import type {createHostedVolumeWrites,HostedVolumeBegin,HostedVolumeMutation} from '../../../platform/apps/src/hosted-volume-writes.ts';
import {assertVolumePath,maxFileBytes,maxPartBytes} from '../../../platform/volumes/src/paths.ts';
import type {AppResourceTarget} from './app-resources.ts';

export type AppVolumeWritePort=Omit<ReturnType<typeof createHostedVolumeWrites>,'reconcile'|'sweep'>;
const MAX_WRITERS=2,CHUNK_BYTES=32*1024,IDLE_MS=45_000,HEARTBEAT_MS=15_000;
const uuid='[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}';
const keyPattern=new RegExp('^'+uuid+'$'),uploadPattern=new RegExp('^upl-'+uuid+'$');
const base64=/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
type WriteRequest =
  | {operation:'volume.stat';resource:string}
  | ({operation:'volume.mkdir';resource:string}&HostedVolumeMutation)
  | ({operation:'volume.delete';resource:string}&HostedVolumeMutation)
  | ({operation:'volume.begin';resource:string}&HostedVolumeBegin)
  | {operation:'volume.chunk';resource:string;uploadId:string;offset:number;bytes:string}
  | {operation:'volume.complete'|'volume.abort';resource:string;uploadId:string};
const integer=(n:unknown,min:number,max:number)=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=min&&n<=max;

export function volumeWriteRequestOf(r:Record<string,unknown>):WriteRequest|null {
  const keys=Object.keys(r);
  switch(r.operation){
    case 'volume.stat':
      return keys.length===2?r as WriteRequest:null;
    case 'volume.mkdir':
    case 'volume.delete':
      if(keys.length!==5||typeof r.key!=='string'||!keyPattern.test(r.key)||!integer(r.revision,1,Number.MAX_SAFE_INTEGER))return null;
      assertVolumePath(r.path);
      return r as WriteRequest;
    case 'volume.begin':
      if(keys.some(k=>!['operation','resource','key','path','sizeBytes','contentType','revision'].includes(k))||
        typeof r.key!=='string'||!keyPattern.test(r.key)||!integer(r.sizeBytes,0,maxFileBytes)||!integer(r.revision,1,Number.MAX_SAFE_INTEGER)||
        (r.contentType!==undefined&&(typeof r.contentType!=='string'||r.contentType.length>255)))return null;
      assertVolumePath(r.path);
      return r as WriteRequest;
    case 'volume.chunk':
      return keys.length===5&&typeof r.uploadId==='string'&&uploadPattern.test(r.uploadId)&&integer(r.offset,0,maxFileBytes)&&
        typeof r.bytes==='string'&&r.bytes.length>0&&r.bytes.length<=Math.ceil(CHUNK_BYTES/3)*4&&base64.test(r.bytes)?r as WriteRequest:null;
    case 'volume.complete':
    case 'volume.abort':
      return keys.length===3&&typeof r.uploadId==='string'&&uploadPattern.test(r.uploadId)?r as WriteRequest:null;
    default:return null;
  }
}

interface Lease {
  uploadId:string;alias:string;sizeBytes:number;received:number;committed:number;nextPart:number;
  buffer:Buffer;heartbeatAt:number;timer?:ReturnType<typeof setTimeout>;
  last?:{offset:number;digest:string};
}
const ok=(value:unknown)=>({ok:true as const,value});
const error=(code:'forbidden'|'unavailable'|'quota_exceeded'|'invalid_request'|'conflict')=>({ok:false as const,code});

export function createAppVolumeWriters(port:AppVolumeWritePort){
  const owners=new Set<string>();
  return {
    attach(target:Readonly<AppResourceTarget>,alive:()=>boolean){
      const owner=JSON.stringify([target.tenant,target.workspace,target.app]);
      let lease:Lease|null=null,closed=false,busy=false,expired=false;
      const allowed=(signal:AbortSignal)=>!closed&&!expired&&!signal.aborted&&alive();
      function release(abort:boolean){
        if(!lease)return;
        const current=lease;
        lease=null;
        clearTimeout(current.timer);
        current.buffer.fill(0);
        owners.delete(owner);
        if(abort)void port.abort(target,current.alias,current.uploadId).catch(()=>{});
      }
      function renew(current:Lease){
        clearTimeout(current.timer);
        current.timer=setTimeout(()=>{
          expired=true;
          if(!busy)release(true);
        },IDLE_MS);
        current.timer.unref();
      }
      return {
        close(){closed=true;if(!busy)release(true);},
        async request(request:WriteRequest,signal:AbortSignal){
          const alias=request.resource;
          if(closed||signal.aborted||!alive())return error('forbidden');
          if(request.operation==='volume.stat')return ok(await port.stat(target,alias,signal));
          if(busy)return error('conflict');
          expired=false;
          busy=true;
          try{
            if(request.operation==='volume.mkdir'||request.operation==='volume.delete'){
              if(lease)return error('conflict');
              return ok(await port.mutateEntry(target,alias,request,request.operation==='volume.mkdir'?'mkdir':'delete',signal));
            }
            if(request.operation==='volume.begin'){
              const current=lease;
              if(!current&&(owners.size>=MAX_WRITERS||owners.has(owner)))return error('quota_exceeded');
              if(current&&current.alias!==alias)return error('conflict');
              owners.add(owner);
              try{
                const result=await port.begin(target,alias,request,signal);
                if(result.entry)return ok(result);
                if(!allowed(signal)){
                  await port.abort(target,alias,result.uploadId);
                  return error('forbidden');
                }
                if(current&&current.uploadId!==result.uploadId)return error('conflict');
                lease=current??{...result,alias,received:result.committedBytes,committed:result.committedBytes,buffer:Buffer.alloc(maxPartBytes),heartbeatAt:Date.now()};
                lease.heartbeatAt=Date.now();
                renew(lease);
                return ok({...result,nextOffset:lease.received});
              }finally{if(!lease)owners.delete(owner);}
            }
            const current=lease;
            if(current&&(current.uploadId!==request.uploadId||current.alias!==alias))return error('forbidden');
            if(current)renew(current);
            if(request.operation==='volume.abort'){
              await port.abort(target,alias,request.uploadId);
              release(false);
              return ok({aborted:true});
            }
            if(request.operation==='volume.complete'){
              if(current&&current.received!==current.sizeBytes)return error('conflict');
              if(current?.sizeBytes===0&&current.nextPart===1){
                await port.part(target,alias,current.uploadId,1,current.buffer.subarray(0,0),signal);
                current.nextPart=2;
              }
              const entry=await port.complete(target,alias,request.uploadId,signal);
              release(false);
              return ok(entry);
            }
            if(!current||request.operation!=='volume.chunk')return error('forbidden');
            const bytes=Buffer.from(request.bytes,'base64');
            try{
              if(bytes.length>CHUNK_BYTES||bytes.toString('base64')!==request.bytes)return error('invalid_request');
              const digest=createHash('sha256').update(bytes).digest('hex');
              if(Date.now()-current.heartbeatAt>=HEARTBEAT_MS){
                await port.heartbeat(target,alias,current.uploadId,signal);
                current.heartbeatAt=Date.now();
              }
              if(current.last?.offset===request.offset){
                if(current.last.digest!==digest)return error('conflict');
                renew(current);
                return ok({nextOffset:current.received});
              }
              const buffered=current.received-current.committed;
              const remaining=Math.min(maxPartBytes-buffered,current.sizeBytes-current.received);
              if(request.offset!==current.received||bytes.length>remaining)return error('conflict');
              bytes.copy(current.buffer,buffered);
              const next=current.received+bytes.length,total=buffered+bytes.length;
              if(total===maxPartBytes||next===current.sizeBytes){
                await port.part(target,alias,current.uploadId,current.nextPart,current.buffer.subarray(0,total),signal);
                current.nextPart++;
                current.committed=next;
                current.heartbeatAt=Date.now();
                current.buffer.fill(0);
              }
              current.received=next;
              current.last={offset:request.offset,digest};
              renew(current);
              return ok({nextOffset:next});
            }finally{bytes.fill(0);}
          }finally{
            busy=false;
            if(closed||expired||!alive())release(true);
          }
        },
      };
    },
  };
}
