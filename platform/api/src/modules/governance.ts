// DAT-102: Catalog functions, SQL governance commands and Tag Automations.
import { assertIdempotencyKey, listGroupNesting, setGroupNesting, createFunctionsService, createGovernanceSql, createTagAutomationsService } from '@datacube/catalog';
import { Refusal, isValid } from '@datacube/contracts-ts';
import { executionIdentity, registerArtifact, resolveSqlPolicyFunction } from '@datacube/runs';
import type { ApiModule } from '../module.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';
import { metadataRevision } from './object-metadata.ts';
const nsParam={type:'string',pattern:'^[A-Za-z0-9_]{1,255}$'};
const fnParams={type:'object',properties:{catalog:nsParam,schema:nsParam,name:nsParam},required:['catalog','schema','name'],additionalProperties:false};
const idParams={type:'object',properties:{id:{type:'string',pattern:'^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'}},required:['id'],additionalProperties:false};
const register=(s:Parameters<typeof registerArtifact>[0],input:{actor:Parameters<typeof registerArtifact>[1]['actor'];requestId:string;manifest:Parameters<typeof registerArtifact>[2]['manifest'];content:string})=>registerArtifact(s,{actor:input.actor,requestId:input.requestId},{manifest:input.manifest,content:input.content});
/** Refusals became valuable until the trail was confirmed, as on the other routes in the catalogue. */
const guarded=async<T>(run:()=>Promise<T>):Promise<T|Refusal>=>{try{return await run();}catch(e){if(e instanceof Refusal&&e.status<500)return e;throw e;}};
const governance:ApiModule={name:'governance',register(app,context){
  const auth={onRequest:authenticate(context)};
  app.get<{Querystring:{catalog:string;schema:string}}>('/v1/functions',{...auth,schema:{querystring:{type:'object',properties:{catalog:nsParam,schema:nsParam},required:['catalog','schema'],additionalProperties:false}}},async request=>{
    const result=await withIdentity(context,request,sessionRequirement,({security,session,identity})=>guarded(()=>createFunctionsService({policy:security.policy,register}).list(session,identity,request.query.catalog,request.query.schema,{requestId:request.id})));
    if(result instanceof Refusal)throw result;return result;
  });
  app.get<{Params:{catalog:string;schema:string;name:string}}>('/v1/functions/:catalog/:schema/:name',{...auth,schema:{params:fnParams}},async(request,reply)=>{
    const result=await withIdentity(context,request,sessionRequirement,({security,session,identity})=>guarded(()=>createFunctionsService({policy:security.policy,register}).get(session,identity,request.params.catalog,request.params.schema,request.params.name,{requestId:request.id})));
    if(result instanceof Refusal)throw result;return reply.header('etag',`"${result.revision}"`).send(result);
  });
  app.put<{Params:{catalog:string;schema:string;name:string}}>('/v1/functions/:catalog/:schema/:name',{...auth,schema:{params:fnParams}},async(request,reply)=>{
    const key=assertIdempotencyKey(request.headers['idempotency-key']),match=request.headers['if-match'];
    const result=await withIdentity(context,request,sessionRequirement,({security,session,identity})=>guarded(()=>createFunctionsService({policy:security.policy,register}).save(session,identity,request.params.catalog,request.params.schema,request.params.name,request.body,match===undefined?null:metadataRevision(match),key,{requestId:request.id})));
    if(result instanceof Refusal)throw result;return reply.code(match===undefined?201:200).header('etag',`"${result.revision}"`).send(result);
  });
  app.delete<{Params:{catalog:string;schema:string;name:string}}>('/v1/functions/:catalog/:schema/:name',{...auth,schema:{params:fnParams}},async(request,reply)=>{
    const key=assertIdempotencyKey(request.headers['idempotency-key']),revision=metadataRevision(request.headers['if-match']);
    const result=await withIdentity(context,request,sessionRequirement,({security,session,identity})=>guarded(()=>createFunctionsService({policy:security.policy,register}).remove(session,identity,request.params.catalog,request.params.schema,request.params.name,revision,key,{requestId:request.id})));
    if(result instanceof Refusal)throw result;return reply.send(result);
  });
  app.post('/v1/sql-commands',auth,async request=>{
    if(!isValid('SqlCommandRequest',request.body))throw new Refusal(400,'invalid_schema');
    const body=request.body as {statement:string;catalog?:string;schema?:string};
    const result=await withIdentity(context,request,sessionRequirement,({security,session,identity})=>guarded(async()=>{
      if(!security.catalog)throw new Refusal(503,'dependency_unavailable');
      const sql=createGovernanceSql({policy:security.policy,catalog:security.catalog,sqlFunctions:resolveSqlPolicyFunction,register});
      const out=await sql.run(session,identity,body.statement,{...(body.catalog?{catalog:body.catalog}:{}),...(body.schema?{schema:body.schema}:{})},{requestId:request.id});
      if(!out)throw new Refusal(400,'invalid_schema',[{field:'statement',reason:'unsupported'}],{errorClass:'unsupported_statement',message:'Not a governance statement; run it with POST /v1/queries.'});
      return out;
    }));
    if(result instanceof Refusal)throw result;return result;
  });
  // Group within group (is_account_group_member considers parent groups). Only workspace administrator records.
  const nestParams={type:'object',properties:{parent:idParams.properties.id,child:idParams.properties.id},required:['parent','child'],additionalProperties:false};
  app.get('/v1/group-nesting',auth,async request=>{
    const result=await withIdentity(context,request,sessionRequirement,({session,identity})=>guarded(async()=>({items:await listGroupNesting(session,identity.principal.workspaceId)})));
    if(result instanceof Refusal)throw result;return result;
  });
  for(const method of ['PUT','DELETE'] as const)app.route<{Params:{parent:string;child:string}}>({method,url:'/v1/group-nesting/:parent/:child',...auth,schema:{params:nestParams},handler:async request=>{
    assertIdempotencyKey(request.headers['idempotency-key']);
    const result=await withIdentity(context,request,sessionRequirement,({session,identity})=>guarded(async()=>{
      await setGroupNesting(session,identity.principal.workspaceId,identity.principal.subjectId,!identity.delegate&&identity.principal.groups.includes('admin'),request.params.parent,request.params.child,method==='PUT');
      return {parent:request.params.parent,child:request.params.child,createdBy:identity.principal.subjectId,createdAt:new Date().toISOString()};
    }));
    if(result instanceof Refusal)throw result;return result;
  }});
  const automations=(security:{policy:Parameters<typeof createTagAutomationsService>[0]['policy']})=>createTagAutomationsService({policy:security.policy,identityFor:(s,p)=>executionIdentity(s,p,{refreshPrincipal:true})});
  if(context.security?.catalog)(context.schedulables??=[]).push({kind:'tag-automations',tick:(session,ctx)=>automations(context.security!).tick(session,ctx)});
  app.get('/v1/tag-automations',auth,async request=>{
    const result=await withIdentity(context,request,sessionRequirement,({security,session,identity})=>guarded(()=>automations(security).list(session,identity,{requestId:request.id})));
    if(result instanceof Refusal)throw result;return result;
  });
  for(const method of ['POST','PUT'] as const)app.route<{Params:{id?:string}}>({method,url:method==='POST'?'/v1/tag-automations':'/v1/tag-automations/:id',...auth,...(method==='POST'?{}:{schema:{params:idParams}}),handler:async(request,reply)=>{
    const key=assertIdempotencyKey(request.headers['idempotency-key']);
    const result=await withIdentity(context,request,sessionRequirement,({security,session,identity})=>guarded(()=>automations(security).save(session,identity,request.params.id??null,request.body,method==='POST'?null:metadataRevision(request.headers['if-match']),key,{requestId:request.id})));
    if(result instanceof Refusal)throw result;return reply.code(method==='POST'?201:200).header('etag',`"${result.revision}"`).send(result);
  }});
  app.delete<{Params:{id:string}}>('/v1/tag-automations/:id',{...auth,schema:{params:idParams}},async(request,reply)=>{
    const key=assertIdempotencyKey(request.headers['idempotency-key']),revision=metadataRevision(request.headers['if-match']);
    const result=await withIdentity(context,request,sessionRequirement,({security,session,identity})=>guarded(()=>automations(security).remove(session,identity,request.params.id,revision,key,{requestId:request.id})));
    if(result instanceof Refusal)throw result;return reply.send(result);
  });
  // DAT-248 (GOV-10): Dry run of the creation wizard; does not record tags, execution or rule.
  app.post('/v1/tag-automations::dry-run',auth,async request=>{
    const result=await withIdentity(context,request,sessionRequirement,({security,session,identity})=>guarded(()=>automations(security).dryRun(session,identity,request.body,{requestId:request.id})));
    if(result instanceof Refusal)throw result;return result;
  });
  app.post<{Params:{id:string}}>('/v1/tag-automations/:id/run',{...auth,schema:{params:idParams}},async request=>{
    const key=assertIdempotencyKey(request.headers['idempotency-key']);
    const result=await withIdentity(context,request,sessionRequirement,({security,session,identity})=>guarded(()=>automations(security).run(session,identity,request.params.id,key,{requestId:request.id})));
    if(result instanceof Refusal)throw result;return result;
  });
}};
export default governance;
