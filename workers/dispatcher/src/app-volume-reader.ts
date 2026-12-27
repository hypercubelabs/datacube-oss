import {randomUUID} from 'node:crypto';
import type {VolumeEntryPage} from '../../../platform/contracts-ts/src/index.ts';
import type {HostedVolumeFile,HostedVolumeFileCapture} from '../../../platform/apps/src/hosted-resources.ts';
import {assertVolumePath,maxFileBytes} from '../../../platform/volumes/src/paths.ts';
import type {AppResourceTarget} from './app-resources.ts';

const MAX_READERS=2;
const CHUNK_BYTES=32*1024;
const READER_TTL=120000;
const handleId=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
type VolumeRequest =
 | {operation:'volume.list';resource:string;path:string;limit?:number;cursor?:string}
 | {operation:'volume.open';resource:string;path:string}
 | {operation:'volume.read';resource:string;handle:string;offset:number}
 | {operation:'volume.close';resource:string;handle:string};
type VolumeValue=VolumeEntryPage|{handle:string;sizeBytes:number;sha256:string;contentType:string}|{bytes:string;nextOffset:number|null}|{closed:true};
type VolumeReply={ok:true;value:VolumeValue}|{ok:false;code:'invalid_request'|'quota_exceeded'|'forbidden'|'unavailable'};
export interface AppVolumePort {
 authorize(target:Readonly<AppResourceTarget>,alias:string,signal:AbortSignal,capture?:HostedVolumeFileCapture):Promise<boolean>;
 list(target:Readonly<AppResourceTarget>,alias:string,path:string,query:{limit:number;cursor?:string},signal:AbortSignal):Promise<VolumeEntryPage>;
 read(target:Readonly<AppResourceTarget>,alias:string,path:string,signal:AbortSignal):Promise<HostedVolumeFile>;
}

export function volumeRequestOf(r:Record<string,unknown>):VolumeRequest|null{
 const keys=Object.keys(r);
 if(typeof r.resource!=='string')return null;
 switch(r.operation){
  case 'volume.list':
   if(keys.some(k=>!['operation','resource','path','limit','cursor'].includes(k)))return null;
   if(r.path!=='')assertVolumePath(r.path);
   if(r.limit!==undefined&&(typeof r.limit!=='number'||!Number.isSafeInteger(r.limit)||r.limit<1||r.limit>20))return null;
   if(r.cursor!==undefined&&(typeof r.cursor!=='string'||!r.cursor.length||r.cursor.length>2048))return null;
   return r as VolumeRequest;
  case 'volume.open':
   if(keys.length!==3)return null;
   assertVolumePath(r.path);
   return r as VolumeRequest;
  case 'volume.read':
   if(keys.length!==4||typeof r.handle!=='string'||!handleId.test(r.handle)||typeof r.offset!=='number'||!Number.isSafeInteger(r.offset)||r.offset<0||r.offset>maxFileBytes)return null;
   return r as VolumeRequest;
  case 'volume.close':
   return keys.length===3&&typeof r.handle==='string'&&handleId.test(r.handle)?r as VolumeRequest:null;
  default:return null;
 }
}

/** Read the physical object once. Memory belongs to Instance and has quotas even during S3. */
export function createAppVolumeReaders(port:AppVolumePort){
 let reserved=0;
 const owners=new Set<string>();
 return {
  attach(target:Readonly<AppResourceTarget>,alive:()=>boolean){
   const owner=JSON.stringify([target.tenant,target.workspace,target.app]);
   let reader:{id:string;alias:string;file:HostedVolumeFile;timer:ReturnType<typeof setTimeout>}|null=null;
   let closed=false;
   const allowed=(signal:AbortSignal)=>!closed&&!signal.aborted&&alive();
   const releaseSlot=()=>{reserved--;owners.delete(owner);};
   function release(){
    if(!reader)return;
    clearTimeout(reader.timer);reader.file.bytes.fill(0);reader=null;
    releaseSlot();
   }
   const ok=(value:VolumeValue):VolumeReply=>({ok:true,value});
   const error=(code:Extract<VolumeReply,{ok:false}>['code']):VolumeReply=>({ok:false,code});
   return {
    close(){closed=true;release();},
    async request(request:VolumeRequest,signal:AbortSignal):Promise<VolumeReply>{
     if(!allowed(signal))return error('forbidden');
     const {resource}=request;
     switch(request.operation){
      case 'volume.close':
       if(reader?.id===request.handle&&reader.alias===resource)release();
       return ok({closed:true});
      case 'volume.read':{
       const lease=reader;
       if(lease?.id!==request.handle||lease.alias!==resource)return error('forbidden');
       if(request.offset>lease.file.bytes.byteLength)return error('invalid_request');
       if(!await port.authorize(target,resource,signal,lease.file.capture)||!allowed(signal)||reader!==lease){
        if(reader===lease)release();
        return error('forbidden');
       }
       const end=Math.min(request.offset+CHUNK_BYTES,lease.file.bytes.byteLength);
       const bytes=Buffer.from(lease.file.bytes.buffer,lease.file.bytes.byteOffset+request.offset,end-request.offset).toString('base64');
       return ok({bytes,nextOffset:end===lease.file.bytes.byteLength?null:end});
      }
      case 'volume.list':{
       if(!await port.authorize(target,resource,signal)||!allowed(signal))return error('forbidden');
       const page=await port.list(target,resource,request.path,{limit:request.limit??20,...(request.cursor?{cursor:request.cursor}:{})},signal);
       return await port.authorize(target,resource,signal)&&allowed(signal)?ok(page):error('forbidden');
      }
      case 'volume.open':{
       if(!await port.authorize(target,resource,signal)||!allowed(signal))return error('forbidden');
       if(reserved>=MAX_READERS||owners.has(owner))return error('quota_exceeded');
       owners.add(owner);reserved++;
       let file:HostedVolumeFile|undefined;
       try{
        file=await port.read(target,resource,request.path,signal);
        if(file.bytes.byteLength>maxFileBytes)return error('unavailable');
        if(!await port.authorize(target,resource,signal,file.capture)||!allowed(signal))return error('forbidden');
        const id=randomUUID(),timer=setTimeout(release,READER_TTL);timer.unref();
        reader={id,alias:resource,file,timer};
        return ok({handle:id,sizeBytes:file.bytes.byteLength,sha256:file.sha256,contentType:file.contentType});
       }finally{if(!reader||reader.file!==file){file?.bytes.fill(0);releaseSlot();}}
      }
     }
    },
   };
  },
 };
}
