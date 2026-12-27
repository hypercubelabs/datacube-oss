// K-A: HS2 is a protocol adapter; identity, SQL, execution and results preserve their owners.
import { workspaceOption } from '../../../settings/src/service.ts';
import { createHash, randomUUID } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { Denied, unwrap } from '@datacube/catalog';
import { Refusal, assertValid } from '@datacube/contracts-ts';
import { createQueriesService } from '@datacube/queries';
import { createRunsService } from '@datacube/runs';
import { idPattern } from '@datacube/db';
import { isApiToken } from '../../../identity/src/api-tokens.ts';
import type { ApiModule } from '../module.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';
import { connectionDetails } from '../sql-gateway-config.ts';
import { sqlMetadata } from '../sql-gateway-metadata.ts';
import { createGateway } from '../sql-gateway/gateway.ts';
import { withoutLeadingComments } from '../sql-gateway/hive-sql.ts';
import { decodeRequest, encodeReply, WireRefusal, errorResponse, errorStatus } from '../sql-gateway/wire.ts';

const params={type:'object',properties:{id:{type:'string',pattern:idPattern.source}},required:['id'],additionalProperties:false};
const take=<T>(r:{ok:true;value:T}|{ok:false;refusal:Refusal}):T=>{if(!r.ok)throw r.refusal;return r.value;};
/** The generic envelope does not replace the scopes of the operations it multiplexes. */
export function sqlRpcRoutes(method:string,request?:{fetchType?:unknown}):ReadonlyArray<readonly [string,string]> {
  const routes:Array<readonly [string,string]>=[['GET','/v1/compute-pools/pool']];
  if(method==='OpenSession')routes.push(['GET','/v1/catalogs/workspace/schemas/default']);
  else if(method==='ExecuteStatement')routes.push(['POST','/v1/queries:save'],['POST','/v1/queries'],['GET','/v1/tables/workspace/default/table']);
  // Operation log (FetchResults with fetchType 1): is the state of run, the same scope as GetOperationStatus.
  else if(method==='FetchResults'&&request?.fetchType===1)routes.push(['GET','/v1/runs/run']);
  else if(['FetchResults','GetResultSetMetadata','GetCatalogs','GetSchemas','GetTables','GetColumns','GetTableTypes','GetTypeInfo'].includes(method))routes.push(['GET','/v1/results/result']);
  else if(method==='GetOperationStatus')routes.push(['GET','/v1/runs/run']);
  else if(['CancelOperation','CloseOperation','CloseSession'].includes(method))routes.push(['POST','/v1/runs/run/cancel']);
  return routes;
}
/** JDBC HTTP Basic transports PAT, never account password or customer-chosen identity. */
export function sqlAuthorization(request:Pick<FastifyRequest,'headers'>) {
  const auth=request.headers.authorization;
  if(!auth?.startsWith('Basic '))return;
  const value=auth.slice(6);if(value.length>16384||!/^[A-Za-z0-9+/]+={0,2}$/.test(value))throw new Refusal(401,'unauthenticated');
  const decoded=Buffer.from(value,'base64').toString('utf8'),split=decoded.indexOf(':');
  if(split<1||decoded.slice(0,split)!=='token')throw new Refusal(401,'unauthenticated');
  const bearer='Bearer '+decoded.slice(split+1);
  if(!isApiToken(bearer))throw new Refusal(401,'unauthenticated');
  request.headers.authorization=bearer;
}

const sqlGateway:ApiModule={name:'sql-gateway',register(app,context){
  const gateway=createGateway();
  const expiry=setInterval(gateway.sweep,60_000).unref();
  app.addHook('onClose',async()=>{clearInterval(expiry);});
  const runs=context.runs??(context.security?createRunsService({policy:context.security.policy}):undefined);
  const catalog=context.security?.catalog;
  const queries=runs&&catalog&&context.security?createQueriesService({runs,catalog,policy:context.security.policy}):undefined;
  app.get<{Params:{id:string}}>('/v1/compute-pools/:id/connection',{onRequest:authenticate(context),schema:{params}},async(request,reply)=>{
    const outcome=await withIdentity(context,request,sessionRequirement,async({session,identity})=>{
      if(!runs)throw new Refusal(503,'dependency_unavailable');
      const found=await runs.connectionPool(session,identity,request.params.id,{requestId:request.id});
      if(!found.ok)return found;
      return {ok:true as const,value:{details:connectionDetails(context.sqlGateway,found.value.pool.ref.id),revision:found.value.revision}};
    });
    const result=take(outcome);return reply.header('ETag',`"${result.revision}"`).send(assertValid('ComputeConnection',result.details));
  });
  app.addContentTypeParser(['application/x-thrift','application/vnd.apache.thrift.binary'],{parseAs:'buffer',bodyLimit:1048576},(_request,body,done)=>done(null,body));
  app.post<{Params:{id:string}}>('/v1/compute-pools/:id/sql',{onRequest:async request=>{sqlAuthorization(request);await authenticate(context)(request);},schema:{params},bodyLimit:1048576},async(request,reply)=>{
    if(!runs||!catalog||!queries||!context.sqlGateway)throw new Refusal(422,'capability_unsupported');
    let call:ReturnType<typeof decodeRequest>;
    try{call=decodeRequest(request.body as Buffer);}catch{throw new Refusal(400,'invalid_schema');}
    // Hive JDBC polls aggressively; pace only the poll outside identity/DB work.
    // The following withIdentity call still reauthorizes the operation normally.
    if(call.method==='GetOperationStatus')await new Promise<void>(resolve=>setTimeout(resolve,1000));
    // Method that the gateway does not answer: the Thrift response of a HiveServer2 (Method error or UNKNOWN_METHOD), after the accreditation and CAN USE of the pool.
    if(call.reply){
      const answer=call.reply;
      const allowed=take(await withIdentity(context,request,sessionRequirement,async({session:s,identity:i})=>{const access=await runs.connectionPool(s,i,request.params.id,{requestId:request.id});return access.ok?{ok:true as const,value:answer}:access;},sqlRpcRoutes('GetInfo')));
      return reply.type('application/x-thrift').send(allowed);
    }
    let staged:Awaited<ReturnType<typeof gateway.handle>>|undefined;
    try{
      const body=await withIdentity(context,request,sessionRequirement,async scope=>{
        const {session:s,identity:i}=scope,c={requestId:request.id};
        const access=await runs.connectionPool(s,i,request.params.id,c);if(!access.ok)return access;
        const pool=access.value.pool;
        const binding=createHash('sha256').update(JSON.stringify([s.tenantId,i.principal.workspaceId,i.principal.subjectId,i.principal.subjectKind,request.headers.authorization])).digest('hex');
        const ports={
          async execute(sql:string,sqlContext:{catalog:string;schema:string},timeoutSeconds:number){
            if(typeof sql!=='string'||sql.length>100000||!/^(select|with)\b/i.test(withoutLeadingComments(sql)))throw new Refusal(422,'capability_unsupported');
            const id='sample-gateway-'+randomUUID();
            const saved=unwrap(await queries.save(s,i,{queryId:id,sql,dialect:'duckdb',parameters:null,datasets:[],context:sqlContext},id,{...c,internal:true}));
            const timeout=timeoutSeconds===undefined||timeoutSeconds===0?pool.budget.timeoutSeconds:Number(timeoutSeconds);
            if(!Number.isSafeInteger(timeout)||timeout<1)throw new Refusal(400,'invalid_schema');
            const budget={...pool.budget,timeoutSeconds:Math.min(timeout,pool.budget.timeoutSeconds,3600),egressHosts:[]};
            const run=take(await queries.run(s,i,{query:saved.ref,parameters:{},budget},id,{...c,computePoolId:pool.ref.id})).run;
            return {id:run.ref.id,state:run.state};
          },
          async status(id:string){const run=take(await runs.getRun(s,i,id,c));return {state:run.state,errorCode:run.failure?.code};},
          async result(id:string,cursor?:string,limit=100){return unwrap(await catalog.readResult(s,i,id,{limit:Math.min(limit,100),...cursor?{cursor}:{}},c));},
          async cancel(id:string){const run=take(await runs.getRun(s,i,id,c));if(['succeeded','failed','canceled','expired'].includes(run.state))return;take(await runs.cancel(s,i,id,{reason:'user',expectedRevision:run.revision},{...c,key:'hs2-cancel-'+id,ifMatch:run.revision}));},
          metadata:(method:string,req:Record<string,unknown>)=>sqlMetadata(catalog,scope,method,req,request.id),
          async checkSchema(cat:string,schema:string){unwrap(await catalog.getSchemaMetadata(s,i,cat,schema,c));},
          defaultCatalog:()=>workspaceOption(s,i.principal.workspaceId,'defaultCatalog'),
        };
        const subject=JSON.stringify([i.principal.subjectKind,i.principal.subjectId]);
        staged=await gateway.handle(call,{tenantId:s.tenantId,subject,binding,poolId:pool.ref.id,ports});
        // Serialization is part of the transaction: if it exceeds budget, does not publish cursor/handle.
        return {ok:true as const,value:encodeReply(call.method,call.sequenceId,staged.response)};
      },sqlRpcRoutes(call.method,call.request as {fetchType?:unknown}));
      const encoded=take(body);staged?.commit();return reply.type('application/x-thrift').send(encoded);
    }catch(error){
      staged?.abort();
      if(error instanceof WireRefusal)return reply.type('application/x-thrift').send(encodeReply(call.method,call.sequenceId,errorResponse(call.method,errorStatus(error.message,error.sqlState))));
      throw error;
    }
  });
}};
export default sqlGateway;
