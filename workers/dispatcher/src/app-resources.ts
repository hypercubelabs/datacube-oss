// Private Border of the Apps Supervisor. The context comes from Dispatcher Instance;
// the App code only chooses an alias granted and a query, never identidade/URL.
// The domain port must still revalidate link, generation and SP in the same transaction of the operation.
import {HostedResourceError,type HostedAppEnvironment,type HostedSecretVersion} from '../../../platform/apps/src/hosted-resources.ts';
import {createAppVolumeReaders,volumeRequestOf,type AppVolumePort} from './app-volume-reader.ts';
import {createAppVolumeWriters,volumeWriteRequestOf,type AppVolumeWritePort} from './app-volume-writer.ts';
import {Refusal} from '../../../platform/contracts-ts/src/index.ts';
export const RESOURCE_REQUEST=32,RESOURCE_REPLY=33,RESOURCE_CANCEL=34;
const MAX_BYTES=65536,MAX_PENDING=32,MAX_PER_APP=8;
const alias=/^[a-z][a-z0-9-]{0,62}$/;
export interface AppResourceTarget {tenant:string;workspace:string;app:string;deployment:string;generation:number}
export interface AppSqlRequest {operation:'sql.query';resource:string;sql:string;context?:{catalog?:string;schema?:string}}
export interface AppSqlResult {columns:Array<{name:string;type:string}>;rows:Array<Array<string|number|boolean|null>>;truncated:boolean}
export interface AppResourcesPort {
 readonly secretResources?:boolean;
 validate?(target:Readonly<AppResourceTarget>,captures?:readonly HostedSecretVersion[]):Promise<boolean>;
 authorize(target:Readonly<AppResourceTarget>,resource:string,signal:AbortSignal):Promise<boolean>;
 query(target:Readonly<AppResourceTarget>,request:AppSqlRequest,signal:AbortSignal):Promise<AppSqlResult>;
 environment?(target:Readonly<AppResourceTarget>,refs:Record<string,string>):Promise<HostedAppEnvironment>;
 volume?:AppVolumePort;
 volumeWrites?:AppVolumeWritePort;
 allowVolumeWrite?(target:Readonly<AppResourceTarget>,signal:AbortSignal):Promise<boolean>;
 reconcile?():Promise<void>;
 close?():Promise<void>;
}
type ErrorCode='invalid_request'|'quota_exceeded'|'forbidden'|'unavailable'|'timeout'|'result_too_large'|'conflict'|'not_found'|'compute_suspended'|'query_failed';
const object=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&Object.getPrototypeOf(v)===Object.prototype;
function requestOf(bytes:Buffer):AppSqlRequest|ReturnType<typeof volumeRequestOf>|{operation:'volume.write';request:NonNullable<ReturnType<typeof volumeWriteRequestOf>>} {
 if(bytes.length>MAX_BYTES)return null;
 try{
  const r:unknown=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
  if(!object(r)||typeof r.resource!=='string'||!alias.test(r.resource))return null;
  if(r.operation!=='sql.query'){
   const request=volumeWriteRequestOf(r);
   return request?{operation:'volume.write',request}:volumeRequestOf(r);
  }
  if(Object.keys(r).some(k=>!['operation','resource','sql','context'].includes(k))||typeof r.sql!=='string'||!r.sql.trim()||r.sql.length>16384||r.sql.includes('\0'))return null;
  if(r.context!==undefined&&(!object(r.context)||Object.keys(r.context).some(k=>!['catalog','schema'].includes(k))||Object.values(r.context).some(v=>typeof v!=='string'||!v.length||v.length>128||v.includes('\0'))))return null;
  return r as unknown as AppSqlRequest;
 }catch{return null;}
}
function resultOf(value:unknown):Buffer|null {
 if(!object(value)||Object.keys(value).some(k=>!['columns','rows','truncated'].includes(k))||!Array.isArray(value.columns)||value.columns.length>256||!Array.isArray(value.rows)||value.rows.length>1000||typeof value.truncated!=='boolean')return null;
 const columns=value.columns;
 if(columns.some(c=>!object(c)||Object.keys(c).length!==2||typeof c.name!=='string'||c.name.length>256||typeof c.type!=='string'||c.type.length>128))return null;
 let size=Buffer.byteLength(JSON.stringify({ok:true,value:{columns,rows:[],truncated:value.truncated}}));
 for(const row of value.rows){
  if(!Array.isArray(row)||row.length!==columns.length)return null;
  size+=3;
  for(const cell of row){
   if(cell!==null&&typeof cell!=='boolean'&&!(typeof cell==='number'&&Number.isFinite(cell))&&!(typeof cell==='string'&&cell.length<=32768))return null;
   size+=Buffer.byteLength(JSON.stringify(cell))+1;if(size>MAX_BYTES)return null;
  }
 }
 const bytes=Buffer.from(JSON.stringify({ok:true,value}));return bytes.length<=MAX_BYTES?bytes:null;
}
/** Slots include aborted work that hasn't finished: timeout/Stop don't release quota in advance. */
export function createAppResourceRequests(port:AppResourcesPort,{timeoutMs=30000}:{timeoutMs?:number}={}){
 if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>30000)throw Error('invalid_resource_deadline');
 let count=0,ending=false;
 const volumeReaders=port.volume?createAppVolumeReaders(port.volume):null;
 const volumeWriters=port.volumeWrites?createAppVolumeWriters(port.volumeWrites):null;
 const owners=new Map<string,number>(),sessions=new Set<{close():void}>();
 return {
  pending:()=>count,
  close(){ending=true;for(const session of [...sessions])session.close();},
  attach(input:AppResourceTarget,send:(id:number,payload:Buffer)=>void,alive:()=>boolean){
   if(ending)throw Error('resource_queue_closed');
   const target=Object.freeze({...input}),owner=[target.tenant,target.workspace,target.app].join('\0');
   const volume=volumeReaders?.attach(target,alive);
   const writer=volumeWriters?.attach(target,alive);
   const jobs=new Map<number,{abort:AbortController;timer:ReturnType<typeof setTimeout>|null;answered:boolean}>();
   let closed=false;
   const emit=(id:number,bytes:Buffer)=>{if(!closed&&alive())try{send(id,bytes);}catch{/* Shuttle does not reveal internal error */}};
   const fail=(id:number,code:ErrorCode)=>emit(id,Buffer.from(JSON.stringify({ok:false,code})));
   function cancel(id:number){const job=jobs.get(id);if(!job)return;job.answered=true;if(job.timer)clearTimeout(job.timer);job.abort.abort();}
   const session={
    cancel,
    close(){if(closed)return;closed=true;sessions.delete(session);volume?.close();for(const id of jobs.keys())cancel(id);writer?.close();},
    request(id:number,payload:Buffer){
     if(closed||!alive()||!Number.isSafeInteger(id)||id<1||id>0xffffffff||jobs.has(id))return;
     const request=requestOf(payload);if(!request){fail(id,'invalid_request');return;}
     if(count>=MAX_PENDING||(owners.get(owner)??0)>=MAX_PER_APP){fail(id,'quota_exceeded');return;}
     count++;owners.set(owner,(owners.get(owner)??0)+1);
     const job={abort:new AbortController(),timer:null as ReturnType<typeof setTimeout>|null,answered:false};jobs.set(id,job);
     const finish=(bytes:Buffer)=>{if(job.answered||closed||!alive())return;job.answered=true;emit(id,bytes);};
     const error=(code:ErrorCode,message?:string)=>finish(Buffer.from(JSON.stringify(message?{ok:false,code,message}:{ok:false,code})));
     job.timer=setTimeout(()=>{error('timeout');job.abort.abort();},timeoutMs);job.timer.unref();
     void (async()=>{
      const signal=job.abort.signal;
      if(request.operation!=='sql.query'){
       if(request.operation==='volume.write'&&request.request.operation!=='volume.abort'&&port.allowVolumeWrite&&
         !await port.allowVolumeWrite(target,signal)){error('forbidden');return;}
       const reply=request.operation==='volume.write'?await writer?.request(request.request,signal):await volume?.request(request,signal);
       if(!reply){error('forbidden');return;}
       if(signal.aborted||closed||!alive())return;
       const bytes=Buffer.from(JSON.stringify(reply));
       if(bytes.length<=MAX_BYTES)finish(bytes);else error('result_too_large');
       return;
      }
      if(!await port.authorize(target,request.resource,signal)){error('forbidden');return;}
      if(signal.aborted||closed||!alive())return;
      const value=await port.query(target,request,signal);
      if(signal.aborted||closed||!alive())return;
      // Repeal during the consultation also cuts the delivery of an already calculated result.
      if(!await port.authorize(target,request.resource,signal)){error('forbidden');return;}
      if(signal.aborted||closed||!alive())return;
      const bytes=resultOf(value);if(bytes)finish(bytes);else error('result_too_large');
     })().catch((cause:unknown)=>{
      if(request.operation==='sql.query'&&cause instanceof HostedResourceError&&cause.code!=='unavailable'){error(cause.code,cause.code==='query_failed'?cause.message.slice(0,500):undefined);return;}
      if(request.operation==='volume.write'&&cause instanceof Refusal){
       if(cause.status===403||cause.status===404){error('forbidden');return;}
       if(cause.status===409){error('conflict');return;}
       if(cause.status===400){error('invalid_request');return;}
       if(cause.code==='quota_exceeded'){error('quota_exceeded');return;}
      }
      error('unavailable');
     }).finally(()=>{
      if(job.timer)clearTimeout(job.timer);jobs.delete(id);count--;
      const left=(owners.get(owner)??1)-1;if(left)owners.set(owner,left);else owners.delete(owner);
     });
    },
   };
   sessions.add(session);return session;
  },
 };
}
