// CON-06 (consumer): THE ONLY network output on the OpenSharing consumer side. Two arbitrary host destinations: the provider endpoint
// (profile) and presigned URLs of the files (any host). Same discipline of router barrier (#790): policy conferred without network
// (https, 443, host by name), DNS solved and all public addresses, connection to the admitted address (never to name: rebinding does not change
// destination), redirection never followed, environment proxy never used, byte limits and time. The token only exists here, in memory, during the
// call; no header, body or text from the provider enters an error message.
import http from 'node:http';
import https from 'node:https';
import {isIP} from 'node:net';
import {classify,defaultLookup,RouteRefusal} from '@datacube/ai-router';
import type {EgressPolicy,EgressTarget,Lookup} from '@datacube/ai-router';
import {Refusal} from '@datacube/contracts-ts';
import type {LogicalColumn} from '@datacube/contracts-ts';
import type {SharingProviderCredential} from '@datacube/catalog';

export type SharingFailure='destination_denied'|'unreachable'|'timeout'|'unauthorized'|'forbidden'|'not_found'|'rate_limited'|'protocol'|'server_error'|'too_large';
export class SharingProviderError extends Error {
 readonly code:SharingFailure;readonly status:number|null;
 constructor(code:SharingFailure,status:number|null=null){super(code);this.name='SharingProviderError';this.code=code;this.status=status;}
}
export interface SharingEgressOptions {
 /** Only tests: http in literal loopback, any port. Privado/reservado remains refused. */
 allowInsecureLoopback?:boolean;
 /** URL query: the `maxResults`/`pageToken` page protocol and the presigned file URL loads the signature. The profile endpoint is checked without import query (sharingProviderEndpoint). */
 allowQuery?:boolean;
}
const denied=(detail:string):never=>{throw new RouteRefusal('destination_denied',detail);};
const loopbackLiteral=(hostname:string)=>hostname==='127.0.0.1'||hostname==='::1'||hostname==='localhost';
/** Consumer exit policy: https on 443 for any public host by NOME; never literal IP, credential, fragment, `..` or bar escape. */
export function sharingEgress(options:SharingEgressOptions={}):EgressPolicy{
 return {
  check(endpoint){
   let url:URL;try{url=new URL(endpoint);}catch{return denied('url');}
   if(url.username||url.password)denied('credentials');
   if(url.hash||endpoint.length>8192)denied('fragment');
   if(url.search&&!options.allowQuery)denied('query');
   if(!url.hostname)denied('host');
   // Crossing only on CAMINHO. The query remains intact and undecoded: the S3/GCS/Azure signature brings %2F (X-Amz-Credential=.../s3/aws4_request) and is part of the signed URL.
   if(/\\|\.\./.test(url.pathname)||/%2f|%5c|%00|%2e%2e/i.test(url.pathname)||!/^(?:\/[A-Za-z0-9._~!$&'()*+,;=:@%-]*)*$/.test(url.pathname))denied('path');
   if(/%00/i.test(url.search)||url.search.length>8192)denied('query');
   const hostname=url.hostname.replace(/^\[|\]$/g,'').toLowerCase(),literal=isIP(hostname)!==0;
   const insecure=options.allowInsecureLoopback===true&&url.protocol==='http:'&&loopbackLiteral(hostname);
   if(!insecure){
    if(url.protocol!=='https:')denied('scheme');
    if(literal||loopbackLiteral(hostname))denied('ip_literal');
    if(url.port&&url.port!=='443')denied('port');
   }
   const port=url.port?Number(url.port):insecure?80:443;
   if(!Number.isInteger(port)||port<1||port>65535)denied('port');
   return {url,hostname,port,secure:!insecure,basePath:'',literal};
  },
  admit(target,addresses){
   const wanted=options.allowInsecureLoopback===true&&!target.secure?'loopback':'public';
   if(addresses.length===0||!addresses.every(address=>classify(address)===wanted))denied('address');
   return [...addresses];
  },
 };
}
export interface SharingFetchOptions {
 egress:EgressPolicy;
 lookup?:Lookup;
 url:string;
 method?:'GET'|'POST';
 bearer?:Buffer;
 json?:unknown;
 headers?:Record<string,string>;
 timeoutMs:number;
 maxBytes:number;
}
/** An HTTP call by the barrier: returns the body in bytes (only status 200; 3xx is never followed). */
export async function sharingFetch(options:SharingFetchOptions):Promise<{headers:http.IncomingHttpHeaders;body:Buffer}>{
 let target:EgressTarget;
 try{target=options.egress.check(options.url);}catch(error){if(error instanceof RouteRefusal)throw new SharingProviderError('destination_denied');throw error;}
 const lookup=options.lookup??defaultLookup;
 let addresses:string[];
 try{addresses=target.literal?[target.hostname]:await lookup(target.hostname);}catch{throw new SharingProviderError('unreachable');}
 let admitted:string[];
 try{admitted=options.egress.admit(target,addresses);}catch(error){if(error instanceof RouteRefusal)throw new SharingProviderError('destination_denied');throw error;}
 const address=admitted[0]!,family=isIP(address);
 const body=options.json!==undefined?Buffer.from(JSON.stringify(options.json),'utf8'):Buffer.alloc(0);
 const headers:Record<string,string>={accept:'application/json',...options.headers,'user-agent':'datacube-open-sharing/1',connection:'close',...(options.bearer?{authorization:'Bearer '+options.bearer.toString('utf8')}:{}),...(body.length?{'content-type':'application/json','content-length':String(body.length)}:{})};
 return new Promise((resolve,reject)=>{
  let settled=false;const chunks:Buffer[]=[];let received=0;
  const finish=(error:SharingProviderError|null,value?:{headers:http.IncomingHttpHeaders;body:Buffer}):void=>{if(settled)return;settled=true;clearTimeout(timer);if(error){request.destroy();reject(error);}else resolve(value!);};
  const pinned:https.RequestOptions['lookup']=(_host,_opts,callback)=>{(callback as (err:Error|null,address:string,family:number)=>void)(null,address,family===6?6:4);};
  const common={host:target.hostname,port:target.port,path:target.url.pathname+target.url.search,method:options.method??'GET',headers,lookup:pinned,agent:false as const,setHost:true};
  const request=target.secure?https.request({...common,servername:target.literal?undefined:target.hostname,minVersion:'TLSv1.2'}):http.request(common);
  const timer=setTimeout(()=>finish(new SharingProviderError('timeout')),options.timeoutMs);
  request.on('error',()=>finish(new SharingProviderError('unreachable')));
  request.on('response',response=>{
   const status=response.statusCode??0;
   if(status!==200){response.destroy();finish(new SharingProviderError(status===401?'unauthorized':status===403?'forbidden':status===404?'not_found':status===429?'rate_limited':status>=500?'server_error':'protocol',status));return;}
   response.on('data',(chunk:Buffer)=>{received+=chunk.length;if(received>options.maxBytes){response.destroy();finish(new SharingProviderError('too_large'));return;}chunks.push(chunk);});
   response.on('end',()=>finish(null,{headers:response.headers,body:Buffer.concat(chunks)}));
   response.on('error',()=>finish(new SharingProviderError('unreachable')));
  });
  request.end(body);
 });
}

export interface SharingProviderClientOptions {
 egress?:(kind:'endpoint'|'file')=>EgressPolicy;
 lookup?:Lookup;
 protocolTimeoutMs?:number;
 fileTimeoutMs?:number;
 maxFileBytes?:number;
}
export interface SharingTableSchema {id:string;columns:LogicalColumn[];unsupported:string[]}
export interface SharingTableFile {url:string;id:string;size:number}
export interface SharingTableQuery extends SharingTableSchema {version:number|null;files:SharingTableFile[]}
export const sharingMaxFiles=16;
const seg=(value:string)=>{if(!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,254}$/.test(value))throw new SharingProviderError('protocol');return encodeURIComponent(value);};
const listed=(items:unknown)=>Array.isArray(items)?items.filter((item):item is Record<string,unknown>=>!!item&&typeof item==='object'):[];
/** `schemaString` protocol Spark Type for LogicalColumn; types outside the contract stay in `unsupported` (the table is still listed without these columns). */
export function sharingColumn(field:{name?:unknown;type?:unknown;nullable?:unknown}):LogicalColumn|null{
 if(typeof field.name!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(field.name))return null;
 const nullable=field.nullable!==false,type=typeof field.type==='string'?field.type.toLowerCase():'';
 const decimal=/^decimal\((\d{1,2}),(\d{1,2})\)$/.exec(type);
 if(decimal){const precision=Number(decimal[1]),scale=Number(decimal[2]);if(precision<1||precision>38||scale>precision)return null;return {name:field.name,type:'decimal',nullable,precision,scale};}
 switch(type){
  case 'string':return {name:field.name,type:'string',nullable};
  case 'long':case 'integer':case 'int':case 'short':case 'byte':return {name:field.name,type:'integer',nullable};
  case 'double':case 'float':return {name:field.name,type:'double',nullable};
  case 'boolean':return {name:field.name,type:'boolean',nullable};
  case 'binary':return {name:field.name,type:'binary',nullable};
  case 'date':return {name:field.name,type:'date',nullable};
  case 'timestamp':return {name:field.name,type:'timestamp',nullable,timezone:'UTC'};
  default:return null;
 }
}
function schemaOf(lines:Record<string,unknown>[]):SharingTableSchema{
 const meta=lines.find(l=>l.metaData&&typeof l.metaData==='object')?.metaData as {id?:unknown;schemaString?:unknown;format?:{provider?:unknown}}|undefined;
 if(!meta||typeof meta.id!=='string'||typeof meta.schemaString!=='string'||meta.schemaString.length>262144)throw new SharingProviderError('protocol');
 if(meta.format&&typeof meta.format==='object'&&meta.format.provider!==undefined&&meta.format.provider!=='parquet')throw new SharingProviderError('protocol');
 let parsed:{type?:unknown;fields?:unknown};try{parsed=JSON.parse(meta.schemaString) as {type?:unknown;fields?:unknown};}catch{throw new SharingProviderError('protocol');}
 if(parsed.type!=='struct'||!Array.isArray(parsed.fields)||parsed.fields.length<1||parsed.fields.length>1000)throw new SharingProviderError('protocol');
 const columns:LogicalColumn[]=[],unsupported:string[]=[],names=new Set<string>();
 for(const field of parsed.fields as Array<{name?:unknown;type?:unknown;nullable?:unknown}>){
  const column=sharingColumn(field);
  if(!column){if(typeof field.name==='string')unsupported.push(field.name);continue;}
  if(names.has(column.name))throw new SharingProviderError('protocol');names.add(column.name);columns.push(column);
 }
 return {id:meta.id,columns,unsupported};
}
function ndjson(body:Buffer):Record<string,unknown>[]{
 const lines:Record<string,unknown>[]=[];
 for(const raw of body.toString('utf8').split('\n')){const text=raw.trim();if(!text)continue;let value:unknown;try{value=JSON.parse(text);}catch{throw new SharingProviderError('protocol');}if(!value||typeof value!=='object')throw new SharingProviderError('protocol');lines.push(value as Record<string,unknown>);}
 return lines;
}
/** Delta Sharing protocol client (read only): paginated lists, metadata and query of a table, file by barrier. */
export function createSharingProviderClient(options:SharingProviderClientOptions={}){
 const egressOf=options.egress??((_kind:'endpoint'|'file')=>sharingEgress({allowQuery:true}));
 const protocolTimeout=options.protocolTimeoutMs??10_000,fileTimeout=options.fileTimeoutMs??30_000,maxFile=options.maxFileBytes??64*1024*1024;
 async function call(credential:SharingProviderCredential,path:string,method:'GET'|'POST'='GET',json?:unknown):Promise<Buffer>{
  const {body}=await sharingFetch({egress:egressOf('endpoint'),...(options.lookup?{lookup:options.lookup}:{}),url:credential.endpoint+path,method,bearer:credential.token,timeoutMs:protocolTimeout,maxBytes:1_048_576,...(json!==undefined?{json}:{})});
  return body;
 }
 async function pages(credential:SharingProviderCredential,path:string):Promise<Record<string,unknown>[]>{
  const items:Record<string,unknown>[]=[];let token:string|undefined;
  for(let page=0;page<5;page++){
   const raw=await call(credential,path+'?maxResults=1000'+(token?'&pageToken='+encodeURIComponent(token):''));
   let parsed:{items?:unknown;nextPageToken?:unknown};try{parsed=JSON.parse(raw.toString('utf8')) as {items?:unknown;nextPageToken?:unknown};}catch{throw new SharingProviderError('protocol');}
   items.push(...listed(parsed.items));if(items.length>5000)throw new SharingProviderError('too_large');
   if(typeof parsed.nextPageToken!=='string'||!parsed.nextPageToken||parsed.nextPageToken.length>4096)break;token=parsed.nextPageToken;
  }
  return items;
 }
 // Only names that `seg()` accepts back in the URL: a name of the provider outside this pattern does not enter the list (there would be no pedi-lo after).
 const name=(value:unknown)=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,254}$/.test(value)?value:null;
 return {
  async listShares(credential:SharingProviderCredential):Promise<Array<{name:string}>>{
   return (await pages(credential,'/shares')).flatMap(item=>{const n=name(item.name);return n?[{name:n}]:[];});
  },
  async listSchemas(credential:SharingProviderCredential,share:string):Promise<Array<{name:string;share:string}>>{
   return (await pages(credential,'/shares/'+seg(share)+'/schemas')).flatMap(item=>{const n=name(item.name);return n?[{name:n,share}]:[];});
  },
  async listTables(credential:SharingProviderCredential,share:string,schema:string):Promise<Array<{name:string;schema:string;share:string}>>{
   return (await pages(credential,'/shares/'+seg(share)+'/schemas/'+seg(schema)+'/tables')).flatMap(item=>{const n=name(item.name);return n?[{name:n,schema,share}]:[];});
  },
  async allTables(credential:SharingProviderCredential,share:string):Promise<Array<{name:string;schema:string;share:string}>>{
   return (await pages(credential,'/shares/'+seg(share)+'/all-tables')).flatMap(item=>{const n=name(item.name),s=name(item.schema);return n&&s?[{name:n,schema:s,share}]:[];});
  },
  async metadata(credential:SharingProviderCredential,share:string,schema:string,table:string):Promise<SharingTableSchema>{
   return schemaOf(ndjson(await call(credential,'/shares/'+seg(share)+'/schemas/'+seg(schema)+'/tables/'+seg(table)+'/metadata')));
  },
  async query(credential:SharingProviderCredential,share:string,schema:string,table:string,limitHint?:number):Promise<SharingTableQuery>{
   const lines=ndjson(await call(credential,'/shares/'+seg(share)+'/schemas/'+seg(schema)+'/tables/'+seg(table)+'/query','POST',limitHint!==undefined?{limitHint}:{}));
   const schemaInfo=schemaOf(lines),files:SharingTableFile[]=[];
   for(const line of lines){
    const file=line.file as {url?:unknown;id?:unknown;size?:unknown}|undefined;if(!file||typeof file!=='object')continue;
    if(typeof file.url!=='string'||file.url.length>8192||typeof file.size!=='number'||!Number.isSafeInteger(file.size)||file.size<0||file.size>maxFile)throw new SharingProviderError('protocol');
    files.push({url:file.url,id:typeof file.id==='string'?file.id.slice(0,128):String(files.length),size:file.size});
    if(files.length>sharingMaxFiles)throw new SharingProviderError('too_large');
   }
   const protocol=lines.find(l=>l.protocol&&typeof l.protocol==='object')?.protocol as {minReaderVersion?:unknown}|undefined;
   if(protocol&&typeof protocol.minReaderVersion==='number'&&protocol.minReaderVersion>1)throw new SharingProviderError('protocol');
   return {...schemaInfo,version:null,files};
  },
  /** Download a pre-signed file: any host, only public address, no redirect, byte limit and time. */
  async file(file:SharingTableFile,timeoutMs=fileTimeout):Promise<Buffer>{
   const {body}=await sharingFetch({egress:egressOf('file'),...(options.lookup?{lookup:options.lookup}:{}),url:file.url,timeoutMs:Math.min(fileTimeout,timeoutMs),maxBytes:Math.min(maxFile,file.size+1024),headers:{accept:'*/*'}});
   if(body.length!==file.size)throw new SharingProviderError('protocol');
   return body;
  },
 };
}
export type SharingProviderClient=ReturnType<typeof createSharingProviderClient>;
/** Provider failure for API response: closed code, never provider text. */
export function sharingRefusal(error:unknown):Refusal{
 if(!(error instanceof SharingProviderError))throw error;
 switch(error.code){
  case 'destination_denied':return new Refusal(400,'invalid_schema',[{field:'profile.endpoint',reason:'denied'}],{message:'The provider address was refused by the installation egress barrier (public https host only).'});
  case 'unauthorized':case 'forbidden':return new Refusal(403,'credential_missing',[{field:'profile.bearerToken',reason:'denied'}],{message:'The provider rejected the credential (credential_rejected). Import a new profile from the provider.'});
  case 'not_found':return new Refusal(404,'not_found',[],{message:'The provider no longer shares this object (object_unavailable).'});
  case 'too_large':return new Refusal(422,'capability_unsupported',[],{errorClass:'result_too_large',message:'The shared table is larger than this installation reads in one query.'});
  case 'protocol':return new Refusal(422,'capability_unsupported',[],{message:'The provider answered something this installation does not understand (protocol_error).'});
  case 'rate_limited':return new Refusal(429,'quota_exceeded',[],{message:'The provider is rate limiting this installation. Try again later.'});
  default:return new Refusal(503,'dependency_unavailable',[],{message:'The provider could not be reached (provider_unreachable: '+error.code+').'});
 }
}
