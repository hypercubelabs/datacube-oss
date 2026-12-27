import {readFileSync} from 'node:fs';
import {Denied,unwrap,lockWorkspace,beginIdempotent,finishIdempotent,catalogPermissionTarget,freeSiblingName} from '@datacube/catalog';
import {Refusal,digest,isValid} from '@datacube/contracts-ts';
import type {LogicalSchema,SnapshotRef,ResourceRef,Run} from '@datacube/contracts-ts';
import type {TenantSession} from '@datacube/db';
import {workspaceAdminIdentity} from '@datacube/identity';
import type {ResolvedIdentity} from '@datacube/identity';
import {terminalRunStates,collectPage,decodeCursor} from '@datacube/runs';
import {ensureOwnerRead,publishPolicy,ownsPermissionTarget} from '@datacube/policy';
import {createQueriesService} from '@datacube/queries';
import {authorize,audit} from './runtime.ts';
import type {PipelineOptions,Context,Runtime} from './runtime.ts';
import {ensureSql} from './declarative-definition.ts';
import {compileVisual,validateVisual,requireFinished,invalidVisual,quoteVisual,sampleSchema,sampleSql} from './visual-prep-model.ts';
import type {VisualDocument} from './visual-prep-model.ts';
import {isDatabricksDesigner,readDatabricksDesigner,writeDatabricksDesigner} from './visual-prep-designer.ts';
const runner=readFileSync(new URL('./visual-prep-runner.py',import.meta.url),'utf8');
// The same budget as the compact pool (compact-pools.ts) and the ETL pipelines: with 1 MiB output, a text table stopped at about 90 thousand lines (DAT-349).
const budget={cpuMillis:60000,memoryBytes:268435456,timeoutSeconds:120,inputBytes:1048576,outputBytes:16*1024**2,egressHosts:[],maxCalls:0};
const args=(s:TenantSession,i:ResolvedIdentity,id:string)=>[s.tenantId,i.principal.workspaceId,id];
const ref=(s:TenantSession,i:ResolvedIdentity,kind:string,id:string,version='current'):ResourceRef=>({tenantId:s.tenantId,workspaceId:i.principal.workspaceId,kind,id,version});
interface HistoryRow {run_id:string;version_no:number;created_at:Date;archived_at:Date|null;history_revision:number}
interface Row {recipe_id:string;version_no:number;document:VisualDocument;created_at:Date}
/** Is the pipeline a visual preparation (Visual data prep)? Only existence, for the search to separate the type; who calls has already checked the reading of the asset. */
export async function isVisualPrep(s:TenantSession,workspaceId:string,id:string):Promise<boolean>{
 return (await s.query('SELECT 1 FROM transformacao.visual_preparations WHERE tenant_id=$1 AND workspace_id=$2 AND recipe_id=$3 LIMIT 1',[s.tenantId,workspaceId,id])).rows.length>0;
}
/** Batch classification of entries already authorised by the catalogue without reading revenue documents. */
export async function visualPrepIds(s:TenantSession,workspaceId:string,ids:readonly string[]):Promise<Set<string>>{
 if(!ids.length)return new Set();
 const rows=await s.query<{recipe_id:string}>('SELECT DISTINCT recipe_id FROM transformacao.visual_preparations WHERE tenant_id=$1 AND workspace_id=$2 AND recipe_id=ANY($3::text[])',[s.tenantId,workspaceId,[...new Set(ids)]]);
 return new Set(rows.rows.map(row=>row.recipe_id));
}
export async function beforeTrashVisualPrep(s:TenantSession,i:ResolvedIdentity,id:string){
 // Life cycle restriction: existence/state only, without reading payload or private execution identity.
 const live=await s.query('SELECT 1 FROM transformacao.visual_preparation_runs v JOIN fundacao.runs r USING(tenant_id,workspace_id,run_id) WHERE v.tenant_id=$1 AND v.workspace_id=$2 AND v.recipe_id=$3 AND r.state<>ALL($4::text[]) LIMIT 1',[...args(s,i,id),[...terminalRunStates]]);
 if(live.rows.length)throw new Refusal(409,'invalid_transition',[{field:'runs',reason:'conflict'}]);
}
// DAT-281 (VDP-01): .designer.ipynb reader. The file is a notebook Jupiter (nbformat 4). What the reference saves (and what Export
// records, since R4D) brings an operator per cell (visual-prep-designer.ts); what Datacube Export recorded before brings the graph to
// metadata.datacube, which is still being read. What is not notebook is 400; notebook that is neither, nor with operator that Datacube
// does not have, is 422.
export const DESIGNER_FORMAT='datacube.visual-data-prep';
export function readDesignerNotebook(fileName:string,content:string):{name:string;document:unknown}{
 const bad=(message:string,status:400|422=400):never=>{throw new Refusal(status,status===400?'invalid_schema':'capability_unsupported',[{field:'content',reason:status===400?'invalid':'unsupported'}],{message});};
 let nb:any;try{nb=JSON.parse(content);}catch{return bad('The file is not a .designer.ipynb notebook: it is not valid JSON.');}
 if(!nb||typeof nb!=='object'||Array.isArray(nb)||nb.nbformat!==4||!Array.isArray(nb.cells)||!nb.metadata||typeof nb.metadata!=='object'||Array.isArray(nb.metadata))bad('The file is not a Jupyter notebook in format 4, the format of .designer.ipynb files.');
 const graph=nb.metadata.datacube;
 if(graph===undefined&&isDatabricksDesigner(nb))return readDatabricksDesigner(nb,fileName);
 if(!graph||typeof graph!=='object'||graph.format!==DESIGNER_FORMAT)bad('This .designer.ipynb file has no visual data prep that Datacube can read: it was not written by the Designer of Datacube or exported from Datacube.',422);
 if(graph.version!==1)bad('This .designer.ipynb file was written by a newer version of Datacube.',422);
 const name=typeof graph.name==='string'&&graph.name.trim()?graph.name.trim():fileName.replace(/\.designer\.ipynb$/i,'').trim();
 return {name:name.slice(0,128),document:graph.document};
}
export function createVisualPrepService(options:PipelineOptions){
 const rt:Runtime={...options,now:options.now??(()=>new Date())},catalog=options.catalog,queries=createQueriesService(options);
 async function allowed(s:TenantSession,i:ResolvedIdentity,id:string,op:string,c:Context){const a=await authorize(rt,s,i,ref(s,i,'pipeline',id),op,c);if(!a.ok)throw a.refusal;}
 async function get(s:TenantSession,i:ResolvedIdentity,id:string,c:Context){
  const asset=unwrap(await catalog.getAsset(s,i,id,c));if(asset.kind!=='pipeline')throw new Refusal(404,'not_found');
  const row=(await s.query<Row>('SELECT recipe_id,version_no,document,created_at FROM transformacao.visual_preparations WHERE tenant_id=$1 AND workspace_id=$2 AND recipe_id=$3 ORDER BY version_no DESC LIMIT 1',args(s,i,id))).rows[0];if(!row)throw new Refusal(404,'not_found');
  const version=unwrap(await catalog.getVersion(s,i,id,`v${row.version_no}`,c));if(version.digest!==digest(row.document))throw new Refusal(409,'revision_conflict');
  const history=(await s.query<{version_no:number;created_at:Date}>('SELECT version_no,created_at FROM transformacao.visual_preparations WHERE tenant_id=$1 AND workspace_id=$2 AND recipe_id=$3 ORDER BY version_no DESC LIMIT 20',args(s,i,id))).rows.map(v=>({revision:v.version_no,at:v.created_at.toISOString()}));
  const parent=asset.parent?await catalog.getWorkspaceEntry(s,i,asset.parent.id,c):null;
  const folder=parent&&!(parent instanceof Denied)?parent:null;
  return {id,history,name:asset.name,revision:asset.revision!,version:version.ref.version,document:row.document,updatedAt:row.created_at.toISOString(),owner:asset.ownerSubjectId,canEdit:(await authorize(rt,s,i,ref(s,i,'pipeline',id),'write',c)).ok,canRun:(await authorize(rt,s,i,ref(s,i,'pipeline',id),'execute',c)).ok,folder:folder?.ref??null,location:folder?.path??null};
 }
 async function historyOwner(s:TenantSession,i:ResolvedIdentity,id:string){if(i.delegate||i.principal.delegatedSubjectId)return false;const target=await catalogPermissionTarget(s,i.principal.workspaceId,'pipeline',id);return !!target&&(ownsPermissionTarget(i,target)||!!await workspaceAdminIdentity(s,i,i.principal.workspaceId));}
 const historyItem=(row:HistoryRow,run:Run,canArchive:boolean)=>({run,version:`v${row.version_no}`,at:row.created_at.toISOString(),archived:!!row.archived_at,historyRevision:row.history_revision,canArchive});
 async function inputs(s:TenantSession,i:ResolvedIdentity,doc:VisualDocument,c:Context,targets?:string[]){
  const sources=new Map<string,{sql:string;schema:LogicalSchema}>(),datasets=new Map<string,{id:string;schema:LogicalSchema;snapshot:SnapshotRef}>();
  for(const n of doc.nodes.filter(n=>n.type==='source')){
   if(n.config.sample==='local-sample'){sources.set(n.id,{sql:sampleSql,schema:sampleSchema});continue;}
   const [ca,sc,ta]=String(n.config.sample).split('.');const table=unwrap(await catalog.tableAccess(s,i,{catalog:ca!,schema:sc!,table:ta!},c));
   const access=table.access;if(access.snapshot.resource.workspaceId!==i.principal.workspaceId)throw new Refusal(422,'capability_unsupported');
   const schema={...access.schema,columns:access.schema.columns.filter(v=>access.decision.allowedColumns.includes(v.name))};
   if(schema.columns.some(v=>!['integer','decimal','double','boolean','string','date','timestamp','binary'].includes(v.type)))throw new Refusal(422,'capability_unsupported');
   sources.set(n.id,{sql:`SELECT ${schema.columns.map(v=>quoteVisual(v.name)).join(',')} FROM ${quoteVisual(table.datasetId)}`,schema});datasets.set(table.datasetId,{id:table.datasetId,schema,snapshot:access.snapshot});
  }
  return {plans:compileVisual(doc,sources,targets),datasets:[...datasets.values()]};
 }
 async function put(s:TenantSession,i:ResolvedIdentity,id:string|null,value:unknown,expected:number|null,key:string,c:Context,copyOnCreate=false){
  if(!isValid('VisualPrepRequest',value))invalidVisual('body');const body=value as {name:string;document:VisualDocument;parentId?:string};const doc=validateVisual(body.document);
  if(id&&body.parentId!==undefined)invalidVisual('parentId');
  await lockWorkspace(s,i.principal.workspaceId);
  // Gross intent is stable (including implicit Home). Receipt guard the effective destination;
  // replay only reloads the current feature without repeating the historical permission of criar/mover.
  const hash=digest({workspace:i.principal.workspaceId,id,body,expected});
  const mode=copyOnCreate?'import':'create';
  const prior=await beginIdempotent<{id:string;parentId?:string;mode?:'create'|'import'}>(s,i.principal.subjectId,'visual-prep.save',key,hash);
  if(prior.replay){if(prior.replay.mode&&prior.replay.mode!==mode)throw new Refusal(409,'idempotency_conflict',[{field:'idempotency-key',reason:'conflict'}]);return get(s,i,prior.replay.id,c);}
  if(id){await get(s,i,id,c);await allowed(s,i,id,'write',c);}else await allowed(s,i,i.principal.workspaceId,'create',c);
  const parent=id?null:unwrap(await catalog.resolveWorkspaceFolder(s,i,body.parentId,c));
  const name=copyOnCreate?await freeSiblingName(s,i.principal.workspaceId,parent!.ref.id,body.name,128):body.name;
  let asset=id?unwrap(await catalog.getAsset(s,i,id,c)):unwrap(await catalog.createAsset(s,i,{parent:null,kind:'pipeline',name,classification:'internal'},`vp-${digest(key).slice(7)}`,c));
  if(id&&asset.revision!==expected)throw new Refusal(409,'revision_conflict');
  if(!id){
   await publishPolicy(s,{actor:i.principal,requestId:c.requestId},{workspaceId:i.principal.workspaceId,policyId:`vp-owner-${asset.ref.id}`,subject:{kind:i.principal.subjectKind,id:i.principal.subjectId},resource:{kind:'pipeline',id:asset.ref.id},operations:['read','write','execute','delete']});
   // The permission to create remains workspace; the placement uses the canonical permission of mover/gravar in the folder.
   // Everything occurs in the same transaction, before the version/document and any customer response.
   unwrap(await catalog.changeWorkspaceEntry(s,i,asset.ref.id,{parent:parent!.ref},asset.revision!,c));
   asset=unwrap(await catalog.getAsset(s,i,asset.ref.id,c));
  }
  const last=id?await get(s,i,id,c):null;
  if(asset.name!==name){
   if(asset.parent)unwrap(await catalog.changeWorkspaceEntry(s,i,asset.ref.id,{name},asset.revision!,c));
   else unwrap(await catalog.updateAsset(s,i,asset.ref.id,{name},asset.revision!,c));
   asset=unwrap(await catalog.getAsset(s,i,asset.ref.id,c));
  }
  const version=unwrap(await catalog.createVersion(s,i,asset.ref.id,{branch:'main',parent:last?ref(s,i,'version',asset.ref.id,last.version):null,manifestDigest:digest(doc),publish:true},asset.revision!,`vp-v-${digest(key).slice(7)}`,c));
  await s.query('INSERT INTO transformacao.visual_preparations(tenant_id,workspace_id,recipe_id,version_no,document) VALUES($1,$2,$3,$4,$5)',[...args(s,i,asset.ref.id),Number(version.ref.version.slice(1)),JSON.stringify(doc)]);
  const result=await get(s,i,asset.ref.id,c);await finishIdempotent(s,i.principal.subjectId,'visual-prep.save',key,hash,{id:result.id,mode,...(parent?{parentId:parent.ref.id}:{})});return result;
 }
 return {get,put,
  /** Import file › Visual data prep: reads the file and creates as New (same validation, owner, idempotence and version 1). */
  async importFile(s:TenantSession,i:ResolvedIdentity,value:unknown,key:string,c:Context){
   if(!isValid('VisualPrepImportRequest',value))invalidVisual('body');const body=value as {fileName:string;content:string;parentId?:string},parsed=readDesignerNotebook(body.fileName,body.content);
   const op='visual-prep.import',hash=digest({workspace:i.principal.workspaceId,body});
   const prior=await beginIdempotent<{id:string}>(s,i.principal.subjectId,op,key,hash);if(prior.replay)return get(s,i,prior.replay.id,c);
   const result=await put(s,i,null,{...parsed,...(body.parentId===undefined?{}:{parentId:body.parentId})},null,key,c,true);
   await finishIdempotent(s,i.principal.subjectId,op,key,hash,{id:result.id});return result;
  },
  /**
   * * Export: the .designer.ipynb of the version saved in the reference format (what the Designer Export records), for those who read the
   * preparation. Combine by precise name the input columns, because Spark's SQL does not have UNION BY NAME: they come from the same Preview compilation.
   */
  async exportFile(s:TenantSession,i:ResolvedIdentity,id:string,c:Context){
   const recipe=await get(s,i,id,c),doc=recipe.document;requireFinished(doc);const schemas=new Map<string,LogicalSchema[]>();
   for(const n of doc.nodes.filter(n=>n.type==='combine'&&n.config.byName===true)){
    const parents=doc.edges.filter(e=>e.target===n.id).map(e=>e.source);
    try{
     const plans=(await inputs(s,i,validateVisual(doc,true),c,parents)).plans;
     if(plans.some(p=>p.unresolved))invalidVisual('code.columns','Preview the Code operators before it to detect their columns.');
     schemas.set(n.id,parents.map(pid=>plans.find(p=>p.node.id===pid)!.schema));
    }catch(e){
     if(!(e instanceof Refusal)||![400,422].includes(e.status))throw e;
     throw new Refusal(422,'capability_unsupported',[{field:'document',reason:'unsupported'}],{message:`The Combine operator ${n.name} matches columns by name, so the file lists the columns of its inputs. ${(e.extras?.message as string|undefined)??'Connect every operator and preview the Code operators before it.'}`});
    }
   }
   return {fileName:`${recipe.name}.designer.ipynb`,notebook:writeDatabricksDesigner(recipe,schemas)};
  },
  async list(s:TenantSession,i:ResolvedIdentity,cursor:string|null,c:Context){const rows=(await s.query<{recipe_id:string}>('SELECT DISTINCT recipe_id FROM transformacao.visual_preparations WHERE tenant_id=$1 AND workspace_id=$2 AND recipe_id>$3 ORDER BY recipe_id LIMIT 100',[s.tenantId,i.principal.workspaceId,cursor??''])).rows;const items=[];for(const row of rows)try{items.push(await get(s,i,row.recipe_id,c));}catch(e){if(!(e instanceof Refusal&&e.status===404))throw e;}return {items,nextCursor:rows.length===100?rows.at(-1)!.recipe_id:null,canCreate:(await authorize(rt,s,i,ref(s,i,'pipeline',i.principal.workspaceId),'create',c)).ok};},
  async preview(s:TenantSession,i:ResolvedIdentity,id:string,value:unknown,key:string,c:Context){
   await get(s,i,id,c);await allowed(s,i,id,'execute',c);if(!isValid('VisualPrepPreviewRequest',value))invalidVisual('body');const body=value as {document:VisualDocument;nodeId:string};const doc=validateVisual(body.document,true);const compiled=await inputs(s,i,doc,c,[body.nodeId]);const plan=compiled.plans.find(p=>p.node.id===body.nodeId);if(!plan)return invalidVisual('nodeId');
   const queryId='sample-vp-'+digest({subject:i.principal.subjectId,doc,node:body.nodeId,snapshots:compiled.datasets.map(v=>v.snapshot)}).slice(7,55);const context={...c,internal:true};
   const found=await queries.get(s,i,queryId,null,context);const q=found instanceof Denied?unwrap(await queries.save(s,i,{queryId,sql:`SELECT * FROM (${plan.rawSql??plan.sql}) AS preview LIMIT 100`,dialect:'duckdb',parameters:null,datasets:compiled.datasets.map(v=>({...v.snapshot.resource,version:'current'}))},`vp-preview-${digest(key).slice(7)}`,context)):found;
   const result=await queries.run(s,i,{query:q.ref,parameters:{},budget},key,context);if(!result.ok)throw result.refusal;return {nodeId:body.nodeId,run:result.value.run};
  },
  async run(s:TenantSession,i:ResolvedIdentity,id:string,expected:number,key:string,c:Context){
   await lockWorkspace(s,i.principal.workspaceId);const recipe=await get(s,i,id,c);await allowed(s,i,id,'execute',c);
   const hash=digest({id,expected,workspace:i.principal.workspaceId});const replay=await beginIdempotent<{id:string}>(s,i.principal.subjectId,'visual-prep.run',key,hash);if(replay.replay){const r=await rt.runs.getRun(s,i,replay.replay.id,c);if(!r.ok)throw r.refusal;return r.value;}
   if(!c.computePoolId)await rt.runs.requireServerless(s,i,'automated',c);
   if(recipe.revision!==expected)throw new Refusal(409,'revision_conflict');const doc=validateVisual(recipe.document,true),compiled=await inputs(s,i,doc,c),outputs=compiled.plans.filter(p=>p.node.type==='output');if(outputs.length!==1)throw new Refusal(422,'capability_unsupported',[{field:'document.outputs',reason:'unsupported'}]);if(compiled.datasets.some(d=>d.schema.columns.some(v=>v.type==='double')))throw new Refusal(422,'capability_unsupported',[{field:'input.schema',reason:'unsupported'}]);const output=outputs[0]!;if(output.schema.columns.some(v=>v.type==='double'||v.type==='decimal'&&(v.precision??0)>18))throw new Refusal(422,'capability_unsupported',[{field:'output.schema',reason:'unsupported'}]);const destination=String(output.node.config.destination),[ca,sc,ta]=destination.split('.');
   const permitted=await authorize(rt,s,i,ref(s,i,'schema',`${ca}.${sc}`),'write',c);if(!permitted.ok)throw permitted.refusal;
   if(!await catalog.schemaExists(s,i.principal.workspaceId,ca!,sc!))throw new Refusal(404,'not_found');
   const previous=(await s.query<{dataset_id:string}>('SELECT dataset_id FROM transformacao.visual_preparation_runs WHERE tenant_id=$1 AND workspace_id=$2 AND recipe_id=$3 AND destination=$4 ORDER BY created_at DESC LIMIT 1',[...args(s,i,id),destination])).rows[0];
   let datasetId=previous?.dataset_id;
   if(!datasetId){if(await catalog.tableExists(s,i.principal.workspaceId,{catalog:ca!,schema:sc!,table:ta!}))throw new Refusal(409,'revision_conflict');const asset=unwrap(await catalog.createAsset(s,i,{parent:null,kind:'dataset',name:destination,classification:'restricted'},`vp-output-${digest({id,destination}).slice(7)}`,c));datasetId=asset.ref.id;
    await ensureOwnerRead(s,{actor:i.principal,requestId:c.requestId},{workspaceId:i.principal.workspaceId,datasetId,subject:{kind:i.principal.subjectKind,id:i.principal.subjectId},columns:output.schema.columns.map(v=>v.name)});
    await catalog.registerTable(s,i.principal.workspaceId,{catalog:ca!,schema:sc!,table:ta!,datasetId,createdBy:i.principal.subjectId,now:rt.now(),ownershipActor:i.principal,requestId:c.requestId});
   }else{const target=await catalog.tableOfDataset(s,i.principal.workspaceId,datasetId);if(!target)throw new Refusal(409,'revision_conflict',[{field:'output.destination',reason:'expired'}]);unwrap(await catalog.getAsset(s,i,datasetId,c));if(!target||target.catalog!==ca||target.schema!==sc||target.table!==ta)throw new Refusal(409,'revision_conflict');}
   const config={sql:output.sql,schema:output.schema,dataset:datasetId,sources:compiled.datasets.map(({snapshot:_s,...v})=>v)};
   const content=JSON.stringify({language:'python',entrypoint:'main',source:`CONFIG = ${JSON.stringify(JSON.stringify(config))}\n${runner}`,secrets:[],outputs:[{dataset:datasetId,schema:output.schema,operation:'replace_snapshot'}]});
   const definition=await ensureSql(s,i.principal,c,id,content);const submitted=await rt.runs.submit(s,i,{definition,runtime:ref(s,i,'runtime','python-3.12-data','1'),inputs:compiled.datasets.map(v=>v.snapshot),parameters:{},budget},{...c,key:`vp-${digest(key).slice(7)}`});if(!submitted.ok)throw submitted.refusal;
   await s.query('INSERT INTO transformacao.visual_preparation_runs(tenant_id,workspace_id,recipe_id,version_no,run_id,dataset_id,destination) VALUES($1,$2,$3,$4,$5,$6,$7)',[...args(s,i,id),Number(recipe.version.slice(1)),submitted.value.run.ref.id,datasetId,destination]);
   await finishIdempotent(s,i.principal.subjectId,'visual-prep.run',key,hash,{id:submitted.value.run.ref.id});return submitted.value.run;
  },
  async history(s:TenantSession,i:ResolvedIdentity,id:string,c:Context,q:{archived?:boolean;cursor?:string}={}){
   await get(s,i,id,c);const owner=await historyOwner(s,i,id);if(q.archived&&!owner)return {items:[],nextCursor:null};const visible=new Map<string,Run>();
   const page=await collectPage<HistoryRow>(20,q.cursor?decodeCursor(q.cursor):null,async(after,size)=>(await s.query<HistoryRow>(`SELECT run_id,version_no,created_at,archived_at,history_revision FROM transformacao.visual_preparation_runs WHERE tenant_id=$1 AND workspace_id=$2 AND recipe_id=$3 AND (archived_at IS NOT NULL)=$4 AND ($5::timestamptz IS NULL OR (created_at,run_id)<($5,$6)) ORDER BY created_at DESC,run_id DESC LIMIT $7`,[...args(s,i,id),q.archived===true,after?.createdAt??null,after?.id??null,size])).rows,row=>({createdAt:row.created_at,id:row.run_id}),async row=>{const run=await rt.runs.getRun(s,i,row.run_id,c);if(!run.ok)return false;visible.set(row.run_id,run.value);return true;});
   return {items:page.accepted.map(row=>historyItem(row,visible.get(row.run_id)!,owner)),nextCursor:page.next};
  },
  async setHistoryArchived(s:TenantSession,i:ResolvedIdentity,id:string,runId:string,body:unknown,expected:number,key:string,c:Context){
   if(!isValid('VisualPrepHistoryCommand',body)||!Number.isSafeInteger(expected)||expected<1)throw new Refusal(400,'invalid_schema');const archived=(body as {archived:boolean}).archived;
   await lockWorkspace(s,i.principal.workspaceId);await get(s,i,id,c);if(!await historyOwner(s,i,id))throw new Refusal(403,'forbidden');
   const row=(await s.query<HistoryRow>('SELECT run_id,version_no,created_at,archived_at,history_revision FROM transformacao.visual_preparation_runs WHERE tenant_id=$1 AND workspace_id=$2 AND recipe_id=$3 AND run_id=$4 FOR UPDATE',[...args(s,i,id),runId])).rows[0];if(!row)throw new Refusal(404,'not_found');
   const run=await rt.runs.getRun(s,i,runId,c);if(!run.ok)throw run.refusal;
   const op='visual-prep.history.lifecycle',hash=digest({workspace:i.principal.workspaceId,id,runId,archived,expected}),started=await beginIdempotent<ReturnType<typeof historyItem>>(s,i.principal.subjectId,op,key,hash);
   if(started.replay){if(started.replay.historyRevision!==row.history_revision||!!row.archived_at!==archived)throw new Refusal(409,'revision_conflict');return historyItem(row,run.value,true);}
   if(row.history_revision!==expected||!!row.archived_at===archived)throw new Refusal(409,'revision_conflict');
   if(archived&&!terminalRunStates.has(run.value.state))throw new Refusal(409,'invalid_transition',[{field:'run',reason:'conflict'}]);
   const updated=(await s.query<HistoryRow>('UPDATE transformacao.visual_preparation_runs SET archived_at=$5,archived_by=$6,history_revision=history_revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND recipe_id=$3 AND run_id=$4 RETURNING run_id,version_no,created_at,archived_at,history_revision',[...args(s,i,id),runId,archived?rt.now():null,archived?i.principal.subjectId:null])).rows[0]!;
   const decision=await authorize(rt,s,i,ref(s,i,'pipeline',id),'read',c);if(!decision.ok)throw decision.refusal;
   await audit(rt,s,i,id,archived?'visual-prep.history.archive':'visual-prep.history.restore',decision.value.policyVersion,c,{runId,historyRevision:updated.history_revision});
   const result=historyItem(updated,run.value,true);await finishIdempotent(s,i.principal.subjectId,op,key,hash,result);return result;
  },
 };
}
