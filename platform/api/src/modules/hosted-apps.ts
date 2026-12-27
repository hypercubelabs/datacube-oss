import {isValid,Refusal} from '@datacube/contracts-ts';
import type {HostedAppCreateRequest,HostedAppDeploymentRequest,HostedAppResourcesRequest,HostedAppUserAuthorizationRequest,HostedAppUserConsentRequest} from '@datacube/contracts-ts';
import type {FastifyRequest} from 'fastify';
import {channelClient,channelKeyFrom,parseChannelEndpoint} from '../../../apps/src/hosted-channel.ts';
import type {ChannelInfo} from '../../../apps/src/hosted-channel.ts';
import {authenticate,sessionRequirement,withIdentity} from '../auth.ts';
import type {IdentityScope} from '../auth.ts';
import type {ApiModule} from '../module.ts';
import {hostedAppsFor} from '../hosted-apps/service.ts';
import {installAppsRuntime} from '../hosted-apps/runtime.ts';
import {gitVault,lakebaseVault} from '@datacube/secrets';
import {createFilesService} from '@datacube/catalog';
import type {WorkspaceSourcePort} from '../hosted-apps/workspace-source.ts';
import type {GitSourcePort} from '../hosted-apps/git-source.ts';
import {createGitCredentials} from '../git/credentials.ts';
import {assertGitUrlAllowed} from '../git/allowlist.ts';
import {gitNetworkFromEnv} from '../git/transport.ts';

const root='/v1/hosted-apps';
function checked<T>(schema:Parameters<typeof isValid>[0],value:unknown):T{
 if(!isValid(schema,value))throw new Refusal(400,'invalid_schema');
 return value as T;
}
const name={type:'object',required:['name'],additionalProperties:false,properties:{name:{type:'string',minLength:2,maxLength:30,pattern:'^[a-z0-9][a-z0-9-]*[a-z0-9]$'}}};
function revision(r:FastifyRequest){
 const value=r.headers['if-match'];
 if(typeof value!=='string'||!/^"[1-9][0-9]{0,8}"$/.test(value))throw new Refusal(400,'invalid_schema',[{field:'if-match',reason:value===undefined?'required':'invalid'}]);
 return Number(value.slice(1,-1));
}
const bodyless=(r:FastifyRequest)=>{
 if(r.body!==undefined&&r.body!==null&&(typeof r.body!=='object'||Array.isArray(r.body)||Object.keys(r.body).length))throw new Refusal(400,'invalid_schema');
};
const module:ApiModule={name:'hosted-apps',register(app,context){
 const endpoint=process.env.DATACUBE_APPS==='on'?parseChannelEndpoint(process.env.DATACUBE_APPS_CHANNEL):null;
 const key=context.security?.policy.versionKey;
 const client=endpoint&&key?channelClient(endpoint,channelKeyFrom(key)):null;
 let cached:{expires:number;promise:Promise<ChannelInfo|null>}|undefined;
 const info=()=>{
  if(!client)return Promise.resolve(null);
  if(!cached||cached.expires<Date.now())cached={expires:Date.now()+2500,promise:client.info().catch(()=>null)};
  return cached.promise;
 };
 const runtime=installAppsRuntime(app,context,client);
 const auth={onRequest:authenticate(context)};
 const item={...auth,schema:{params:name}};
 // Workspace folder as a deploy source: only through the Workspace owner ports (folder, listing and file), with the request identity.
 const workspace=():WorkspaceSourcePort|null=>{
  const catalog=context.security?.catalog;if(!catalog)return null;
  const files=createFilesService(catalog);
  return {readWorkspaceFolder:(s,i,id,c)=>catalog.readWorkspaceFolder(s,i,id,c),listFolder:(s,i,id,q,c)=>catalog.listFolder(s,i,id,q,c),readFile:(s,i,id,c)=>files.get(s,i,id,c)};
 };
 // Git Repository as a deploy source: same network (exit gateway, operator hosts) and even Git folder credentials safe.
 const gitNetwork=context.gitNetwork!==undefined?context.gitNetwork:gitNetworkFromEnv(process.env);
 const git=(scope:IdentityScope):GitSourcePort=>{
  const credentials=createGitCredentials({vault:context.secrets?gitVault(context.secrets):null,policy:scope.security.policy});
  return {network:gitNetwork,async authorize(s,i,url,provider,c){await assertGitUrlAllowed(s,i.principal.workspaceId,url,'read');return credentials.authFor(s,i,provider,c);}};
 };
 const run=<T>(r:FastifyRequest,work:(svc:ReturnType<typeof hostedAppsFor>)=>Promise<T>)=>withIdentity(context,r,sessionRequirement,async scope=>work(hostedAppsFor(scope,r.id,await info(),{absoluteHttp:runtime.absoluteHttp,webSocket:runtime.webSocket,eventStream:runtime.eventStream},context.lakebase&&context.secrets?{host:context.lakebase,vault:lakebaseVault(context.secrets)}:null,context.experiments??null,workspace(),git(scope))));
 app.get(root,auth,r=>run(r,svc=>svc.list()));
 app.post(root,auth,async(r,reply)=>{
  const input=checked<HostedAppCreateRequest>('HostedAppCreateRequest',r.body);
  const row=await run(r,svc=>svc.create(input,r.headers['idempotency-key']));
  return reply.code(201).header('etag',`"${row.revision}"`).send(row);
 });
 app.get<{Params:{name:string}}>(root+'/:name',item,async(r,reply)=>{
  const row=await run(r,svc=>svc.get(r.params.name));
  return reply.header('etag',`"${row.revision}"`).send(row);
 });
 app.delete<{Params:{name:string}}>(root+'/:name',item,async(r,reply)=>{
  bodyless(r);await run(r,svc=>svc.remove(r.params.name,revision(r)));return reply.code(204).send();
 });
 app.get<{Params:{name:string}}>(root+'/:name/deployments',item,r=>run(r,svc=>svc.deployments(r.params.name)));
 app.get<{Params:{name:string}}>(root+'/:name/logs',item,r=>run(r,svc=>svc.logs(r.params.name)));
 app.get<{Params:{name:string}}>(root+'/:name/resources',item,async(r,reply)=>{
  const page=await run(r,svc=>svc.resources(r.params.name));return reply.header('etag',`"${page.revision}"`).send(page);
 });
 app.put<{Params:{name:string}}>(root+'/:name/resources',item,async(r,reply)=>{
  const body=checked<HostedAppResourcesRequest>('HostedAppResourcesRequest',r.body);
  const page=await run(r,svc=>svc.replaceResources(r.params.name,body,revision(r),r.headers['idempotency-key']));
  return reply.header('etag',`"${page.revision}"`).send(page);
 });
 // Authorization on behalf of user (OBO): the owner declares, each person accepts or revokes. No response brings token.
 const userAuth=root+'/:name/user-authorization';
 app.get<{Params:{name:string}}>(userAuth,item,async(r,reply)=>{
  const state=await run(r,svc=>svc.userAuthorization(r.params.name));return reply.header('etag',`"${state.revision}"`).send(state);
 });
 app.put<{Params:{name:string}}>(userAuth,item,async(r,reply)=>{
  const body=checked<HostedAppUserAuthorizationRequest>('HostedAppUserAuthorizationRequest',r.body);
  const state=await run(r,svc=>svc.setUserAuthorization(r.params.name,body,revision(r)));return reply.header('etag',`"${state.revision}"`).send(state);
 });
 app.put<{Params:{name:string}}>(userAuth+'/consent',item,async(r,reply)=>{
  const body=checked<HostedAppUserConsentRequest>('HostedAppUserConsentRequest',r.body);
  const state=await run(r,svc=>svc.acceptUserConsent(r.params.name,body));return reply.header('etag',`"${state.revision}"`).send(state);
 });
 app.delete<{Params:{name:string}}>(userAuth+'/consent',item,async(r,reply)=>{
  bodyless(r);const state=await run(r,svc=>svc.revokeUserConsent(r.params.name));return reply.header('etag',`"${state.revision}"`).send(state);
 });
 app.post<{Params:{name:string}}>(root+'/:name/deployments',{...item,bodyLimit:6*1024*1024},async(r,reply)=>{
  const body=checked<HostedAppDeploymentRequest>('HostedAppDeploymentRequest',r.body);
  const row=await run(r,svc=>svc.command(r.params.name,'deploy',revision(r),r.headers['idempotency-key'],body));
  return reply.code(201).header('etag',`"${row.revision}"`).send(row);
 });
 for(const operation of ['start','stop'] as const)app.post<{Params:{name:string}}>(root+'/:name/'+operation,item,async(r,reply)=>{
  bodyless(r);const row=await run(r,svc=>svc.command(r.params.name,operation,revision(r),r.headers['idempotency-key']));
  return reply.header('etag',`"${row.revision}"`).send(row);
 });
 app.post<{Params:{name:string}}>(root+'/:name/tickets',item,r=>{
  bodyless(r);
  return withIdentity(context,r,sessionRequirement,async scope=>{
   const row=await hostedAppsFor(scope,r.id,null).opening(r.params.name,r.headers['idempotency-key']);
   return runtime.issue(scope.identity.principal,row.name,row.app_id,row.active_deployment_id!);
  });
 });
}};
export default module;
