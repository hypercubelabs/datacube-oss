import http from 'node:http';
import net from 'node:net';
import { basename } from 'node:path';
import { createHash } from 'node:crypto';
import { Refusal, digest, isValid } from '@datacube/contracts-ts';
import type { WorkspaceEntry, WorkspaceImportRequest } from '@datacube/contracts-ts';
import { createFilesService, freeSiblingName, lockWorkspace, beginIdempotent, finishIdempotent, unwrap } from '@datacube/catalog';
import { parseWorkspaceImport, archiveLimit } from '@datacube/notebooks';
import { connectTunnel } from '../../ai/router/src/tunnel.ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import type { ApiContext } from './module.ts';
import type { SecurityRuntime } from './auth.ts';
import { workspaceServices } from './workspace-services.ts';
type Upload={name:string;content:Buffer};
const invalid=()=>new Refusal(400,'invalid_schema',[{field:'file',reason:'invalid'}]);
export function importMultipart(type:string,body:Buffer):Upload {
 const boundary=/boundary=(?:"([A-Za-z0-9'()+_,.\/:=? -]{1,70})"|([A-Za-z0-9'()+_,.\/:=?-]{1,70}))(?:;|$)/i.exec(type);
 if(!boundary||body.length>archiveLimit+8192)throw invalid();
 const marker=Buffer.from('--'+(boundary[1]??boundary[2]));
 if(!body.subarray(0,marker.length).equals(marker))throw invalid();
 const start=marker.length+2,headersEnd=body.indexOf('\r\n\r\n',start);if(headersEnd<start||headersEnd-start>4096)throw invalid();
 const headers=body.subarray(start,headersEnd).toString('utf8');
 const field=/^content-disposition:\s*form-data;\s*name="file";\s*filename="([^"\r\n]{1,256})"\s*$/im.exec(headers);if(!field)throw invalid();
 const finish=body.indexOf(Buffer.concat([Buffer.from('\r\n'),marker]),headersEnd+4);
 if(finish<0||body.subarray(finish+2+marker.length).toString()!=='--\r\n'&&body.subarray(finish+2+marker.length).toString()!=='--')throw invalid();
 const content=body.subarray(headersEnd+4,finish);if(content.length>archiveLimit)throw invalid();
 return {name:field[1]!,content};
}
class ImportAgent extends http.Agent {
 private socket:net.Socket;
 constructor(socket:net.Socket){super({keepAlive:false,maxSockets:1});this.socket=socket;}
 override createConnection(){return this.socket;}
}
export async function importUrl(value:string):Promise<Upload> {
 const hosts=(process.env.DATACUBE_IMPORT_HOSTS??'').split(',').map(h=>h.trim().toLowerCase()).filter(Boolean),proxy=process.env.DATACUBE_IMPORT_EGRESS_PROXY;
 if(!hosts.length||!proxy)throw new Refusal(403,'forbidden',[{field:'url',reason:'denied'}],{message:'Importação por URL desativada: configure a lista de hosts e o porteiro de saída.'});
 let url:URL;try{url=new URL(value);}catch{throw invalid();}
 if(url.protocol!=='https:'||url.username||url.password||url.hash||url.port&&url.port!=='443'||net.isIP(url.hostname)||!hosts.includes(url.hostname.toLowerCase()))throw new Refusal(403,'forbidden',[{field:'url',reason:'denied'}],{message:'URL fora da lista de saída permitida pelo operador.'});
 const signal=AbortSignal.timeout(20000);
 try {
  const socket=await connectTunnel(proxy,url.hostname,signal,10000),agent=new ImportAgent(socket);
  const content=await new Promise<Buffer>((resolve,reject)=>{
   const request=http.request({method:'GET',hostname:url.hostname,port:443,path:url.pathname+url.search,headers:{host:url.hostname,connection:'close','accept-encoding':'identity'},agent,signal,maxHeaderSize:8192},response=>{
    if(response.statusCode!==200||response.headers['content-encoding']&&response.headers['content-encoding']!=='identity'||Number(response.headers['content-length']??0)>archiveLimit){response.destroy();reject(invalid());return;}
    const chunks:Buffer[]=[];let length=0;response.on('data',(chunk:Buffer)=>{length+=chunk.length;if(length>archiveLimit){response.destroy();reject(invalid());}else chunks.push(chunk);});response.on('error',reject);response.on('end',()=>resolve(Buffer.concat(chunks)));
   });request.on('error',reject);request.end();
  }).finally(()=>agent.destroy());
  return {name:decodeURIComponent(basename(url.pathname)),content};
 }catch(e){if(e instanceof Refusal)throw e;throw new Refusal(503,'dependency_unavailable');}
}
export async function importWorkspace(context:ApiContext,security:SecurityRuntime,s:TenantSession,i:ResolvedIdentity,id:string,upload:Upload,key:string,ctx:{requestId:string}) {
 const {catalog,notebooks}=workspaceServices(context,security),operation='workspace.import';
 await lockWorkspace(s,i.principal.workspaceId);
 const target=unwrap(await catalog.getAsset(s,i,id,ctx));if(target.kind!=='folder')throw new Refusal(404,'not_found');
 const hash=digest({ws:i.principal.workspaceId,id,name:upload.name,sha:createHash('sha256').update(upload.content).digest('hex')}),receipt=await beginIdempotent<{items:WorkspaceEntry[]}>(s,i.principal.subjectId,operation,key,hash);
 if(receipt.replay){for(const item of receipt.replay.items)unwrap(await catalog.getAsset(s,i,item.ref.id,ctx));return receipt.replay;}
 const parsed=parseWorkspaceImport(upload.name,upload.content);if(parsed.length>1000)throw invalid();
 const folders=new Map<string,string>([['',id]]),items:WorkspaceEntry[]=[];
 const ref=(id:string)=>({tenantId:s.tenantId,workspaceId:i.principal.workspaceId,kind:'folder',id,version:'current'});
 for(const [n,item] of parsed.entries()){
  const path=item.path.split('/');const base=path.pop()!;let current='',parentId=id;
  for(const segment of path){current+=(current?'/':'')+segment;if(!folders.has(current)){const name=await freeSiblingName(s,i.principal.workspaceId,parentId,segment),folder=unwrap(await catalog.createFolder(s,i,{name,parent:ref(parentId)},digest({key,current}),ctx));folders.set(current,folder.ref.id);}parentId=folders.get(current)!;}
  const name=await freeSiblingName(s,i.principal.workspaceId,parentId,base),childKey=digest({key,n});
  const created=item.kind==='file'?unwrap(await createFilesService(catalog).create(s,i,{name,parentId,content:item.content},childKey,ctx)):unwrap(await notebooks.create(s,i,{name,parentId,language:item.language,cells:item.cells},childKey,ctx));
  items.push(unwrap(await catalog.getWorkspaceEntry(s,i,created.ref.id,ctx)));
 }
 const result={items};await finishIdempotent(s,i.principal.subjectId,operation,key,hash,result);return result;
}
