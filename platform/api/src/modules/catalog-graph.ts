// Read-only composition: every node is described by its owner under the current identity.
import {Denied,createExternalDataService} from '@datacube/catalog';
import {createFunctionsService} from '@datacube/functions';
import {createQueriesService} from '@datacube/queries';
import {createAppsService} from '@datacube/apps';
import {createRunsService} from '@datacube/runs';
import type {LineageNode} from '@datacube/runs';
import {createIngestionService} from '@datacube/ingestion';
import {assertValid,Refusal} from '@datacube/contracts-ts';
import {shareDecisions} from '@datacube/policy';
import {joinSession,observeQueries,shareReads} from '@datacube/db';
import type {Database} from '@datacube/db';
import type {ResourceRef} from '@datacube/contracts-ts';
import type {TenantSession} from '@datacube/db';
import type {ResolvedIdentity} from '@datacube/identity';
import type {ApiContext} from '../module.ts';
import type {SecurityRuntime} from '../auth.ts';
import {automateServiceOf} from './automate.ts';
import {readLineage} from './catalog-lineage.ts';

type Kind='source'|'dataset'|'type'|'action'|'function'|'app'|'automation'|'query'|'run'|'notebook'|'job'|'pipeline'|'dashboard'|'analysis'|'external';
type Node={id:string;kind:Kind;resourceId:string;workspaceId:string;name:string;version?:string;state?:string;lastActivityAt?:string;catalog?:string;schema?:string;table?:string;columns?:string[];quality?:'passed'|'quarantined'|'unknown';classification?:'public'|'internal'|'restricted';properties?:number;adapter?:string};
type Edge={from:string;to:string;relation:'dependency'|'relation'|'activity';version?:string;name?:string;cardinality?:'one'|'many'};
const MAX_NODES=500,MAX_EDGES=2000,MAX_DATASETS=50,MAX_SOURCES=100;
// Run states folded into the build status of the dataset a run last wrote (the screen shows builds, not one card per run).
const RUN_ACTIVE=new Set(['accepted','queued','preparing','running','committing','cancel_requested']);
/** Helper transactions opened next to the request's one. One transaction answers one query at a time (measured on the 8470,
 * PRs #335/#336), so the independent reads (lists, the lineage of each dataset, builds, columns) are spread over these.
 * Up to HELPERS of the pool's 10 connections; a helper the pool cannot give within HELPER_WAIT_MS is not waited for. */
const HELPERS=5,HELPER_WAIT_MS=150;
async function openHelpers(db:Database|undefined,s:TenantSession,count:number):Promise<{sessions:TenantSession[];close:()=>Promise<void>}>{
 if(!db||count<1)return {sessions:[],close:async()=>{}};
 let release!:()=>void;const done=new Promise<void>(resolve=>{release=resolve;});
 let late=false;
 const helpers=Array.from({length:count},()=>{
  let opened=false,ready!:(helper:TenantSession)=>void;const session=new Promise<TenantSession>(resolve=>{ready=resolve;});
  // Same tenant and subject as the request; it shares the request's reads, decisions and query observer (joinSession).
  // One that opens after the wait is over gives its connection back at once, without reading anything.
  const run=db.withTenant(s.tenantId,async helper=>{if(late)return;joinSession(helper,s);opened=true;ready(helper);await done;},s.subject===null?{}:{subject:s.subject});
  return {run,get opened(){return opened;},session:Promise.race([session,run.then(()=>{throw new Error('helper closed before use');})])};
 });
 // A helper that cannot open (busy pool) only means fewer parallel reads.
 let timer:ReturnType<typeof setTimeout>|undefined;
 const waited=new Promise<void>(resolve=>{timer=setTimeout(resolve,HELPER_WAIT_MS);});
 await Promise.race([Promise.allSettled(helpers.map(h=>h.session)),waited]);
 clearTimeout(timer);late=true;
 const sessions:TenantSession[]=[];
 for(const h of helpers)if(h.opened)sessions.push(await h.session);
 return {sessions,close:async()=>{
  release();
  const results=await Promise.allSettled(helpers.map(h=>h.run));
  // A helper that opened and then failed (a query, its commit) fails the request like any other read.
  for(const [n,result] of results.entries())if(result.status==='rejected'&&helpers[n]!.opened)throw result.reason;
 }};
}
/** Runs `work` over the items spread over the sessions: each session takes items k, k+n, k+2n... one at a time. */
async function spread<T>(items:readonly T[],sessions:readonly TenantSession[],work:(item:T,session:TenantSession,index:number)=>Promise<void>){
 await Promise.all(sessions.map(async(session,k)=>{for(let n=k;n<items.length;n+=sessions.length)await work(items[n]!,session,n);}));
}

export type LineageGraphTiming={phasesMs:Record<string,number>;queries:Record<string,number>;dbMs:Record<string,number>;sharedHits:number;topTables:string[];topStatements:string[];helpers:number};
export async function readLineageGraph(context:ApiContext,security:SecurityRuntime,s:TenantSession,i:ResolvedIdentity,ctx:{requestId:string},report?:(timing:LineageGraphTiming)=>void){
 // Read-only GET: within this request the same check is decided (and audited) once and the same SELECT is answered once,
 // in the request's transaction and in its helpers.
 shareDecisions(s);shareReads(s);
 const helpers=await openHelpers(context.db,s,HELPERS);
 let graph:Awaited<ReturnType<typeof composeLineageGraph>>|undefined,failure:unknown,failed=false;
 try{graph=await composeLineageGraph(context,security,s,i,ctx,[s,...helpers.sessions],report);}catch(error){failed=true;failure=error;}
 try{await helpers.close();}catch(error){if(!failed){failed=true;failure=error;}}
 if(failed)throw failure;
 return graph!;
}

async function composeLineageGraph(context:ApiContext,security:SecurityRuntime,s:TenantSession,i:ResolvedIdentity,ctx:{requestId:string},pool:readonly TenantSession[],report?:(timing:LineageGraphTiming)=>void){
 // Time of each step, in millisconds, for the request log (no ids, names or accounts of what the reader can see).
 // Per step also the database round trips and their time; per table (schema.table of the statement) the slowest ones. Never parameters.
 const phases:Record<string,number>={},roundTrips:Record<string,number>={},dbMs:Record<string,number>={},tables=new Map<string,{n:number;ms:number}>(),statements=new Map<string,{n:number;ms:number}>();
 let mark=performance.now(),stepQueries=0,stepDbMs=0,sharedHits=0;
 if(report)observeQueries(s,(text,ms,shared)=>{
  if(shared){sharedHits++;return;}
  stepQueries++;stepDbMs+=ms;
  const table=/\b(?:FROM|INTO|UPDATE|JOIN)\s+([a-z_]+\.[a-z_]+)/i.exec(text)?.[1]??'other',t=tables.get(table)??{n:0,ms:0};t.n++;t.ms+=ms;tables.set(table,t);
  // The statement's first words (the code's own SQL, quoted literals and numbers removed) say which read it is; never parameters.
  const shape=text.replace(/'[^']*'/g,"''").replace(/\b\d+\b/g,'0').replace(/\s+/g,' ').trim().slice(0,72),st=statements.get(shape)??{n:0,ms:0};st.n++;st.ms+=ms;statements.set(shape,st);
 });
 const lap=(name:string)=>{const now=performance.now();phases[name]=Math.round(now-mark);roundTrips[name]=stepQueries;dbMs[name]=Math.round(stepDbMs);mark=now;stepQueries=0;stepDbMs=0;};
 const {catalog,ontology,actions}=security;
 if(!catalog||!ontology||!actions)throw new Refusal(503,'dependency_unavailable');
 const runs=context.runs??createRunsService({policy:security.policy});
 const functions=createFunctionsService({runs,ontology,policy:security.policy});
 const queries=createQueriesService({catalog,runs,policy:security.policy});
 const apps=createAppsService({catalog,ontology,actions,policy:security.policy,queries});
 const ws=i.principal.workspaceId,nodes=new Map<string,Node>(),edges=new Map<string,Edge>(),datasets=new Map<string,ResourceRef>();
 const currentActions=new Map<string,string>(),currentTypes=new Map<string,string>();
 let truncated=false;
 const key=(kind:Kind,id:string,workspaceId=ws,version?:string)=>`${kind}:${workspaceId===ws?'':encodeURIComponent(workspaceId)+':'}${encodeURIComponent(id)}${version?'@'+encodeURIComponent(version):''}`;
 const add=(kind:Kind,id:string,name:string,extra:Partial<Node>={},workspaceId=ws)=>{
  const idKey=key(kind,id,workspaceId,kind==='function'?extra.version:kind==='action'&&extra.version!==currentActions.get(id)?extra.version:kind==='type'&&extra.version!==currentTypes.get(id)?extra.version:undefined);
  if(!nodes.has(idKey)){if(nodes.size>=MAX_NODES){truncated=true;return null;}nodes.set(idKey,{id:idKey,kind,resourceId:id,workspaceId,name,...extra});}
  return idKey;
 };
 const edge=(from:string,to:string,relation:Edge['relation']='dependency',version?:string,extra:{name?:string;cardinality?:'one'|'many'}={})=>{
  if(from===to||!nodes.has(from)||!nodes.has(to))return;
  if(edges.size>=MAX_EDGES){truncated=true;return;}
  edges.set(`${from}\0${to}\0${relation}`,{from,to,relation,...(version?{version}:{}),...extra});
 };
 // Columns, quality and classification come from the Catalog owner under the same identity; a refusal leaves them out.
 const describeTable=async(id:string,name:{catalog:string;schema:string;table:string},session:TenantSession)=>{
  const table=await catalog.getTable(session,i,name,ctx);if(table instanceof Denied)return;
  const node=nodes.get(id);if(!node)return;
  Object.assign(node,{catalog:table.catalog,schema:table.schema,table:table.name,columns:table.columns.slice(0,1000).map(c=>c.name),quality:table.quality,classification:table.classification});
 };
 // Descriptions shared with readLineage (same reader, same request).
 const describeCache=new Map<string,Exclude<LineageNode,{masked:true}>|null|undefined>();
 // Tables to describe once the graph is known; read after the graph is known, in the reader's transaction.
 const describe=new Map<string,{catalog:string;schema:string;table:string}>();
 const dataset=async(ref:ResourceRef)=>{
  if(ref.tenantId!==s.tenantId||ref.kind!=='dataset')return null;
  const idKey=key('dataset',ref.id,ref.workspaceId);
  if(datasets.has(idKey))return idKey;
  if(datasets.size>=MAX_DATASETS){truncated=true;return null;}
  const found=await catalog.describeLineageDataset(s,i,ref.id,{...ctx,datasetWorkspaceId:ref.workspaceId});
  // The lineage of each dataset reads again the same description: guard the answer of the owner in the way readLineage uses.
  describeCache.set(JSON.stringify([ref.workspaceId,'dataset',ref.id]),found instanceof Denied?null:{kind:'dataset',id:ref.id,name:found.title,...(found.path?{path:found.path}:{}),...(ref.workspaceId!==ws?{resource:ref}:{})});
  if(found instanceof Denied)return null;
  const added=add('dataset',ref.id,found.title,{},ref.workspaceId);
  if(added){datasets.set(idKey,ref);const parts=found.title.split('.');if(ref.workspaceId===ws&&found.path&&parts.length===3)describe.set(added,{catalog:parts[0]!,schema:parts[1]!,table:parts[2]!});}
  return added;
 };
 // Lists are bounded and cursors are never represented as complete global inventory.
 // The five lists are independent reads of different owners, spread over the request's transaction and its helpers.
 const at=(n:number)=>pool[n%pool.length]!;
 // Two reads that need nothing from the steps before them start now on the helpers and are applied later, in the same order:
 // the catalog listing (catalogs, schemas, tables) and the Ingestion connectors.
 const listing=(async(session:TenantSession)=>{
  const catalogs=await catalog.listCatalogs(session,i,{limit:20},ctx),out={catalogsTruncated:!!catalogs.nextCursor,schemas:[] as {truncated:boolean;tables:{truncated:boolean;items:{dataset:ResourceRef;catalog:string;schema:string;name:string}[]}[]}[]};
  for(const c of catalogs.items){
   const schemas=await catalog.listSchemas(session,i,c.name,{limit:20},ctx);if(schemas instanceof Denied)continue;
   const entry={truncated:!!schemas.nextCursor,tables:[] as {truncated:boolean;items:{dataset:ResourceRef;catalog:string;schema:string;name:string}[]}[]};out.schemas.push(entry);
   for(const schema of schemas.items){const tables=await catalog.listTables(session,i,c.name,schema.name,{limit:50},ctx);if(tables instanceof Denied)continue;entry.tables.push({truncated:!!tables.nextCursor,items:tables.items});}
  }
  return out;
 })(at(pool.length-1));
 const ingestion=context.ingestion??createIngestionService({catalog,runs,policy:security.policy});
 const connectorList=ingestion.listConnectors(at(pool.length-2),i,{limit:MAX_SOURCES},ctx).catch(()=>({items:[],nextCursor:null}));
 // Awaited below; until then a failure must not surface as an unhandled rejection.
 listing.catch(()=>{});
 const automationService=context.automate??(security.actionPorts?automateServiceOf(context):null);
 const [types,definitions,functionPage,appPage,automations]=await Promise.all([
  ontology.listTypeVersions(at(0),i,100,ctx),
  actions.listDefinitions(at(1),i,{limit:100},ctx),
  functions.list(at(2),i,ctx),
  apps.list(at(3),i,{limit:100},ctx),
  automationService?automationService.list(at(4),i,{limit:100},ctx):Promise.resolve({items:[],nextCursor:null}),
 ]);
 truncated=types.truncated||!!definitions.nextCursor||!!appPage.nextCursor||!!automations.nextCursor||(!(functionPage instanceof Denied)&&functionPage.items.length===100);
 // The current versions come with the list; ensureType reuses them instead of reading each one again.
 const currentViews=new Map(types.items.map(t=>[t.ref.id,t]));
 for(const t of types.items)currentTypes.set(t.ref.id,t.ref.version);
 for(const t of types.items)add('type',t.ref.id,t.displayName||t.ref.id,{version:t.ref.version,properties:t.properties.length});
 for(const a of definitions.items)currentActions.set(a.ref.id,a.ref.version);
 // Action display name (as in the rest of the screens); without it, the technical name.
 for(const a of definitions.items)add('action',a.ref.id,a.displayName||a.ref.id,{version:a.ref.version});
 lap('lists');
 const typeCache=new Map<string,string|null>();
 const ensureType=async(id:string,version='current'):Promise<string|null>=>{
  const wanted=version==='current'?currentTypes.get(id)||'current':version,k=key('type',id,ws,wanted===currentTypes.get(id)?undefined:wanted);
  if(typeCache.has(k))return typeCache.get(k)!;if(typeCache.size>=150){truncated=true;return null;}typeCache.set(k,null);
  const t=wanted===currentTypes.get(id)&&currentViews.get(id)||await ontology.getTypeVersion(s,i,id,wanted,ctx);if(t instanceof Denied)return null;
  const node=add('type',t.ref.id,t.displayName||t.ref.id,{version:t.ref.version,properties:t.properties.length});typeCache.set(k,node);if(!node)return null;nodes.get(node)!.properties??=t.properties.length;
  for(const source of t.projection.sources??[t.projection.source]){const ds=await dataset(source.resource);if(ds)edge(ds,node);}
  for(const r of t.relations)if(r.targetType.tenantId===s.tenantId&&r.targetType.workspaceId===ws){const target=await ensureType(r.targetType.id,r.targetType.version);if(target)edge(node,target,'relation',undefined,{name:r.name,cardinality:r.cardinality});}
  return node;
 };
 for(const t of types.items)await ensureType(t.ref.id,t.ref.version);
 lap('types');
 const fnCache=new Map<string,string|null>();
 const ensureFunction=async(id:string,version:string):Promise<string|null>=>{
  const k=key('function',id,ws,version);if(fnCache.has(k))return fnCache.get(k)!;
  if(fnCache.size>=100){truncated=true;return null;}fnCache.set(k,null);
  const f=await functions.get(s,i,id,ctx);if(f instanceof Denied)return null;
  const v=await functions.version(s,i,id,version,ctx);if(v instanceof Denied)return null;
  const node=add('function',id,f.displayName||f.apiName,{version:v.version,state:f.status||'active'});fnCache.set(k,node);
  if(node)for(const p of v.parameters)if(p.objectType){const type=await ensureType(p.objectType);if(type)edge(type,node);}
  return node;
 };
 if(!(functionPage instanceof Denied))for(const f of functionPage.items)if(f.latestVersion)await ensureFunction(f.id,f.latestVersion);
 lap('functions');
 const actionCache=new Map<string,string|null>();
 const ensureAction=async(id:string,version='current'):Promise<string|null>=>{
  const v=version==='current'?currentActions.get(id):version;if(!v)return null;
  const k=key('action',id,ws,v===currentActions.get(id)?undefined:v);if(actionCache.has(k))return actionCache.get(k)!;
  if(actionCache.size>=100){truncated=true;return null;}actionCache.set(k,null);
  const view=await actions.getDefinitionVersion(s,i,id,v,ctx);if(view instanceof Denied)return null;const a=view.value;
  const node=add('action',a.ref.id,a.displayName||a.ref.id,{version:a.ref.version});actionCache.set(k,node);if(!node)return null;
  for(const t of a.affectedTypes)if(t.tenantId===s.tenantId&&t.workspaceId===ws){const type=await ensureType(t.id,t.version);if(type)edge(type,node);}
  for(const rule of a.rules??[])if(rule.kind==='function'){const fn=await ensureFunction(rule.functionId,rule.version);if(fn)edge(fn,node,'dependency',rule.version);}
  return node;
 };
 for(const a of definitions.items)await ensureAction(a.ref.id,a.ref.version);
 lap('actions');
 // App list describes the draft. Resolve its published release explicitly.
 for(const summary of appPage.items){
  if(!summary.release)continue;
  const published=await apps.get(s,i,summary.ref.id,'published',ctx);
  if(published instanceof Denied||published.application.state!=='published')continue;
  const a=published.application,kind=a.kind==='dashboard'?'dashboard':a.kind==='analysis'?'analysis':'app',id=add(kind,a.ref.id,a.title,{version:a.ref.version,state:a.state});
  if(!id)continue;
  for(const b of a.bindings){
   if(b.tenantId!==s.tenantId||b.workspaceId!==ws)continue;
   const kind=b.kind==='object-type'?'type':b.kind==='ontology-function'?'function':b.kind==='action'?'action':null;
   if(kind==='function'){const fn=await ensureFunction(b.id,b.version);if(fn)edge(fn,id,'dependency',b.version);}
   else if(kind==='action'){const a=await ensureAction(b.id,b.version);if(a)edge(a,id,'dependency',b.version);}
   else if(kind==='type'){const type=await ensureType(b.id,b.version);if(type)edge(type,id,'dependency',b.version);}
   else if(b.kind==='query'){const readable=await queries.get(s,i,b.id,null,ctx);if(!(readable instanceof Denied)){const placed=await catalog.describeWorkspaceEntry(s,i,b.id,'query',ctx);const q=add('query',b.id,placed&&!(placed instanceof Denied)?placed.name:b.id);if(q)edge(q,id,'dependency',b.version);}}
  }
 }
 lap('apps');
 for(const a of automations.items){
  const id=add('automation',a.ref.id,a.name,{state:a.state});if(!id)continue;
  if(a.condition.kind==='objects'){const type=await ensureType(a.condition.typeId);if(type)edge(type,id);}
  for(const e of a.effects){if(e.kind==='action'){const action=await ensureAction(e.actionId);if(action)edge(action,id);}else if(e.kind==='function'){const fn=await ensureFunction(e.functionId,e.version);if(fn)edge(fn,id,'dependency',e.version);}}
 }
 lap('automations');
 // Include tables without an ontology projection, from authorized namespace ports.
 const listed=await listing;truncated ||= listed.catalogsTruncated;
 // The descriptions the loop below asks for, read first spread over the transactions (the loop then finds them already read).
 const wanted=new Map<string,ResourceRef>();
 for(const schema of listed.schemas)for(const tables of schema.tables)for(const table of tables.items){const k=key('dataset',table.dataset.id,table.dataset.workspaceId);if(table.dataset.tenantId===s.tenantId&&table.dataset.kind==='dataset'&&!datasets.has(k))wanted.set(k,table.dataset);}
 await spread([...wanted.values()].slice(0,Math.max(0,MAX_DATASETS-datasets.size)),pool,async(ref,session)=>{await catalog.describeLineageDataset(session,i,ref.id,{...ctx,datasetWorkspaceId:ref.workspaceId}).catch(()=>{});});
 outer:for(const schemas of listed.schemas){
  truncated ||= schemas.truncated;
  for(const tables of schemas.tables){
   truncated ||= tables.truncated;
   for(const table of tables.items){if(datasets.size>=MAX_DATASETS){truncated=true;break outer;}const id=await dataset(table.dataset);if(id&&!describe.has(id))describe.set(id,{catalog:table.catalog,schema:table.schema,table:table.name});}
  }
 }
 lap('catalog');
 // Sources: ingestion connectors that publish into a dataset already in the graph (the Ingestion owner lists only what the reader may see).
 const connectors=await connectorList;truncated ||= !!connectors.nextCursor;
 // The source appears with the name of the file it last published (acervo.csv), as the file read in the Lineage reference; without published file, the name of the connector.
 const live=connectors.items.filter(c=>!c.archived&&c.dataset&&c.dataset.tenantId===s.tenantId&&nodes.has(key('dataset',c.dataset.id,c.dataset.workspaceId)));
 const files=live.length?await ingestion.lastPublishedFiles(s,i,live.map(c=>c.ref.id),ctx).catch(()=>new Map<string,string>()):new Map<string,string>();
 for(const c of live){
  const target=key('dataset',c.dataset!.id,c.dataset!.workspaceId);
  const id=add('source',c.ref.id,files.get(c.ref.id)||c.name||c.source,{adapter:c.adapter,...(c.watermark?{lastActivityAt:c.watermark}:{})});if(id)edge(id,target);
 }
 lap('sources');
 // External metadata ("Create lineage relationship"): the external object enters the graph only with a link that the person sees from both sides
 // (the table by the same owner describing the datasets above; the other External methadata by reading it). No loose ends, no hidden countdown.
 const external=await createExternalDataService({policy:security.policy}).lineageLinks(s,i,ctx);truncated ||= external.truncated;
 for(const link of external.links){
  const other=link.target.kind==='table'?await dataset({tenantId:s.tenantId,workspaceId:ws,kind:'dataset',id:link.target.datasetId,version:'current'})
   :add('external',link.target.id,link.target.name,{adapter:link.target.systemType,lastActivityAt:link.target.updatedAt.toISOString()});
  if(!other)continue;
  const self=add('external',link.metadata.id,link.metadata.name,{adapter:link.metadata.systemType,lastActivityAt:link.metadata.updatedAt.toISOString()});if(!self)continue;
  if(link.direction==='upstream')edge(other,self);else edge(self,other);
 }
 lap('external');
 // Owner already enforces retention, current ACL, private runs and cross-workspace scope.
 // The lineage of each dataset is read spread over the transactions and applied in the dataset order, so the graph stays the same on every read.
 const roots=[...datasets],pages=new Array<Awaited<ReturnType<typeof readLineage>>|undefined>(roots.length);
 // The execution facts of every dataset in one read (all of them already described for this reader); each readLineage below
 // still authorizes its root first and then uses its share instead of scanning the runs again.
 await runs.prefetchDatasetLineage?.(s,roots.map(([,ref])=>ref));
 await spread(roots,pool,async([,ref],session,n)=>{pages[n]=await readLineage({catalog,runs,policy:security.policy,root:ref,describeCache,omitColumns:true},session,i,ref.id,{rootKind:'dataset',direction:'both'},ctx);});
 lap('lineage');
 const builds:{root:string;run:string;at:string}[]=[];
 for(const [n,[root]] of roots.entries()){
  const page=pages[n];
  if(!page||page instanceof Denied||!('items' in page))continue;
  truncated ||= page.truncated===true;
  let lastWrite:{id:string;at:string}|null=null;
  for(const item of page.items){
   if('masked' in item)continue; // No hidden counts, labels or dangling edges.
   // Runs are not drawn one by one: the latest run that wrote the dataset gives its build status.
   if(item.kind==='run'){if(item.direction==='upstream'&&(!lastWrite||item.lastActivityAt>lastWrite.at))lastWrite={id:item.id,at:item.lastActivityAt};continue;}
   const kind=item.kind==='table'?'dataset':item.kind,workspaceId=item.resource?.workspaceId??ws;
   const id=add(kind,item.id,item.name,{lastActivityAt:item.lastActivityAt},workspaceId);if(!id)continue;
   // The node may have entered earlier by another path (links of a published app) without date: the latest activity is valid.
   const node=nodes.get(id)!;if(item.lastActivityAt&&!(node.lastActivityAt&&node.lastActivityAt>=item.lastActivityAt))node.lastActivityAt=item.lastActivityAt;
   if(item.direction==='upstream')edge(id,root,'activity');else edge(root,id,'activity');
  }
  if(lastWrite)builds.push({root,run:lastWrite.id,at:lastWrite.at});
 }
 lap('applyLineage');
 await spread(builds,pool,async(b,session)=>{const run=await runs.getRun(session,i,b.run,ctx);const node=nodes.get(b.root);if(run.ok&&node)Object.assign(node,{state:RUN_ACTIVE.has(run.value.state)?'running':run.value.state==='succeeded'?'succeeded':'failed',lastActivityAt:b.at});});
 lap('builds');
 await spread([...describe],pool,([id,name],session)=>describeTable(id,name,session));
 lap('columns');
 report?.({phasesMs:phases,queries:roundTrips,dbMs,sharedHits,helpers:pool.length-1,topTables:[...tables].sort((a,b)=>b[1].ms-a[1].ms).slice(0,10).map(([name,t])=>`${name}:${t.n}:${Math.round(t.ms)}`),
  topStatements:[...statements].sort((a,b)=>b[1].n-a[1].n).slice(0,12).map(([shape,t])=>`${t.n}:${Math.round(t.ms)}:${shape}`)});
 return assertValid('LineageGraph',{nodes:[...nodes.values()],edges:[...edges.values()],truncated});
}
