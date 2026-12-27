import {McpServer} from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import {WorkspaceClient,DatacubeError,collect,redact} from '@datacube/sdk';
import type {ActionInputs,ObjectRef,ResultPage} from '@datacube/sdk';
import {mcpStrings as text} from './mcp-strings.ts';
import {CLI_USER_AGENT,CLI_VERSION} from './version.ts';

const MiB=1024**2;
const id=z.string().min(1).max(256);
const limit=z.number().int().min(1).max(20).default(20);
const rowLimit=z.number().int().min(1).max(100).default(20);
class ToolFailure extends Error{readonly data:Record<string,unknown>;constructor(data:Record<string,unknown>){super(text.failed);this.data=data;}}
// Explicit TypedValue subset; resource references are never accepted from the template.
const value=z.discriminatedUnion('type',[
 z.strictObject({type:z.literal('string'),value:z.string().max(16000)}),
 z.strictObject({type:z.literal('integer'),value:z.string().regex(/^-?(0|[1-9][0-9]*)$/).max(100)}),
 z.strictObject({type:z.literal('decimal'),value:z.string().regex(/^-?(0|[1-9][0-9]*)(\.[0-9]+)?$/).max(100)}),
 z.strictObject({type:z.literal('double'),value:z.string().regex(/^-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?$/).max(32)}),
 z.strictObject({type:z.literal('boolean'),value:z.boolean()}),
 z.strictObject({type:z.literal('date'),value:z.iso.date()}),
 z.strictObject({type:z.literal('timestamp'),value:z.iso.datetime(),timezone:z.string().min(1).max(64)}),
 z.strictObject({type:z.literal('null'),value:z.null()}),
]);
const values=z.record(z.string().min(1).max(128),value).refine(v=>Object.keys(v).length<=50);

/** One identity per connection, the canonical SDK/servidor revalidates authorization on each request. */
export function createDatacubeMcp(config:{host:string;token:string}){
 const server=new McpServer({name:'datacube',version:CLI_VERSION});
 let active=false;
 function tool<S extends z.ZodObject>(name:string,description:string,schema:S,readOnly:boolean,fn:(w:WorkspaceClient,args:z.output<S>,signal:AbortSignal)=>Promise<unknown>){
  const inputSchema:z.ZodType=schema;
  server.registerTool(name,{description,inputSchema,annotations:{readOnlyHint:readOnly,idempotentHint:readOnly,destructiveHint:false,openWorldHint:false}},async(args:unknown,ctx)=>{
   const reply=(data:unknown,isError=false)=>({isError,content:[{type:'text' as const,text:redact(JSON.stringify(data),[config.token])}]});
   if(active)return reply({error:text.busy},true);
   active=true;
   const signal=ctx.mcpReq.signal;
   try{
    signal.throwIfAborted();
    const w=new WorkspaceClient({...config,env:{},userAgentSuffix:CLI_USER_AGENT,retry:{maxRetries:0},requestTimeoutMs:30_000,
     fetch:async(input,init)=>{signal.throwIfAborted();return fetch(input,{...init,redirect:'error',signal:AbortSignal.any([signal,...(init?.signal?[init.signal]:[])])});},
    });
    const result=await fn(w,schema.parse(args),signal);
    signal.throwIfAborted();
    if(Buffer.byteLength(JSON.stringify(result))>MiB)return reply({error:text.large},true);
    return reply(result);
   }catch(error){
    // No provider, stack, Query or error credentials details returned.
    return reply({error:text.failed,...(error instanceof ToolFailure?error.data:error instanceof DatacubeError?{status:error.status,code:error.code,requestId:error.requestId}:{})},true);
   }finally{active=false;}
  });
 }
 tool('datacube_catalog_search',text.catalog,z.strictObject({q:z.string().max(256).optional(),limit}),true,(w,a)=>w.search.query({...a,types:'catalog,schema,table,dataset'}));
 tool('datacube_table_get',text.table,z.strictObject({fullName:id}),true,(w,a)=>w.tables.get(a.fullName));
 tool('datacube_object_types',text.types,z.strictObject({q:z.string().max(256).optional(),limit}),true,(w,a)=>collect(w.objectTypes.list({...a,maxItems:a.limit})));
 tool('datacube_objects_query',text.objects,z.strictObject({typeId:id,q:z.string().max(256).optional(),limit}),true,(w,a)=>collect(w.objects.list(a.typeId,{q:a.q,limit:a.limit,maxItems:a.limit})));
 tool('datacube_object_get',text.object,z.strictObject({id}),true,(w,a)=>w.objects.get(a.id));
 tool('datacube_action_get',text.action,z.strictObject({id}),true,(w,a)=>w.actionDefinitions.get(a.id));
 tool('datacube_action_propose',text.propose,z.strictObject({definitionId:id,requestKey:z.string().regex(/^[A-Za-z0-9._:-]{1,80}$/),values:values.default({}),objects:z.record(z.string().min(1).max(128),z.union([id,z.array(id).min(1).max(20)])).default({}).refine(v=>Object.keys(v).length<=20),readObjectIds:z.array(id).max(20).default([])}),false,async(w,a,signal)=>{
  const definition=await w.actionDefinitions.get(a.definitionId);
  if(!definition.rules&&Object.keys(a.objects).length)throw new Error('object bindings require rule-based action');
  const ids=[...new Set([...a.readObjectIds,...Object.values(a.objects).flat()])];
  if(ids.length>20)throw new Error('object limit');
  const refs=new Map<string,ObjectRef>();
  for(const objectId of ids){signal.throwIfAborted();refs.set(objectId,(await w.objects.get(objectId)).object);}
  const inputs:ActionInputs={...a.values};
  for(const [key,binding] of Object.entries(a.objects)){
   if(Object.hasOwn(a.values,key))throw new Error('duplicate parameter');
   inputs[key]=Array.isArray(binding)?{objects:binding.map(objectId=>refs.get(objectId)!)}:{object:refs.get(binding)!};
  }
  signal.throwIfAborted();
  return w.actionProposals.create({definition:definition.ref,input:definition.rules?{}:a.values,readSet:[...refs.values()],...(definition.rules?{inputs:[inputs]}:{})},{idempotencyKey:a.requestKey});
 });
 tool('datacube_sql_query',text.sql,z.strictObject({statement:z.string().min(1).max(16000),catalog:id.optional(),schema:id.optional(),limit:rowLimit}),false,async(w,a,signal)=>{
  const execution=await w.sql.execute({statement:a.statement,...(a.catalog||a.schema?{context:{catalog:a.catalog,schema:a.schema}}:{})});
  const identity={queryId:execution.query.ref.id,runId:execution.run.ref.id};
  try{
   const run=await execution.wait({timeoutMs:60_000,signal});
   if(run.state!=='succeeded')throw new ToolFailure({...identity,state:run.state});
   signal.throwIfAborted();
   return {...identity,state:run.state,page:await execution.result({limit:a.limit})};
  }catch(error){if(error instanceof ToolFailure)throw error;throw new ToolFailure({...identity,state:'unknown'});}
 });
 tool('datacube_sql_result',text.result,z.strictObject({runId:id,limit:rowLimit,cursor:z.string().max(4096).optional()}),true,async(w,a,signal)=>{
  const run=await w.runs.get(a.runId);signal.throwIfAborted();
  return {runId:run.ref.id,state:run.state,...(run.state==='succeeded'?{page:await w.apiClient.do<ResultPage>('GET',`/v1/results/${encodeURIComponent(a.runId)}`,{query:{limit:a.limit,cursor:a.cursor}})}:{})};
 });
 return server;
}
