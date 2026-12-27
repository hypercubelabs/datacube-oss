import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { CustomConnection, CustomConnectionPage, CustomConnector, CustomConnectorPage } from '@datacube/contracts-ts';
import { assertIdempotencyKey, Denied, unwrap } from '@datacube/catalog';
import { Refusal } from '@datacube/contracts-ts';
import { createRunsService } from '@datacube/runs';
import { managedVault } from '@datacube/secrets';
import { createVolumesService } from '@datacube/volumes';
import { createCustomConnectorService } from '../../../ingestion/src/custom-service.ts';
import { createCustomSchedules } from '../../../ingestion/src/custom-schedules.ts';
import { createCustomRunService } from '../../../ingestion/src/custom-run.ts';
import { destinationsFromEnv } from '../../../ingestion/src/database-egress.ts';
import { OAUTH_ORIGIN_ENV, createManagedOAuthService, managedOAuthSpecOf } from '../../../ingestion/src/managed-oauth.ts';
import type { WithScope } from '../../../ingestion/src/managed-oauth.ts';
import { managedRegistry } from '../../../ingestion/src/managed-specs.ts';
import { parseCustomConnectorSpec } from '../ingestion/custom-spec.ts';
import type { ApiContext } from '../module.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';

const id = { type:'string',pattern:'^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$' };
const params = { type:'object',required:['id'],properties:{id},additionalProperties:false } as const;
const pagination = { type:'object',additionalProperties:false,properties:{
  limit:{type:'string',pattern:'^[0-9]{1,3}$'},cursor:{type:'string',minLength:1,maxLength:2048},
} } as const;
type Query = { limit?: string; cursor?: string };
const query = (input: Query) => ({
  ...(input.limit !== undefined ? {limit:Number(input.limit)} : {}),
  ...(input.cursor !== undefined ? {cursor:input.cursor} : {}),
});
const trace = (request: FastifyRequest) => ({requestId:request.id});
function revision(value: unknown) {
  const parsed = typeof value === 'string' ? /^"([1-9][0-9]{0,8})"$/.exec(value) : null;
  if (!parsed) throw new Refusal(400,'invalid_schema',[{field:'if-match',reason:value===undefined?'required':'invalid'}]);
  return Number(parsed[1]);
}
function available<T>(value: T | null): T {
  if (!value) throw new Refusal(503,'dependency_unavailable');
  return value;
}

export function registerCustomConnectors(app: FastifyInstance, context: ApiContext) {
  const security = context.security;
  const volumes = security?.catalog && security.storage ? createVolumesService({catalog:security.catalog,policy:security.policy,s3:security.storage.s3}) : null;
  // OAuth U2M of managed connectors (DAT-248, slice 4): `managed.*` narrow safe, public origin of the installation, same output gateway of MCP.
  const oauth = security?.catalog && context.secrets ? createManagedOAuthService({
    vault:managedVault(context.secrets), secrets:context.secrets, origin:process.env[OAUTH_ORIGIN_ENV]??null,
    ...(process.env.DATACUBE_MCP_EGRESS_PROXY ? {client:{proxy:process.env.DATACUBE_MCP_EGRESS_PROXY}} : {}), ...context.managedOauth,
  }) : null;
  const connectors = security?.catalog ? createCustomConnectorService({
    policy:security.policy, destinations:destinationsFromEnv(process.env), ...(oauth ? {oauth} : {}),
    enabled:process.env.DATACUBE_DATABASE_CONNECTORS==='on'&&process.env.DATACUBE_CUSTOM_CONNECTORS==='on',
    parseSpec:parseCustomConnectorSpec,
    ...(context.secrets ? {secrets:context.secrets} : {}),
    ...(volumes ? {
      verifyHl7Volume:async (s,i,volume,directory,ctx) => {
        const result = await volumes.listHl7Arrivals(s,i,volume,directory,{revision:0,path:''},ctx);
        return Array.isArray(result) ? true : result;
      },
      verifyLibrary:async(s,i,library,ctx)=>{
      const file=unwrap(await volumes.readFile(s,i,library.volume,library.path,ctx));
      if(file.bytes.byteLength>768*1024)throw new Refusal(422,'quota_exceeded');
      return {...library,revision:file.revision,sha256:'sha256:'+file.sha256};
    }} : {}),
  }) : null;
  const runs = connectors && security?.catalog ? createCustomRunService(connectors,security.catalog,context.runs??createRunsService({policy:security.policy})) : null;
  const auth = {onRequest:authenticate(context)};
  // Record of declarative specs (DAT-248 CON, slice 1): the screen connects the card with spec and module on; no secret in response.
  const managedEnabled=process.env.DATACUBE_DATABASE_CONNECTORS==='on'&&process.env.DATACUBE_CUSTOM_CONNECTORS==='on';
  app.get('/v1/managed-connectors',auth,r=>withIdentity(context,r,sessionRequirement,async()=>managedRegistry(managedEnabled)));
  for (const [preset, prepare] of [['fhir-r4','prepareFhir'], ['hl7-v2','prepareHl7'], ['dicomweb','prepareDicomweb'], ['kafka','prepareKafka']] as const) {
    app.post('/v1/custom-connectors/presets/'+preset, {...auth,schema:{body:{type:'object',properties:{},additionalProperties:false}}}, async(r,reply)=>{
      const key=assertIdempotencyKey(r.headers['idempotency-key']);
      const body=unwrap(await withIdentity(context,r,sessionRequirement,({session,identity})=>available(connectors)[prepare](session,identity,key,trace(r))));
      return reply.code(201).header('etag','"'+body.ref.version+'"').header('location','/v1/custom-connectors/'+body.ref.id).send(body);
    });
  }
  // Runtime rest managed connector (DAT-248, slice 3): records the internal definition directed by spec; the connection follows in /v1/custom-connections.
  app.post<{Params:{id:string}}>('/v1/managed-connectors/:id/prepare',{...auth,schema:{params,body:{type:'object',properties:{},additionalProperties:false}}},async(r,reply)=>{
    const key=assertIdempotencyKey(r.headers['idempotency-key']);
    const body=unwrap(await withIdentity<CustomConnector | Denied>(context,r,sessionRequirement,({session,identity})=>available(connectors).prepareManaged(session,identity,r.params.id,key,trace(r))));
    return reply.code(201).header('etag','"'+body.ref.version+'"').header('location','/v1/custom-connectors/'+body.ref.id).send(body);
  });
  for (const [path,register,list,get] of [
    ['custom-connectors','register','listConnectors','getConnector'],
    ['custom-connections','createConnection','listConnections','getConnection'],
  ] as const) {
    app.get<{Querystring:Query}>('/v1/'+path,{...auth,schema:{querystring:pagination}},r=>
      withIdentity<CustomConnectorPage | CustomConnectionPage>(context,r,sessionRequirement,({session,identity})=>available(connectors)[list](session,identity,query(r.query),trace(r))));
    app.post('/v1/'+path,auth,async(r,reply)=>{
      const key=assertIdempotencyKey(r.headers['idempotency-key']);
      const body=unwrap(await withIdentity<CustomConnector | CustomConnection | Denied>(context,r,sessionRequirement,({session,identity})=>available(connectors)[register](session,identity,r.body,key,trace(r))));
      return reply.code(201).header('etag',`"${body.ref.version}"`).header('location','/v1/'+path+'/'+body.ref.id).send(body);
    });
    app.get<{Params:{id:string}}>('/v1/'+path+'/:id',{...auth,schema:{params}},async(r,reply)=>{
      const body=unwrap(await withIdentity<CustomConnector | CustomConnection | Denied>(context,r,sessionRequirement,({session,identity})=>available(connectors)[get](session,identity,r.params.id,trace(r))));
      return reply.header('etag',`"${body.ref.version}"`).send(body);
    });
  }
  // OAuth connection (slice 4): status for anyone reading the connection; app, start and disconnect only for admin (refused). No response brings secret or token.
  const oauthScope = async (session: Parameters<Parameters<WithScope>[0]>[0]['session'], identity: Parameters<Parameters<WithScope>[0]>[0]['identity'], id: string, ctx: {requestId:string}) => {
    const connection = await available(connectors).requireConnection(session,identity,id,ctx);
    if (connection instanceof Denied) return connection;
    const declaration = await available(connectors).requireConnector(session,identity,connection.connector_id,ctx);
    if (declaration instanceof Denied) return declaration;
    const spec = managedOAuthSpecOf(declaration);
    if (!spec) throw new Refusal(404,'not_found');
    return {connection,spec};
  };
  app.get<{Params:{id:string}}>('/v1/custom-connections/:id/oauth',{...auth,schema:{params}},async r=>
    unwrap(await withIdentity(context,r,sessionRequirement,async({session,identity})=>{const scope=await oauthScope(session,identity,r.params.id,trace(r));return scope instanceof Denied?scope:available(oauth).status(session,identity,scope.connection,scope.spec);})));
  app.put<{Params:{id:string}}>('/v1/custom-connections/:id/oauth/app',{...auth,schema:{params}},async r=>
    unwrap(await withIdentity(context,r,sessionRequirement,async({session,identity})=>{const scope=await oauthScope(session,identity,r.params.id,trace(r));return scope instanceof Denied?scope:available(oauth).putApp(session,identity,scope.connection,scope.spec,r.body,trace(r));})));
  app.get<{Params:{id:string}}>('/v1/custom-connections/:id/oauth/start',{...auth,schema:{params}},async r=>
    unwrap(await withIdentity(context,r,sessionRequirement,async({session,identity})=>{const scope=await oauthScope(session,identity,r.params.id,trace(r));return scope instanceof Denied?scope:available(oauth).start(session,identity,scope.connection,scope.spec,trace(r));})));
  const scoped=(r:FastifyRequest):WithScope=>fn=>withIdentity(context,r,sessionRequirement,({session,identity})=>fn({session,identity}));
  app.delete<{Params:{id:string}}>('/v1/custom-connections/:id/oauth',{...auth,schema:{params}},async r=>{
    const controller=new AbortController();r.raw.socket?.once('close',()=>controller.abort());
    // First the visibility of the connection (404 for those who do not read it); the disconnection itself runs in three steps (read, revoke in the provider, delete).
    unwrap(await withIdentity(context,r,sessionRequirement,async({session,identity})=>{const scope=await oauthScope(session,identity,r.params.id,trace(r));return scope instanceof Denied?scope:{ok:true};}));
    return available(oauth).disconnect(scoped(r),r.params.id,trace(r),controller.signal);
  });
  // Provider return: browser route (one redirect_uri per installation), outside API token. Status is checked before any change.
  const callbackQuery={type:'object',properties:{code:{type:'string',maxLength:2048},state:{type:'string',maxLength:512},error:{type:'string',maxLength:200},scope:{type:'string',maxLength:1024},authuser:{type:'string',maxLength:20},prompt:{type:'string',maxLength:40},hd:{type:'string',maxLength:200},error_description:{type:'string',maxLength:500},error_uri:{type:'string',maxLength:500},session_state:{type:'string',maxLength:200},admin_consent:{type:'string',maxLength:10},tenant:{type:'string',maxLength:200}},additionalProperties:false} as const;
  app.get<{Querystring:{code?:string;state?:string;error?:string}}>('/v1/managed-connectors/oauth/callback',{...auth,schema:{querystring:callbackQuery}},async(r,reply)=>{
    const controller=new AbortController();r.raw.socket?.once('close',()=>controller.abort());
    const wantsJson=String(r.headers.accept??'').includes('application/json')&&!String(r.headers.accept).includes('text/html');
    const query={...(r.query.code?{code:r.query.code}:{}),...(r.query.state?{state:r.query.state}:{}),...(r.query.error?{error:r.query.error}:{})};
    let outcome:Awaited<ReturnType<NonNullable<typeof oauth>['complete']>>;
    try { outcome=await available(oauth).complete(scoped(r),query,trace(r),controller.signal); }
    catch(error){
      // Those asking for JSON receive Problem. Browser: Every error returns to the screen with closed code (reason) and, when the connection is already
      // known, to her screen; never the provider text or order parameters. Unexpected error is recorded and turns internal_error.
      if(wantsJson)throw error;
      if(!(error instanceof Refusal))r.log.error({err:error},'managed oauth callback failed');
      const code=error instanceof Refusal?error.code:'internal_error';
      const back=(error as {oauthReturn?:{specId:string;connectionId:string}}).oauthReturn;
      const target=back?`source=${encodeURIComponent(back.specId)}&connection=${encodeURIComponent(back.connectionId)}&`:'';
      return reply.redirect(`/#/data-ingestion?${target}oauth=failed&reason=${encodeURIComponent(code)}`,302);
    }
    if(wantsJson)return outcome.result;
    return reply.redirect(`/#/data-ingestion?source=${encodeURIComponent(outcome.specId)}&connection=${encodeURIComponent(outcome.connectionId)}&oauth=${outcome.result.connected?'connected':'denied'}`,302);
  });
  for(const [path,kind] of [['test','list'],['describe','describe'],['ingestions','ingest']] as const) {
    app.post<{Params:{id:string}}>('/v1/custom-connections/:id/'+path,{...auth,schema:{params}},async(r,reply)=>{
      const key=assertIdempotencyKey(r.headers['idempotency-key']), expected=revision(r.headers['if-match']);
      unwrap(await withIdentity(context,r,sessionRequirement,({session,identity})=>available(runs).refreshOAuth(session,identity,r.params.id,trace(r))));
      const body=unwrap(await withIdentity(context,r,sessionRequirement,({session,identity})=>available(runs).submit(session,identity,r.params.id,kind,r.body,key,expected,trace(r))));
      return reply.code(202).header('location','/v1/custom-ingestions/'+body.ref.id).send(body);
    });
  }
  app.get<{Params:{id:string}}>('/v1/custom-ingestions/:id',{...auth,schema:{params}},async r=>
    unwrap(await withIdentity(context,r,sessionRequirement,({session,identity})=>available(runs).get(session,identity,r.params.id,trace(r)))));
  const schedules=connectors&&runs?createCustomSchedules(connectors,runs):null;
  if(schedules)(context.schedulables??=[]).push({kind:'custom-connectors',tick:session=>schedules.tick(session)});
  app.get<{Querystring:Query}>('/v1/custom-schedules',{...auth,schema:{querystring:pagination}},r=>
    withIdentity(context,r,sessionRequirement,({session,identity})=>available(schedules).list(session,identity,query(r.query),trace(r))));
  app.post('/v1/custom-schedules',auth,async(r,reply)=>{
    const key=assertIdempotencyKey(r.headers['idempotency-key']);
    const body=unwrap(await withIdentity(context,r,sessionRequirement,({session,identity})=>available(schedules).create(session,identity,r.body,key,trace(r))));
    return reply.code(201).header('etag','"'+body.revision+'"').header('location','/v1/custom-schedules/'+body.ref.id).send(body);
  });
  app.get<{Params:{id:string}}>('/v1/custom-schedules/:id',{...auth,schema:{params}},async(r,reply)=>{
    const body=unwrap(await withIdentity(context,r,sessionRequirement,({session,identity})=>available(schedules).get(session,identity,r.params.id,trace(r))));
    return reply.header('etag','"'+body.revision+'"').send(body);
  });
  const empty={type:'object',additionalProperties:false,properties:{}} as const;
  for(const [path,state] of [['pause','paused'],['resume','active']] as const)
    app.post<{Params:{id:string}}>('/v1/custom-schedules/:id/'+path,{...auth,schema:{params,body:empty}},async(r,reply)=>{
      const key=assertIdempotencyKey(r.headers['idempotency-key']), expected=revision(r.headers['if-match']);
      const body=unwrap(await withIdentity(context,r,sessionRequirement,({session,identity})=>available(schedules).setState(session,identity,r.params.id,state,expected,key,trace(r))));
      return reply.header('etag','"'+body.revision+'"').send(body);
    });
  return {connectors,runs};
}
