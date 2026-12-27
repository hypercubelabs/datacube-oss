import {randomUUID} from 'node:crypto';
import {record} from '@datacube/audit';
import {Denied,hidden,assertIdempotencyKey,beginIdempotent,finishIdempotent,liveDomains,assertCertificationAssignment,certificationKey} from '@datacube/catalog';
import type {CatalogContext} from '@datacube/catalog';
import {Refusal,assertValid,digest,isValid} from '@datacube/contracts-ts';
import type {RegisteredModel,RegisteredModelRequest,RegisteredModelCommand,RegisteredModelVersionRequest,RegisteredModelVersion,RegisteredModelVersionPage,RegisteredModelPage,RegisteredModelDetail,ModelEndpoint,ModelPredictionResult,RegisteredModelTracePage,RegisteredModelEventPage,RegisteredModelEvent} from '@datacube/contracts-ts';
import type {TenantSession} from '@datacube/db';
import {workspaceActorExists} from '@datacube/identity';
import type {ResolvedIdentity} from '@datacube/identity';
import {currentPolicyVersion} from '@datacube/policy';
import {signCursor,verifyCursor} from '@datacube/search';
import {modelRow,versionRow,modelRef,versionRef,modelDto} from './model-store.ts';
import type {ModelRow,VersionRow} from './model-store.ts';
import {readableModelSource} from './model-source.ts';
import {recordModelTrace,listModelTraces} from './model-traces.ts';
import {endpointId,endpointRef,findEndpoint,portableArtifact,portableSignature,predict,storePortableArtifact} from './model-endpoints.ts';
import {locks,namespace,permit} from './model-namespace.ts';
import {indexModel,indexNamespaceModels} from './model-search.ts';
import type {Dependencies} from './model-namespace.ts';
export type {Dependencies as ModelsOptions};
const invalid=(field='body')=>new Refusal(400,'invalid_schema',[{field,reason:'invalid'}]);
const conflict=()=>new Refusal(409,'revision_conflict');
const namePair=/^[a-z0-9][a-z0-9_]{0,62}\.[a-z0-9][a-z0-9_]{0,62}$/;
export type ModelListQuery={registry:'catalog';q?:string;trash?:boolean;mine?:boolean;owner?:string;sort?:'relevance'|'name'|'modified';schema?:string;location?:string;certification?:'certified'|'deprecated';domain?:string;tag?:string;limit?:number;cursor?:string};
type ModelEvent={kind:RegisteredModelEvent["kind"];version:number|null;detail:Record<string,unknown>};
/** Activity log event (DAT-248, MLX-11). Only who, when and what changed (alias, version, owner); never tag content or description. */
const recordEvent=(s:TenantSession,ws:string,id:string,actor:string,e:ModelEvent)=>s.query('INSERT INTO tess.registered_model_events(tenant_id,workspace_id,model_id,version_no,kind,actor,detail) VALUES($1,$2,$3,$4,$5,$6,$7)',[s.tenantId,ws,id,e.version,e.kind,actor,JSON.stringify(e.detail)]);
const safeName=(name:string)=>name===name.trim()&&!!name&&!/[./\\\u0000-\u001f\u007f]/u.test(name)&&name.length<=128;
type JobScope=[TenantSession,ResolvedIdentity];
interface DeploymentJobs {
 read(...args:[...JobScope,id:string,ctx:CatalogContext]):Promise<{id:string;name:string}|null>;
 canConfigure(...args:[...JobScope,id:string]):Promise<boolean>;
 start(...args:[...JobScope,id:string,modelId:string,number:number,ctx:CatalogContext]):Promise<string>;
 run(...args:[...JobScope,id:string,runId:string,ctx:CatalogContext]):Promise<{jobId:string;runId:string;state:string}|null>;
}
export function createRegisteredModelsService(d:Dependencies,jobs?:DeploymentJobs){
 const now=d.now??(()=>new Date());
 async function canConfigureDeployment(s:TenantSession,i:ResolvedIdentity,row:ModelRow){
  return !!jobs&&!i.delegate&&(!row.deployment_job_id||row.owner_subject_id===i.principal.subjectId||await jobs.canConfigure(s,i,row.deployment_job_id));
 }
 d.catalog.registerNamespaceDependent('registered-models',{
 async afterRename(s,i,scope,next,ctx){
  const ws=ctx.catalogScope?.storageWorkspaceId??i.principal.workspaceId;
  // The generation even distinguishes ancient records in Trash from another schema with the same name.
  await s.query(`UPDATE tess.registered_models m SET catalog_name=d.catalog_name,schema_name=d.schema_name,namespace_ref=jsonb_set(m.namespace_ref,'{id}',to_jsonb(d.catalog_name||'.'||d.schema_name)),revision=m.revision+1,updated_at=clock_timestamp() FROM dados.schemas d WHERE m.tenant_id=$1 AND m.workspace_id=$2 AND m.registry='catalog' AND m.catalog_name=$3 AND ($4::text IS NULL OR m.schema_name=$4) AND d.tenant_id=m.tenant_id AND d.workspace_id=m.workspace_id AND d.namespace_generation::text=m.namespace_generation AND d.catalog_name=$5 AND ($6::text IS NULL OR d.schema_name=$6)`,[s.tenantId,ws,scope.catalog,scope.schema??null,scope.schema?scope.catalog:next,scope.schema?next:null]);
  await indexNamespaceModels(s,ws,scope.schema?scope.catalog:next,scope.schema?next:null);
 },
 async beforeDelete(s,i,scope,force,ctx){
  const ws=ctx.catalogScope?.storageWorkspaceId??i.principal.workspaceId;
  const rows=(await s.query<{model_id:string}>("SELECT model_id FROM tess.registered_models WHERE tenant_id=$1 AND workspace_id=$2 AND registry='catalog' AND catalog_name=$3 AND ($4::text IS NULL OR schema_name=$4) AND deleted_at IS NULL ORDER BY model_id FOR UPDATE",[s.tenantId,ws,scope.catalog,scope.schema??null])).rows;
  if(rows.length&&!force)throw new Refusal(409,'revision_conflict',[{field:'force',reason:'required'}]);
  for(const row of rows){await s.query('UPDATE tess.registered_models SET deleted_at=clock_timestamp(),deleted_by=$4,updated_at=clock_timestamp(),revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND model_id=$3',[s.tenantId,ws,row.model_id,i.principal.subjectId]);await record(s,{principal:i.principal,operation:'ml.model.namespace_retire',resource:{kind:'registered-model',id:row.model_id},decision:'allowed',policyVersion:ctx.namespacePolicyVersion,requestId:ctx.requestId,payload:{scope}});await indexModel(s,ws,row.model_id);}
 }});
 async function access(s:TenantSession,i:ResolvedIdentity,id:string,op:string,ctx:CatalogContext,deleted=false,lock=false){
  const row=await modelRow(s,i.principal.workspaceId,id,lock);if(!row||!!row.deleted_at!==deleted)return hidden();
  const parent=await namespace(d,s,i,row,op,ctx);if(parent instanceof Denied)return parent;
  if(op!=='read'&&(await namespace(d,s,i,row,'read',ctx) instanceof Denied||!(await permit(d,s,i,modelRef(s.tenantId,i.principal.workspaceId,row),'read',ctx)).allow))return hidden();
  const decision=await permit(d,s,i,modelRef(s.tenantId,i.principal.workspaceId,row),op,ctx);if(!decision.allow)return hidden();
  return {row,parent,decision};
 }
 async function dto(s:TenantSession,i:ResolvedIdentity,value:Exclude<Awaited<ReturnType<typeof access>>,Denied>,ctx:CatalogContext){
  const writable=!(await namespace(d,s,i,value.row,'write',ctx) instanceof Denied)&&(await permit(d,s,i,modelRef(s.tenantId,i.principal.workspaceId,value.row),'write',ctx)).allow;
  return modelDto(s,i.principal.workspaceId,value.row,value.parent.location,writable);
 }
 async function versionDto(s:TenantSession,i:ResolvedIdentity,row:ModelRow,v:VersionRow,ctx:CatalogContext):Promise<RegisteredModelVersion>{
  const ref=versionRef(s.tenantId,i.principal.workspaceId,v);
  const versionRead=await permit(d,s,i,ref,'read',ctx);
  const readable=versionRead.allow&&(v.source_ref.kind==='registered-model-version'
   ? digest(v.source_ref)===digest(ref)&&v.artifact_ref.workspaceId===ref.workspaceId&&v.artifact_ref.tenantId===ref.tenantId&&await portableArtifact(s,v.artifact_ref,v.artifact_digest)
   : await readableModelSource(d.catalog,s,i,v.source_ref,v.artifact_ref,ctx));
  return {ref,model:modelRef(s.tenantId,i.principal.workspaceId,row),number:v.version_no,state:readable?'registered':'unavailable',source:readable?v.source_ref:null,artifact:readable?v.artifact_ref:null,digest:readable?v.artifact_digest:null,signature:readable?v.signature:null,description:readable?v.description:'',tags:readable?v.tags:[],createdBy:v.created_by,createdAt:v.created_at.toISOString()};
 }
 async function resolveServing(s:TenantSession,i:ResolvedIdentity,id:string,ctx:CatalogContext,execute=false){
  if(i.delegate)return hidden();
  const ws=i.principal.workspaceId,endpoint=await findEndpoint(s,ws,id);
  if(!endpoint||execute&&!endpoint.enabled)return hidden();
  const value=await access(s,i,endpoint.model_id,execute?'execute':'read',ctx);
  if(value instanceof Denied||value.decision.rowFilterDigest!==null)return hidden();
  const row=await versionRow(s,ws,endpoint.model_id,endpoint.version_no);
  if(!row)return hidden();
  const version=await versionDto(s,i,value.row,row,ctx);
  if(!version.artifact||!version.digest)return hidden();
  const operation=execute?'execute':'read',decision=await permit(d,s,i,version.ref,operation,ctx);
  if(!decision.allow||decision.rowFilterDigest!==null)return hidden();
  const artifact=await portableArtifact(s,version.artifact,version.digest);
  if(!artifact)return hidden();
  return {endpoint,version,artifact,policyVersion:decision.policyVersion};
 }
 async function binding(s:TenantSession,i:ResolvedIdentity,filter:unknown){return {f:'registered-models',t:s.tenantId,w:i.principal.workspaceId,s:i.principal.subjectId,g:digest({groups:i.principal.groups,delegate:i.delegate}),p:await currentPolicyVersion(s,i.principal.workspaceId,d.policy.versionKey),q:digest(filter)};}
 function position(cursor:string|undefined,b:Awaited<ReturnType<typeof binding>>){return cursor?verifyCursor(d.cursorKey,'object-cursor',cursor,b,now().getTime(),{staleKeys:['p']}):0;}
 const next=(b:Awaited<ReturnType<typeof binding>>,offset:number)=>signCursor(d.cursorKey,'object-cursor',b,offset,now().getTime()+600000);
 const limitOf=(n:number|undefined)=>{const limit=n??50;if(!Number.isInteger(limit)||limit<1||limit>100)throw invalid('limit');return limit;};
 async function audit(s:TenantSession,i:ResolvedIdentity,operation:string,id:string,policyVersion:string,ctx:CatalogContext,hash:string,detail:Record<string,unknown>={}){await record(s,{principal:i.principal,operation,resource:{kind:'registered-model',id},decision:'allowed',policyVersion,requestId:ctx.requestId,payload:{digest:hash,...detail}});}
 return {
  async servingEndpoint(s:TenantSession,i:ResolvedIdentity,id:string,ctx:CatalogContext):Promise<ModelEndpoint|Denied>{
   const value=await resolveServing(s,i,id,ctx);
   if(value instanceof Denied)return value;
   return {ref:endpointRef(s,i.principal.workspaceId,value.endpoint),model:value.version.ref,artifactDigest:value.version.digest!,
    engine:'portable-cpu-v1',state:value.endpoint.enabled?'ready':'stopped',policyVersion:value.policyVersion,features:value.artifact.features};
  },
  async invokeServing(s:TenantSession,i:ResolvedIdentity,id:string,body:unknown,expected:number,key:string,ctx:CatalogContext):Promise<ModelPredictionResult|Denied>{
   const startedAt=now(),started=performance.now();
   const value=await resolveServing(s,i,id,ctx,true);
   const authorized=performance.now();
   if(value instanceof Denied)return value;
   assertIdempotencyKey(key);
   if(value.endpoint.revision!==expected)throw conflict();
   const scoring=performance.now();
   const predictions=predict(value.artifact,body);
   const scored=performance.now();
   const op='ml.model.serve.predict',hash=digest({ws:i.principal.workspaceId,id,expected,body});
   const {replay}=await beginIdempotent<{confirmed:boolean;traceId?:string}>(s,i.principal.subjectId,op,key,hash);
   if(replay)return {model:value.version.ref,predictions,...(replay.traceId?{traceId:replay.traceId}:{})};
   const traceId=randomUUID(),micros=(ms:number)=>Math.round(ms*1000);
   await recordModelTrace(s,i.principal.workspaceId,i.principal.subjectId,value.version.ref.id,value.version.number,{
    id:traceId,endpoint:endpointRef(s,i.principal.workspaceId,value.endpoint),startedAt:startedAt.toISOString(),
    rowCount:predictions.length,durationMicros:micros(scored-started),spans:[
     {name:'authorize',offsetMicros:0,durationMicros:micros(authorized-started)},
     {name:'predict',offsetMicros:micros(scoring-started),durationMicros:micros(scored-started)-micros(scoring-started)},
    ],
   });
   await record(s,{principal:i.principal,operation:'ml.model.serve.predict',resource:{kind:'model-endpoint',id},
    decision:'allowed',policyVersion:value.policyVersion,requestId:ctx.requestId,traceId,payload:{model:value.version.ref,rows:predictions.length}});
   await finishIdempotent(s,i.principal.subjectId,op,key,hash,{confirmed:true,traceId});
   return {model:value.version.ref,predictions,traceId};
  },
  async traces(s:TenantSession,i:ResolvedIdentity,id:string,number:number,traceId:string|null,ctx:CatalogContext):Promise<RegisteredModelTracePage|Denied>{
   if(i.delegate)return hidden();
   const value=await access(s,i,id,'read',ctx);
   if(value instanceof Denied||value.decision.rowFilterDigest!==null)return hidden();
   const ws=i.principal.workspaceId,row=await versionRow(s,ws,id,number);
   if(!row)return hidden();
   const version=await versionDto(s,i,value.row,row,ctx);
   const decision=await permit(d,s,i,version.ref,'read',ctx);
   if(version.state!=='registered'||!decision.allow||decision.rowFilterDigest!==null)return hidden();
   const manage=await permit(d,s,i,modelRef(s.tenantId,ws,value.row),'write',ctx);
   const canReadAll=manage.allow&&manage.rowFilterDigest===null&&!(await namespace(d,s,i,value.row,'write',ctx) instanceof Denied);
   return {items:await listModelTraces(s,ws,id,number,traceId,canReadAll?null:i.principal.subjectId)};
  },
  async list(s:TenantSession,i:ResolvedIdentity,q:ModelListQuery,ctx:CatalogContext):Promise<RegisteredModelPage>{
   const limit=limitOf(q.limit),sort=q.sort??'modified';if(q.registry!=='catalog'||(q.q?.length??0)>256||!['relevance','name','modified'].includes(sort))throw invalid('query');
   // DAT-248 (CAT-21): Schema Models tab in Catalog Explorer.
   // The filter follows the schema by id (namespace_ref), not by the name recorded in the creation: rename the schema does not lose the models.
   const schema=q.schema??null;if(schema!==null&&!namePair.test(schema))throw invalid('schema');
   // DAT-248 (MLX-08): Models screen filters (owner, location, status, tag and Discover domain).
   if(q.owner!==undefined&&!/^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,127}$/.test(q.owner))throw invalid('owner');
   if(q.location!==undefined&&!/^[a-z0-9][a-z0-9_]{0,62}(\.[a-z0-9][a-z0-9_]{0,62})?$/.test(q.location))throw invalid('location');
   if(q.certification!==undefined&&!['certified','deprecated'].includes(q.certification))throw invalid('certification');
   if(q.tag!==undefined&&(!q.tag.trim()||q.tag.length>128))throw invalid('tag');
   if(q.domain!==undefined&&(!q.domain.trim()||q.domain.length>255))throw invalid('domain');
   let namespace:string|null=null;
   if(schema!==null){const [catalogName,schemaName]=schema.split('.') as [string,string],value=await d.catalog.schemaAccess(s,i,catalogName,schemaName,'read',ctx);if(value instanceof Denied||value.ref.workspaceId!==i.principal.workspaceId)return assertValid('RegisteredModelPage',{items:[],nextCursor:null,canCreate:false});namespace=value.ref.id;}
   // Domain: Same Discover rule (domainIdsOfTags): the governed domain tag (key) or domain tag with its name.
   const domain=q.domain===undefined?null:(await liveDomains(s,i.principal.workspaceId)).find(v=>v.name.toLowerCase()===q.domain!.trim().toLowerCase())??null;
   if(q.domain!==undefined&&!domain)return assertValid('RegisteredModelPage',{items:[],nextCursor:null,canCreate:true});
   const filter={registry:q.registry,q:q.q??'',trash:!!q.trash,mine:!!q.mine,sort,limit,...(namespace?{namespace}:{}),...(q.owner?{owner:q.owner}:{}),...(q.location?{location:q.location}:{}),...(q.certification?{certification:q.certification}:{}),...(q.tag?{tag:q.tag}:{}),...(domain?{domain:domain.id}:{})};
   const b=await binding(s,i,filter);let offset=position(q.cursor,b),more=true;const items:RegisteredModel[]=[];
   const text=(q.q??'').toLowerCase(),pattern='%'+text.replace(/[\\%_]/g,'\\$&')+'%',prefix=text.replace(/[\\%_]/g,'\\$&')+'%';
   const order=sort==='name'?'lower(name),model_id':sort==='relevance'?'CASE WHEN lower(name)=$18 THEN 0 WHEN lower(name) LIKE $19 THEN 1 ELSE 2 END,owner_subject_id=$9 DESC,updated_at DESC,model_id':'updated_at DESC,model_id';
   for(let block=0;block<10&&items.length<limit&&more;block++){
    const rows=(await s.query<{model_id:string}>(`SELECT model_id FROM tess.registered_models WHERE tenant_id=$1 AND workspace_id=$2 AND registry=$3 AND (deleted_at IS NOT NULL)=$4 AND name ILIKE $5 AND (NOT $8::boolean OR owner_subject_id=$9) AND ($10::text IS NULL OR namespace_ref->>'id'=$10)
      AND ($11::text IS NULL OR owner_subject_id=$11) AND ($12::text IS NULL OR catalog_name=$12 OR catalog_name||'.'||schema_name=$12)
      AND ($13::text IS NULL OR tags @> jsonb_build_array(jsonb_build_object('key',$14::text,'value',$13::text)))
      AND ($15::text IS NULL OR EXISTS(SELECT 1 FROM jsonb_array_elements(tags) t WHERE lower(t->>'key')=lower($15)))
      AND ($16::text IS NULL OR EXISTS(SELECT 1 FROM jsonb_array_elements(tags) t WHERE t->>'key'=$16 OR (lower(t->>'key')='domain' AND lower(btrim(t->>'value'))=lower($17::text)) OR lower(t->>'key') IN ('domain:'||lower($17::text),'domain='||lower($17::text))))
      ORDER BY ${order} LIMIT $6 OFFSET $7`,[s.tenantId,i.principal.workspaceId,q.registry,!!q.trash,pattern,limit,offset,!!q.mine,i.principal.subjectId,namespace,q.owner??null,q.location??null,q.certification??null,certificationKey,q.tag?.trim()??null,domain?.tagKey??null,domain?.name??null,...(sort==='relevance'?[text,prefix]:[])])).rows;more=rows.length===limit;
    for(let at=0;at<rows.length;at++){if(items.length>=limit){more=true;break;}const row=rows[at]!;offset++;const value=await access(s,i,row.model_id,'read',ctx,!!q.trash);if(!(value instanceof Denied))items.push(await dto(s,i,value,ctx));}
   }
   // Catalog requires a qualified name: the exact authorization is made on the submission.
   return assertValid('RegisteredModelPage',{items,nextCursor:more?next(b,offset):null,canCreate:true});
  },
  async create(s:TenantSession,i:ResolvedIdentity,body:unknown,key:string,ctx:CatalogContext):Promise<RegisteredModel|Denied>{
   assertIdempotencyKey(key);if(!isValid('RegisteredModelRequest',body))throw invalid();const input=body as RegisteredModelRequest,ws=i.principal.workspaceId;
   await locks(s,i);
   let parent:ModelRow['namespace_ref'],generation:string,catalog:string|null=null,schema:string|null=null,name=input.name,location:string;const folder:string|null=null;
   // DAT-248 (E6-23): only the record of Catalog, as in the reference; the workspace was retired (migration tess/0107).
   if(input.registry!=='catalog')throw invalid('registry');
   const parts=input.name.split('.');if(parts.length!==3||!parts.every(p=>/^[a-z0-9][a-z0-9_]{0,62}$/.test(p)))throw invalid('name');[catalog,schema,name]=parts as [string,string,string];
   const value=await d.catalog.schemaAccess(s,i,catalog,schema,'write',ctx);if(value instanceof Denied||value.ref.workspaceId!==ws)return hidden();
   const read=await d.catalog.schemaAccess(s,i,catalog,schema,'read',ctx);if(read instanceof Denied)return hidden();parent=value.ref;generation=value.generation;location=catalog+'.'+schema;
   const operation='ml.model.create',hash=digest({ws,input}),started=await beginIdempotent<{id:string}>(s,i.principal.subjectId,operation,key,hash);
   if(started.replay){const value=await access(s,i,started.replay.id,'write',ctx);return value instanceof Denied?value:dto(s,i,value,ctx);}
   if((await s.query('SELECT 1 FROM tess.registered_models WHERE tenant_id=$1 AND workspace_id=$2 AND registry=$3 AND namespace_ref->>\'id\'=$4 AND lower(name)=lower($5) AND deleted_at IS NULL',[s.tenantId,ws,input.registry,parent.id,name])).rowCount)throw conflict();
   const id='rm-'+randomUUID();await s.query('INSERT INTO tess.registered_models(tenant_id,workspace_id,model_id,registry,namespace_ref,namespace_generation,catalog_name,schema_name,folder_id,name,owner_subject_id,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11)',[s.tenantId,ws,id,input.registry,parent,generation,catalog,schema,folder,name,i.principal.subjectId]);
   const decision=await permit(d,s,i,{tenantId:s.tenantId,workspaceId:ws,kind:'registered-model',id,version:'r1'},'read',ctx);
   if(!decision.allow)throw new Refusal(403,'forbidden');await indexModel(s,ws,id);await audit(s,i,operation,id,decision.policyVersion,ctx,hash);await finishIdempotent(s,i.principal.subjectId,operation,key,hash,{id});
   return modelDto(s,ws,(await modelRow(s,ws,id))!,location,true);
  },
  async get(s:TenantSession,i:ResolvedIdentity,id:string,ctx:CatalogContext):Promise<RegisteredModelDetail|Denied>{const value=await access(s,i,id,'read',ctx);if(value instanceof Denied)return value;const versions=await this.versions(s,i,id,{},ctx);if(versions instanceof Denied)return versions;const model=await dto(s,i,value,ctx),jobId=value.row.deployment_job_id;
   // Change owner (MLX-11): the current owner or whoever has the model grant, the same rule as the command; the button only enables who the server would accept.
   const canChangeOwner=model.canEdit&&!i.delegate&&(value.row.owner_subject_id===i.principal.subjectId||!((await access(s,i,id,'grant',ctx)) instanceof Denied));
   return {model,versions:versions.items,nextVersionsCursor:versions.nextCursor,canChangeOwner,...(jobs?{deploymentJob:jobId?await jobs.read(s,i,jobId,ctx):null,canConfigureDeployment:model.canEdit&&await canConfigureDeployment(s,i,value.row)}: {})};},
  async getMetadata(s:TenantSession,i:ResolvedIdentity,id:string,ctx:CatalogContext):Promise<RegisteredModel|Denied>{const value=await access(s,i,id,'read',ctx);return value instanceof Denied?value:dto(s,i,value,ctx);},
  async versions(s:TenantSession,i:ResolvedIdentity,id:string,q:{limit?:number;cursor?:string},ctx:CatalogContext):Promise<RegisteredModelVersionPage|Denied>{
   const value=await access(s,i,id,'read',ctx);if(value instanceof Denied)return value;const limit=limitOf(q.limit),b=await binding(s,i,{id,revision:value.row.revision,limit,versions:true}),offset=position(q.cursor,b);
   const rows=(await s.query<VersionRow&{enabled:boolean|null}>('SELECT v.*,e.enabled FROM tess.registered_model_versions v LEFT JOIN tess.endpoints e USING(tenant_id,workspace_id,model_id,version_no) WHERE tenant_id=$1 AND workspace_id=$2 AND model_id=$3 ORDER BY version_no DESC LIMIT $4 OFFSET $5',[s.tenantId,i.principal.workspaceId,id,limit+1,offset])).rows,items:RegisteredModelVersionPage['items']=[];
   for(const row of rows.slice(0,limit)){const v=await versionDto(s,i,value.row,row,ctx);items.push({ref:v.ref,number:v.number,state:v.state,description:v.description.slice(0,1000),tags:v.tags,createdBy:v.createdBy,createdAt:v.createdAt,servingEnabled:v.state==='registered'&&row.enabled===true});}
   return {items,nextCursor:rows.length>limit?next(b,offset+limit):null};
  },
  async activity(s:TenantSession,i:ResolvedIdentity,id:string,q:{version?:number;limit?:number;cursor?:string},ctx:CatalogContext):Promise<RegisteredModelEventPage|Denied>{
   if(i.delegate)return hidden();
   const value=await access(s,i,id,'read',ctx);if(value instanceof Denied)return value;
   const ws=i.principal.workspaceId,limit=limitOf(q.limit);
   if(q.version!==undefined){
    if(!Number.isInteger(q.version)||q.version<1)throw invalid('version');
    const row=await versionRow(s,ws,id,q.version);if(!row)return hidden();
    const version=await versionDto(s,i,value.row,row,ctx);
    if(version.state!=='registered')return hidden();
   }
   const b=await binding(s,i,{id,version:q.version??null,limit,activity:true}),offset=position(q.cursor,b);
   // Creation of the model and registration of the version come out of the tables themselves (author and actual date); the rest, from the table of events.
   const rows=(await s.query<{id:string;kind:RegisteredModelEvent["kind"];version:number|null;actor:string;occurred_at:Date;detail:RegisteredModelEvent["detail"]}>(`
    SELECT * FROM (
     SELECT 'model-created'::text AS id,'model_created'::text AS kind,NULL::int AS version,created_by AS actor,created_at AS occurred_at,'{}'::jsonb AS detail
      FROM tess.registered_models WHERE tenant_id=$1 AND workspace_id=$2 AND model_id=$3
     UNION ALL
     SELECT 'version-'||version_no,'version_registered',version_no,created_by,created_at,
      CASE WHEN deployment_job_id IS NULL OR deployment_run_id IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('jobId',deployment_job_id,'runId',deployment_run_id) END
      FROM tess.registered_model_versions WHERE tenant_id=$1 AND workspace_id=$2 AND model_id=$3 AND ($4::int IS NULL OR version_no=$4)
     UNION ALL
     SELECT 'event-'||event_id,kind,version_no,actor,occurred_at,detail
      FROM tess.registered_model_events WHERE tenant_id=$1 AND workspace_id=$2 AND model_id=$3 AND ($4::int IS NULL OR version_no=$4 OR version_no IS NULL)
    ) e ORDER BY occurred_at DESC,id DESC LIMIT $5 OFFSET $6`,[s.tenantId,ws,id,q.version??null,limit+1,offset])).rows;
   return assertValid('RegisteredModelEventPage',{items:rows.slice(0,limit).map(r=>({id:r.id,kind:r.kind,version:r.version,actor:r.actor,occurredAt:r.occurred_at.toISOString(),detail:r.detail})),nextCursor:rows.length>limit?next(b,offset+limit):null});
  },
  async version(s:TenantSession,i:ResolvedIdentity,id:string,number:number,ctx:CatalogContext):Promise<RegisteredModelVersion|Denied>{const value=await access(s,i,id,'read',ctx);if(value instanceof Denied)return value;const row=await versionRow(s,i.principal.workspaceId,id,number);if(!row)return hidden();
   const version=await versionDto(s,i,value.row,row,ctx);
   if(!version.artifact||!version.digest)return version;
   const ws=i.principal.workspaceId;
   const endpoint=await findEndpoint(s,ws,endpointId(id,number));
   const portable=await portableArtifact(s,version.artifact,version.digest),supported=!!portable;
   const deploymentRun=row.deployment_job_id&&row.deployment_run_id?await jobs?.run(s,i,row.deployment_job_id,row.deployment_run_id,ctx):null;
   return {...version,signature:version.signature??(portable?portableSignature(portable):null),serving:{supported,endpoint:endpoint?endpointRef(s,ws,endpoint):null,enabled:supported&&!!endpoint?.enabled},...(deploymentRun?{deploymentRun}: {})};},
  async command(s:TenantSession,i:ResolvedIdentity,id:string,body:unknown,expected:number,key:string,ctx:CatalogContext):Promise<RegisteredModel|Denied>{
   assertIdempotencyKey(key);if(!isValid('RegisteredModelCommand',body)||!Number.isSafeInteger(expected)||expected<1)throw invalid();const input=body as RegisteredModelCommand,ws=i.principal.workspaceId;
   await locks(s,i);const before=await modelRow(s,ws,id);const deleted=!!before?.deleted_at;
   const value=await access(s,i,id,'write',ctx,['trash','restore'].includes(input.op)?deleted:false,true);if(value instanceof Denied)return value;
   if(input.op==='deploymentJob'){
    if(!jobs)throw new Refusal(503,'dependency_unavailable');
    if(!await canConfigureDeployment(s,i,value.row)||input.jobId&&!await jobs.canConfigure(s,i,input.jobId))return hidden();
   }
   const operation='ml.model.command',hash=digest({ws,id,input,expected}),started=await beginIdempotent<{id:string}>(s,i.principal.subjectId,operation,key,hash);if(started.replay)return dto(s,i,value,ctx);if(value.row.revision!==expected||deleted!==(input.op==='restore'))throw conflict();
   let removedFrom:number|null=null;
   if(input.op==='update'){
    const name=input.name??value.row.name;if(!safeName(name)||value.row.registry==='catalog'&&!/^[a-z0-9][a-z0-9_]{0,62}$/.test(name)||new Set((input.tags??[]).map(t=>t.key.toLowerCase())).size!==(input.tags??[]).length)throw invalid('name');
    // DAT-248 (MLX-08): Certified/Deprecated is the system.certification_status system tag, as in Catalog; only those who can assign it to change.
    const certification=(tags:RegisteredModel['tags'])=>tags.find(t=>t.key===certificationKey)?.value??null,nextCertification=input.tags?certification(input.tags):certification(value.row.tags);
    if(nextCertification!==null&&!['certified','deprecated'].includes(nextCertification))throw invalid('tags');
    if(nextCertification!==certification(value.row.tags))await assertCertificationAssignment({policy:d.policy},s,i,ctx);
    if((await s.query("SELECT 1 FROM tess.registered_models WHERE tenant_id=$1 AND workspace_id=$2 AND registry=$3 AND namespace_ref->>'id'=$4 AND lower(name)=lower($5) AND model_id<>$6 AND deleted_at IS NULL",[s.tenantId,ws,value.row.registry,value.row.namespace_ref.id,name,id])).rowCount)throw conflict();
    await s.query('UPDATE tess.registered_models SET name=$4,description=$5,tags=$6 WHERE tenant_id=$1 AND workspace_id=$2 AND model_id=$3',[s.tenantId,ws,id,name,input.description??value.row.description,JSON.stringify(input.tags??value.row.tags)]);
   }else if(input.op==='alias'){
    if(!/^[A-Za-z][A-Za-z0-9_-]{0,127}$/.test(input.name)||/^(latest|v[0-9]+)$/i.test(input.name))throw invalid('name');
    if(input.version===null){removedFrom=(await s.query<{version_no:number}>('SELECT version_no FROM tess.registered_model_aliases WHERE tenant_id=$1 AND workspace_id=$2 AND model_id=$3 AND alias_key=lower($4)',[s.tenantId,ws,id,input.name])).rows[0]?.version_no??null;await s.query('DELETE FROM tess.registered_model_aliases WHERE tenant_id=$1 AND workspace_id=$2 AND model_id=$3 AND alias_key=lower($4)',[s.tenantId,ws,id,input.name]);}
    else {const v=await versionRow(s,ws,id,input.version);if(!v||(await versionDto(s,i,value.row,v,ctx)).state!=='registered')return hidden();const count=(await s.query<{n:number}>('SELECT count(*)::int AS n FROM tess.registered_model_aliases WHERE tenant_id=$1 AND workspace_id=$2 AND model_id=$3 AND alias_key<>lower($4)',[s.tenantId,ws,id,input.name])).rows[0]!.n;if(count>=50)throw new Refusal(429,'quota_exceeded');await s.query('INSERT INTO tess.registered_model_aliases(tenant_id,workspace_id,model_id,alias_name,alias_key,version_no) VALUES($1,$2,$3,$4,lower($4),$5) ON CONFLICT(tenant_id,workspace_id,model_id,alias_key) DO UPDATE SET alias_name=excluded.alias_name,version_no=excluded.version_no',[s.tenantId,ws,id,input.name,input.version]);}
   }else if(input.op==='versionTags'){
    // DAT-248 (MLX-11): Version tags (Add tags in the version list), with the same template tags rules; the certification tag is from the template.
    if(new Set(input.tags.map(t=>t.key.toLowerCase())).size!==input.tags.length||input.tags.some(t=>!t.key.trim()||t.key===certificationKey))throw invalid('tags');
    const v=await versionRow(s,ws,id,input.version);if(!v||(await versionDto(s,i,value.row,v,ctx)).state!=='registered')return hidden();
    await s.query('UPDATE tess.registered_model_versions SET tags=$5 WHERE tenant_id=$1 AND workspace_id=$2 AND model_id=$3 AND version_no=$4',[s.tenantId,ws,id,input.version,JSON.stringify(input.tags)]);
   }else if(input.op==='versionDescription'){
    // DAT-248 (MLX-11): Description of the version (Edit description on the version page).
    const v=await versionRow(s,ws,id,input.version);if(!v||(await versionDto(s,i,value.row,v,ctx)).state!=='registered')return hidden();
    await s.query('UPDATE tess.registered_model_versions SET description=$5 WHERE tenant_id=$1 AND workspace_id=$2 AND model_id=$3 AND version_no=$4',[s.tenantId,ws,id,input.version,input.description]);
   }else if(input.op==='owner'){
    // DAT-248 (MLX-11): change of owner, as in the reference: only the current owner or who manages the model; the new owner needs to be a workspace person.
    if(i.delegate||value.row.owner_subject_id!==i.principal.subjectId&&(await access(s,i,id,'grant',ctx,false,true)) instanceof Denied)return hidden();
    if(!await workspaceActorExists(s,ws,'human',input.ownerSubjectId))throw invalid('ownerSubjectId');
    await s.query('UPDATE tess.registered_models SET owner_subject_id=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND model_id=$3',[s.tenantId,ws,id,input.ownerSubjectId]);
   }else if(input.op==='serveVersion'){
    if(i.delegate)return hidden();
    const v=await versionRow(s,ws,id,input.version);
    if(!v)return hidden();
    const endpoint=endpointId(id,input.version);
    if(input.enabled){
     const version=await versionDto(s,i,value.row,v,ctx);
     if(!version.artifact||!version.digest)return hidden();
     if(!await portableArtifact(s,version.artifact,version.digest))throw new Refusal(422,'capability_unsupported',[{field:'version',reason:'unsupported'}]);
     await s.query(`INSERT INTO tess.endpoints(tenant_id,workspace_id,endpoint_id,model_id,version_no,enabled) VALUES($1,$2,$3,$4,$5,true)
      ON CONFLICT(tenant_id,workspace_id,endpoint_id) DO UPDATE SET enabled=true,revision=tess.endpoints.revision+1 WHERE NOT tess.endpoints.enabled`,
      [s.tenantId,ws,endpoint,id,input.version]);
    }else await s.query('UPDATE tess.endpoints SET enabled=false,revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND endpoint_id=$3 AND enabled',
     [s.tenantId,ws,endpoint]);
   }else if(input.op==='deploymentJob'){
    await s.query('UPDATE tess.registered_models SET deployment_job_id=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND model_id=$3',[s.tenantId,ws,id,input.jobId]);
   }else if(input.op==='trash')await s.query('UPDATE tess.registered_models SET deleted_at=clock_timestamp(),deleted_by=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND model_id=$3',[s.tenantId,ws,id,i.principal.subjectId]);
   else {if((await s.query("SELECT 1 FROM tess.registered_models WHERE tenant_id=$1 AND workspace_id=$2 AND registry=$3 AND namespace_ref->>'id'=$4 AND lower(name)=lower($5) AND deleted_at IS NULL",[s.tenantId,ws,value.row.registry,value.row.namespace_ref.id,value.row.name])).rowCount)throw conflict();await s.query('UPDATE tess.registered_models SET deleted_at=NULL,deleted_by=NULL WHERE tenant_id=$1 AND workspace_id=$2 AND model_id=$3',[s.tenantId,ws,id]);}
   // Activity log (MLX-11): the event exits in the same command transaction; repetition by idempotence has returned before here.
   const event:ModelEvent|null=input.op==='update'?{kind:'model_updated',version:null,detail:{}}
    :input.op==='alias'?(input.version===null?(removedFrom===null?null:{kind:'alias_removed',version:removedFrom,detail:{alias:input.name}}):{kind:'alias_set',version:input.version,detail:{alias:input.name}})
    :input.op==='versionTags'?{kind:'version_tags',version:input.version,detail:{}}
    :input.op==='versionDescription'?{kind:'version_description',version:input.version,detail:{}}
    :input.op==='owner'?{kind:'owner_changed',version:null,detail:{fromOwner:value.row.owner_subject_id,toOwner:input.ownerSubjectId}}
    :input.op==='deploymentJob'?{kind:'deployment_job',version:null,detail:{jobId:input.jobId}}
    :input.op==='serveVersion'?{kind:'serving_changed',version:input.version,detail:{enabled:input.enabled}}
    :{kind:input.op==='trash'?'trashed':'restored',version:null,detail:{}};
   if(event)await recordEvent(s,ws,id,i.principal.subjectId,event);
   await s.query('UPDATE tess.registered_models SET revision=revision+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND model_id=$3',[s.tenantId,ws,id]);await indexModel(s,ws,id);await audit(s,i,operation,id,value.decision.policyVersion,ctx,hash,{op:input.op==='owner'?'set_owner':input.op==='versionDescription'?'set_version_description':input.op,...(input.op==='owner'?{before:{id:value.row.owner_subject_id},after:{id:input.ownerSubjectId}}:{}),...(input.op==='versionDescription'?{version:input.version}:{})});await finishIdempotent(s,i.principal.subjectId,operation,key,hash,{id});return modelDto(s,ws,(await modelRow(s,ws,id))!,value.parent.location,true);
  },
  async registerVersion(s:TenantSession,i:ResolvedIdentity,id:string,body:unknown,expected:number,key:string,ctx:CatalogContext):Promise<RegisteredModelVersion|Denied>{
   assertIdempotencyKey(key);if(!isValid('RegisteredModelVersionRequest',body)||!Number.isSafeInteger(expected)||expected<1)throw invalid();const input=body as RegisteredModelVersionRequest,ws=i.principal.workspaceId;
   await locks(s,i);const value=await access(s,i,id,'write',ctx,false,true);if(value instanceof Denied)return value;
   const linked='source' in input?await readableModelSource(d.catalog,s,i,input.source,input.artifact,ctx):null;
   if(!linked&&'source' in input||'portable' in input&&i.delegate)return hidden();
   const operation='ml.model.version',hash=digest({ws,id,input,expected}),started=await beginIdempotent<{number:number}>(s,i.principal.subjectId,operation,key,hash);if(started.replay)return this.version(s,i,id,started.replay.number,ctx);if(value.row.revision!==expected)throw conflict();
   const number=(await s.query<{n:number}>('SELECT coalesce(max(version_no),0)+1 AS n FROM tess.registered_model_versions WHERE tenant_id=$1 AND workspace_id=$2 AND model_id=$3',[s.tenantId,ws,id])).rows[0]!.n;
   const source='portable' in input?await storePortableArtifact(s,i.principal,{...modelRef(s.tenantId,ws,value.row),kind:'registered-model-version',version:'v'+number},input.portable,ctx.requestId):linked!;
   // Signature (MLX-11): the informed in the so-called valley; without it, it comes out of the declarative artifact itself (variables and prediction), without performing anything of it.
   const declared=('signature' in input?input.signature:null)??null,portable='portable' in input?input.portable:await portableArtifact(s,source.artifact,source.digest);
   const signature=declared??(portable?portableSignature(portable):null);
   await s.query('INSERT INTO tess.registered_model_versions(tenant_id,workspace_id,model_id,version_no,source_ref,artifact_ref,artifact_digest,signature,description,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',[s.tenantId,ws,id,number,source.source,source.artifact,source.digest,signature,input.description??'',i.principal.subjectId]);
   if(value.row.deployment_job_id){
    if(!jobs)throw new Refusal(503,'dependency_unavailable');
    const registered=await this.version(s,i,id,number,ctx);
    if(registered instanceof Denied||registered.state!=='registered')throw new Refusal(404,'not_found');
    const run=await jobs.start(s,i,value.row.deployment_job_id,id,number,ctx);
    await s.query('UPDATE tess.registered_model_versions SET deployment_job_id=$5,deployment_run_id=$6 WHERE tenant_id=$1 AND workspace_id=$2 AND model_id=$3 AND version_no=$4',[s.tenantId,ws,id,number,value.row.deployment_job_id,run]);
   }
   await s.query('UPDATE tess.registered_models SET revision=revision+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND model_id=$3',[s.tenantId,ws,id]);await indexModel(s,ws,id);await audit(s,i,operation,id,value.decision.policyVersion,ctx,hash);await finishIdempotent(s,i.principal.subjectId,operation,key,hash,{number});return this.version(s,i,id,number,ctx);
  }
 };
}
export type RegisteredModelsService=ReturnType<typeof createRegisteredModelsService>;
export {createExperimentsService} from './experiments.ts';
export type {ExperimentsService,TrackingOptions} from './experiments.ts';

export {createFeaturesService} from './features.ts';
export type {FeaturesService,FeatureQuery,FeaturePopularity} from './features.ts';

export {createDocumentAgentsService} from './document-agents.ts';
export type {DocumentAgentsService,DocumentAgentOptions,DocumentAgentQuery} from './document-agents.ts';
export {documentAgentReply,documentAgentInstructions} from './document-agent-output.ts';
export {searchModel,rebuildSearchIndex as rebuildModelsSearch,modelSearchKind} from './model-search.ts';
export {createOpenSharingModelPort} from './open-sharing.ts';
