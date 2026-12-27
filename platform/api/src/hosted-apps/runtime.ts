import {Refusal} from '@datacube/contracts-ts';
import type {Principal} from '@datacube/contracts-ts';
import {executionIdentity} from '@datacube/runs';
import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import type {ApiContext} from '../module.ts';
import type {ChannelClient} from '../../../apps/src/hosted-channel.ts';
import {createAppsOrigin,appsBootstrapPath} from '@datacube/installation';
import {hostedAppsFor} from './service.ts';
import {createAppAccess} from './access.ts';
import type {AppViewer} from './access.ts';
import {proxyAppHttp} from './http-proxy.ts';
import {registerAppWebSocket} from './websocket.ts';
import {createAppHttpLeases} from './http-lease.ts';
import {checkedAppPath,isolatedAppTarget,checkAppOrigin,appSessionToken} from './origin-request.ts';

const root='/apps-runtime';
const maxBody=4<<20;
const baseCsp="default-src 'none'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'";
const refused=()=>new Refusal(404,'not_found');

function harden(reply:FastifyReply,host?:string,prefix?:string){
 const scope=host&&prefix&&/^(?:[a-z0-9.-]+|\[[a-f0-9:]+\])(?::[0-9]{1,5})?$/i.test(host)
  ? `http://${host}${prefix}/ https://${host}${prefix}/`:null;
 const rules=scope
  ? `sandbox allow-scripts allow-forms; ${baseCsp}; script-src ${scope} 'unsafe-inline' 'unsafe-eval'; style-src ${scope} 'unsafe-inline'; img-src ${scope} data: blob:; font-src ${scope} data:; connect-src ${scope}; form-action ${scope}`
  : `sandbox; ${baseCsp}; form-action 'none'`;
 reply.header('content-security-policy',rules).header('referrer-policy','no-referrer').header('cache-control','no-store')
  .header('x-content-type-options','nosniff').header('cross-origin-resource-policy','cross-origin')
  .header('permissions-policy','camera=(), microphone=(), geolocation=(), payment=(), usb=()');
}

/** Header that leads to the App the OBO token from who uses it (such as x-forwarded-access-token from Datacube Apps). */
export const userTokenHeader='x-datacube-user-token';
export function installAppsRuntime(app:FastifyInstance,context:ApiContext,client:ChannelClient|null){
 const key=context.security?.policy.versionKey;
 const origins=createAppsOrigin(context.browserAuth?.origin);
 async function view(viewer:AppViewer,requestId:string){
  if(!context.db||!context.security||viewer.expiry<=Date.now())throw refused();
  if(context.gate&&!(await context.gate.check()).open)throw new Refusal(503,'dependency_unavailable');
  const security=context.security;
  return context.db.withTenant(viewer.principal.tenantId,async session=>{
   const identity=await executionIdentity(session,viewer.principal,{refreshPrincipal:true});
   if(!identity)throw refused();
   return hostedAppsFor({session,identity,security},requestId,null).running(viewer.name,viewer.id);
  },{subject:viewer.principal.subjectId});
 }
 // Token OBO per person and App, reused while nothing changes (consent, configuration) and remains more than 1 minute; the API checks each call live.
 const userTokens=new Map<string,{stamp:string;token:string;expiresAt:number}>();
 async function userHeaders(viewer:AppViewer,requestId:string):Promise<Record<string,string>|undefined>{
  if(!context.db||!context.security||!key)return undefined;
  const security=context.security,cacheKey=viewer.principal.tenantId+'|'+viewer.principal.subjectId+'|'+viewer.id;
  try{
   const cached=userTokens.get(cacheKey);
   const result=await context.db.withTenant(viewer.principal.tenantId,async session=>{
    const identity=await executionIdentity(session,viewer.principal,{refreshPrincipal:true});
    if(!identity)return null;
    return hostedAppsFor({session,identity,security},requestId,null).userToken(viewer.name,viewer.id,cached);
   },{subject:viewer.principal.subjectId});
   if(!result){userTokens.delete(cacheKey);return undefined;}
   if(result.token){
    for(const [k,v] of userTokens)if(v.expiresAt<=Date.now())userTokens.delete(k);
    if(userTokens.size>=1024)userTokens.delete(userTokens.keys().next().value!);
    userTokens.set(cacheKey,{stamp:result.stamp,token:result.token,expiresAt:result.expiresAt});
   }
   const current=userTokens.get(cacheKey);
   return current?{[userTokenHeader]:current.token}:undefined;
  }catch{return undefined;}
 }
 const access=key?createAppAccess(key,async(viewer,requestId)=>(await view(viewer,requestId)).active_deployment_id===viewer.deployment):null;
 if(client&&access)registerAppHttpRuntime(app,access,origins,client,userHeaders);
 return {
  absoluteHttp:Boolean(origins&&client&&access),
  webSocket:Boolean(origins&&client&&access),
  eventStream:Boolean(origins&&client&&access),
  issue(principal:Principal,name:string,id:string,deployment:string){
   if(!client||!access)throw new Refusal(503,'dependency_unavailable');
   const issued=access.issue(principal,name,id,deployment);
   return {url:root+'/enter?ticket='+issued.ticket,expiresAt:issued.expiresAt};
  },
 };
}
/** Transportation registration with the authorization door already built by the canonical service above. */
export function registerAppHttpRuntime(app:FastifyInstance,access:ReturnType<typeof createAppAccess>,origins:ReturnType<typeof createAppsOrigin>,client:ChannelClient,userHeaders?:(viewer:AppViewer,requestId:string)=>Promise<Record<string,string>|undefined>){
 if(origins)registerAppWebSocket(app,access,origins,client);
 const httpLeases=createAppHttpLeases(app);
 app.register(async runtime=>{
  runtime.removeAllContentTypeParsers();
  runtime.addContentTypeParser('*',{parseAs:'buffer',bodyLimit:maxBody},(_req,body,done)=>done(null,body));
  runtime.get<{Querystring:{ticket?:string}}>(root+'/enter',async(r,reply)=>{
   harden(reply);
   if(!access)throw refused();
   const ticket=typeof r.query.ticket==='string'?r.query.ticket:'';
   if(origins){
    const viewer=await access.inspect(ticket,r.id);
    // The capacity only travels in this controlado/no-store redirect; the app host rescues it and clears the URL.
    return reply.code(303).header('location',origins.origin(viewer.id)+appsBootstrapPath+'?ticket='+ticket).send();
   }
   const session=await access.redeem(ticket,'path',undefined,r.id);
   return reply.code(303).header('location',root+'/s/'+session.token+'/').send();
  });
  runtime.route<{Params:{token:string;'*':string}}>({method:['GET','HEAD','POST','PUT','PATCH','DELETE','OPTIONS'],url:root+'/s/:token/*',bodyLimit:maxBody,async handler(r,reply){
   harden(reply);
   const token=r.params.token,prefix=root+'/s/'+token;
   if(!access)throw refused();
   const viewer=await access.read(token,'path',undefined,r.id);
   const path=r.url.slice(prefix.length);
   checkedAppPath(path);
   harden(reply,r.headers.host,prefix);
   if(r.headers.origin==='null')reply.header('access-control-allow-origin','null').header('vary','Origin');
   if(r.method==='OPTIONS')return reply.header('access-control-allow-methods','GET, HEAD, POST, PUT, PATCH, DELETE').header('access-control-allow-headers','Content-Type').code(204).send();
   const socket=await client.connect({tenant:viewer.principal.tenantId,workspace:viewer.principal.workspaceId,app:viewer.id,deployment:viewer.deployment});
   if(!socket)throw new Refusal(503,'dependency_unavailable');
   try{await proxyAppHttp(r,reply,socket,path,prefix,undefined,undefined,await userHeaders?.(viewer,r.id));return reply;}catch(error){socket.destroy();throw error;}
  }});
  if(origins)runtime.route<{Params:{app:string;'*':string};Querystring:{ticket?:string}}>({method:['GET','HEAD','POST','PUT','PATCH','DELETE','OPTIONS'],url:root+'/isolated/:app/*',bodyLimit:maxBody,async handler(r,reply){
   harden(reply);
   const {id,path,normalized,host,origin:ownOrigin}=isolatedAppTarget(origins,r.headers,r.url);
   if(id!==r.params.app||!access)throw refused();
   if(normalized==='/_dc'||normalized.startsWith('/_dc/')){
    if(r.method!=='GET'||path.split('?')[0]!==appsBootstrapPath||normalized!==appsBootstrapPath)throw refused();
    const ticket=typeof r.query.ticket==='string'?r.query.ticket:'';
    const session=await access.redeem(ticket,'origin',id,r.id);
    // Lax allows initial navigation 127 -> localhost. Mutations require exact Origin below; BFF keeps Strict.
    reply.header('set-cookie',`${origins.cookieName(id)}=${session.token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.max(0,Math.floor((session.viewer.expiry-Date.now())/1000))}`);
    return reply.code(303).header('location','/').send();
   }
   checkAppOrigin(r.method,r.headers.origin,ownOrigin);
   const token=appSessionToken(r.headers.cookie,origins.cookieName(id));
   const lease=httpLeases.reserve(r,reply);
   try{
    const read=()=>access.read(token,'origin',id,r.id),viewer=await lease.work(read);
    lease.promote();
    lease.bind(read,viewer.expiry);
    reply.header('content-security-policy',origins.csp(id)).header('cross-origin-resource-policy','same-origin').header('cross-origin-opener-policy','same-origin');
    const socket=await lease.work(()=>client.connect({tenant:viewer.principal.tenantId,workspace:viewer.principal.workspaceId,app:viewer.id,deployment:viewer.deployment},'http-stream'),value=>value?.destroy());
    if(!socket)throw new Refusal(503,'dependency_unavailable');
    lease.attach(socket);
    await lease.check();
    await proxyAppHttp(r,reply,socket,path,'',{host,origin:ownOrigin},lease,await lease.work(()=>userHeaders?.(viewer,r.id)??Promise.resolve(undefined)));return reply;
   }catch(error){lease.finish();throw error;}
  }});
 });
}
