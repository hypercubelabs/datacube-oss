import { unwrap, Denied } from '@datacube/catalog';
import type { CatalogService,DescriptionContext } from '@datacube/catalog';
import { digest, isValid, Refusal } from '@datacube/contracts-ts';
import type { DashboardWidget, ResourceRef, Source } from '@datacube/contracts-ts';
import type { WithScope } from '@datacube/ai-router';
import type { DecideOptions } from '@datacube/policy';
import type { QueriesService } from '@datacube/queries';
import { hidden, inScope } from './store.ts';
import type { Context, Scope } from './store.ts';
import { identifier, safeText } from './protocol.ts';
import { redactText } from '@datacube/telemetry';
import { internalQueryPrefix } from '@datacube/queries';
import type { SearchService } from '@datacube/search';
import { sqlExecutionNeeds, tokenAllows } from './token-scope.ts';
import { AUTO_COLUMNS, AUTO_TABLES, discoverDatasets } from './discovery.ts';

// DAT-175 T3: operating context. Solves and authorizes the sources of a typed operation (evidence, ACL, current version); exits assistant.ts for the core to use.
export const assistantSchemas = {'notebook.generate':'TessNotebookGenerateRequest','sql.generate':'TessSqlGenerateRequest','sql.explain':'TessSqlExplainRequest','sql.fix':'TessSqlFixRequest','catalog.describe':'TessCatalogDescribeRequest','catalog.ask':'TessCatalogAskRequest','dashboard.widget':'TessDashboardWidgetRequest','automation.describe':'TessAutomationDescribeRequest'} as const;
export type AssistantOperation = keyof typeof assistantSchemas;
export interface Request {kind?:'catalog'|'schema'|'dataset'|'column'|'volume';id?:string;language?:string;cellSource?:string;neighbors?:{language:'python'|'sql';source:string}[];modelPolicy:string;maxOutputTokens:number;prompt?:string;sql?:string;error?:string;datasets?:ResourceRef[];dataset?:ResourceRef;columns?:string[];resultId?:string;execute?:boolean;auto?:boolean;currentWidget?:DashboardWidget;sampleAuthorizationToken?:string}
// The typed operation reads context of the Catalog even when the application does not indicate a table.
export function typedReadAllowed(ctx:Context, operation?:AssistantOperation):boolean {
 return operation==='automation.describe'||tokenAllows(ctx.tokenScopes,{family:'dados',access:'read'});
}
export function assertTypedReadScope(ctx:Context, operation?:AssistantOperation):void {
 if(!typedReadAllowed(ctx,operation))throw new Refusal(403,'forbidden');
}
export function assertTypedExecutionScope(ctx:Context, operation:AssistantOperation, input:Request):void {
 if(operation!=='sql.generate'||!input.execute)return;
 if(sqlExecutionNeeds.some(need=>!tokenAllows(ctx.tokenScopes,need)))throw new Refusal(403,'forbidden');
}
export type VolumeDescription=(scope:Scope,id:string,ctx:Context)=>Promise<DescriptionContext|Denied>;
export interface Options {policy:DecideOptions;catalog?:CatalogService;describeVolume?:VolumeDescription;queries?:Pick<QueriesService,'get'>&Partial<Pick<QueriesService,'save'|'run'>>;search?:Pick<SearchService,'query'>}
export interface Evidence {sources:Source[];content:unknown[];columns:string[];classification:'public'|'internal'|'restricted';sampleAuthorizationToken?:string}
const invalid=()=>new Refusal(400,'invalid_schema');
const unsupported=()=>new Refusal(422,'capability_unsupported');
/** Small models wrap JSON in ```json ... ``` or precede it from a sentence: accept only the external object {...}. */
export const jsonOf=(text:string)=>{const t=text.trim();const fenced=/^```(?:json)?s*([sS]*?)s*```$/i.exec(t);const body=fenced?fenced[1]!:t;const a=body.indexOf('{'),b=body.lastIndexOf('}');return a>=0&&b>a?body.slice(a,b+1):body;};
export const same=(a:unknown,b:unknown)=>digest(a)===digest(b);
// Policy is reevaluated by the owner at each reading; only the authorized content binds the receipt.
export const evidenceDigest=(value:Evidence)=>digest({content:value.content,sources:value.sources.map(({policyVersion,...source})=>source),columns:value.columns,classification:value.classification});
export const budget={cpuMillis:1000,memoryBytes:1048576,timeoutSeconds:60,inputBytes:65536,outputBytes:32768,egressHosts:[],maxCalls:1};
/** Only the owner reads data: never SQL in schema from another group or metadata sent by the client. */
export async function evidence(options:Options,scope:Scope,input:Request,ctx:Context,operation?:AssistantOperation):Promise<Evidence>{
 assertTypedReadScope(ctx,operation);
 const {session:s,identity:i}=scope,catalog=options.catalog;
 // Tag Automations: only the text of the person; no data from the catalog goes to the model.
 if(operation==='automation.describe')return {sources:[],content:[],columns:[],classification:'internal'};
 if(operation==='catalog.describe'){
  if(!catalog)throw new Refusal(503,'dependency_unavailable');
  if(input.dataset)inScope(s,i,input.dataset);
  const kind=input.kind??'dataset',id=input.id??input.dataset?.id;if(!id)throw invalid();
  if(kind==='volume'&&!options.describeVolume)throw new Refusal(503,'dependency_unavailable');
  const context=unwrap(await (kind==='volume'?options.describeVolume!(scope,id,ctx):catalog.descriptionContext(s,i,kind,id,ctx)));
  if(input.dataset&&input.dataset.version!=='current'&&input.dataset.version!==context.resource.version)throw hidden();
  if(input.columns?.some(c=>!context.columns.includes(c)))throw hidden();
  const selected=new Set(input.columns??context.columns.slice(0,256));
  const raw=context.content as Record<string,unknown>,content={...raw,...(Array.isArray(raw.columns)?{columns:raw.columns.filter(c=>selected.has((c as {name:string}).name))}:{}),...(Array.isArray(raw.comments)?{comments:raw.comments.filter(c=>selected.has((c as {name:string}).name))}:{}),...(context.columns.length>selected.size?{truncated:true}:{})};
  if(Buffer.byteLength(JSON.stringify(content))>48000)throw new Refusal(429,'quota_exceeded');
  const contentDigest=digest(content),resource=context.resource;
  // Like existing documental sources, metadata use a logical snapshot of the authenticated revision.
  const source:Source={resource,snapshot:context.snapshot??{resource,snapshotId:'revision-'+resource.version,digest:contentDigest},citationId:'s-'+contentDigest.slice(7,39),locator:context.locator,policyVersion:context.policyVersion,kind:kind==='dataset'||kind==='column'?'dataset':'document',contentDigest};
  return {sources:[source],content:[content],columns:[...selected],classification:context.classification};
 }
 const refs=input.datasets??[input.dataset!],sources:Source[]=[],content:unknown[]=[],columns:string[]=[];
 let classification:Evidence['classification']=refs.length?'public':'internal',sampleAuthorizationToken:string|undefined;
 for(const r of refs){
  if(!catalog)throw new Refusal(503,'dependency_unavailable');
  inScope(s,i,r);if(r.kind!=='dataset')throw invalid();
  let dataset,access,asset;
  try{
   // The front sends the version you saw (vN) or 'current', as with the other screens: 'current' turns the current vN.
   let label=r.version;
   if(label==='current'){const head=await catalog.datasetHeadDetail(s,i.principal.workspaceId,r.id);if(!head)throw hidden();label=`v${head.versionNo}`;}
   asset=unwrap(await catalog.getAsset(s,i,r.id,ctx));dataset=unwrap(await catalog.getDatasetVersion(s,i,r.id,label,ctx));access=unwrap(await catalog.datasetAccess(s,i,r.id,ctx));}catch(e){if(e instanceof Refusal&&[403,404].includes(e.status))throw hidden();throw e;}
  if(asset.classification==='restricted'||dataset.classification==='restricted')classification='restricted';else if(classification!=='restricted'&&(asset.classification==='internal'||dataset.classification==='internal'))classification='internal';
  // A suggestion always corresponds to the current snapshot, not to a historical schema without the current policy.
  if(!same(dataset.snapshot,access.snapshot))throw hidden();
  const allowed=new Set(access.decision.allowedColumns);
  const visible=dataset.schema.columns.filter(c=>allowed.has(c.name));
  if(!visible.length||input.columns?.some(c=>!visible.some(v=>v.name===c)))throw hidden();
  // Automatic context: only the schema, maximum AUTO_COLUMNS columns per table.
  const selected=input.columns?visible.filter(c=>input.columns!.includes(c.name)):input.auto?visible.slice(0,AUTO_COLUMNS):visible;
  columns.push(...selected.map(c=>c.name));
  const name=await catalog.tableOfDataset(s,i.principal.workspaceId,r.id);
  const value={ref:dataset.ref,...(name?{table:`${name.catalog}.${name.schema}.${name.table}`}:{}),schema:{schemaVersion:dataset.schema.schemaVersion,columns:selected},snapshot:dataset.snapshot,rowFilterDigest:access.decision.rowFilterDigest};
  content.push(value);
  const contentDigest=digest(value);
  sources.push({resource:dataset.ref,snapshot:dataset.snapshot,citationId:`s-${contentDigest.slice(7,39)}`,locator:`/v1/datasets/${r.id}/versions/${dataset.ref.version}`,policyVersion:access.decision.policyVersion,kind:'dataset',contentDigest});
 }
 if(input.resultId){
  if(!catalog)throw new Refusal(503,'dependency_unavailable');
  let sample;try{const result=unwrap(await catalog.readAssistantSample(s,i,input.resultId,input.sampleAuthorizationToken??null,ctx));sample=result.page;sampleAuthorizationToken=result.authorizationToken;}catch(e){if(e instanceof Refusal&&[403,404].includes(e.status))throw hidden();throw e;}
  if(!sources.some(source=>same(source.snapshot,sample.snapshot))||sample.schema.columns.some(c=>!columns.includes(c.name)))throw hidden();
  // The owner has already applied coluna/filtro/pessoa. Delete variable cursor from the revalidation digest.
  const value={resultId:input.resultId,snapshot:sample.snapshot,schema:sample.schema,rows:sample.rows,filterDigest:sample.page.filterDigest,order:sample.page.order};
  content.push(value);
  sources.push({...sources[0]!,citationId:`sample-${input.resultId}`,locator:`/v1/results/${input.resultId}`,contentDigest:digest(value)});
 }
 if(input.currentWidget)await validateWidget(options,scope,input.currentWidget,refs,ctx);
 if(Buffer.byteLength(JSON.stringify(content))>48000)throw new Refusal(429,'quota_exceeded');
 return {sources,content,columns,classification,...(sampleAuthorizationToken?{sampleAuthorizationToken}:{})};
}
/** Question without tables (Ask, Code, panel, dashboard wizard): the server chooses the most relevant readable tables. On the dashboard, the tables of the current widget query always enter (the new widget points to this query). Table question stays as it came. */
export async function withContext(options:Options,scope:Scope,operation:AssistantOperation,input:Request,ctx:Context):Promise<Request>{
 assertTypedReadScope(ctx,operation);
 if(!['notebook.generate','sql.generate','sql.explain','sql.fix','dashboard.widget'].includes(operation)||input.datasets?.length||input.dataset)return input;
 const question=[input.prompt,input.sql,input.cellSource,input.error].filter(Boolean).join(' ');
 const base:ResourceRef[]=[],widget=input.currentWidget;
 if(widget&&widget.kind!=='text'&&options.queries){
  if(!tokenAllows(ctx.tokenScopes,{family:'transformacao',access:'read'}))throw new Refusal(403,'forbidden');
  try{inScope(scope.session,scope.identity,widget.query);base.push(...unwrap(await options.queries.get(scope.session,scope.identity,widget.query.id,widget.query.version,ctx)).datasets);}catch{return input;}
 }
 const found=await discoverDatasets(options,scope,question,ctx,async ref=>{try{await evidence(options,scope,{...input,currentWidget:undefined,datasets:[ref],auto:true},ctx);return true;}catch(e){if(e instanceof Refusal&&[403,404,429].includes(e.status))return false;throw e;}});
 const merged=[...base,...found.filter(ref=>!base.some(x=>x.id===ref.id))].slice(0,Math.max(AUTO_TABLES,base.length));
 return merged.length?{...input,datasets:merged,auto:true}:input;
}
export async function startRun(options:Options,run:WithScope,subject:string,seed:string,sql:string,sources:Source[],ctx:Context):Promise<ResourceRef|undefined>{
 const save=options.queries?.save,submit=options.queries?.run;if(!save||!submit)return undefined;
 const refs=sources.filter(s=>s.kind==='dataset').map(s=>s.resource);if(!refs.length)return undefined;
 const stable=digest({assistant:seed}).slice(7,39);
 return run(async({session:s,identity:i})=>{
  if(i.principal.subjectId!==subject)throw hidden();
  const saved=await save(s,i,{queryId:internalQueryPrefix+'tess-'+stable,sql,dialect:'duckdb',parameters:null,parameterDefaults:{},datasets:refs,context:{catalog:'workspace',schema:'default'}},'save-'+stable,{...ctx,internal:true});
  if(!('ref' in saved)||saved.datasets.some(d=>!refs.some(r=>r.id===d.id)))return undefined;
  const submitted=await submit(s,i,{query:saved.ref,parameters:{},budget:{cpuMillis:30000,memoryBytes:268435456,timeoutSeconds:60,inputBytes:1048576,outputBytes:1048576,egressHosts:[],maxCalls:0}},'run-'+stable,ctx);
  return submitted.ok?submitted.value.run.ref:undefined;
 });
}
/** Only SELECT/WITH of an instruction becomes automatic execution; the rest the person runs in the editor. */
export const runnable=(sql:string)=>{const t=sql.trim().replace(/;\s*$/,'');return /^(select|with)\b/i.test(t)&&!t.includes(';');};
export async function validateWidget(options:Options,scope:Scope,widget:DashboardWidget,refs:ResourceRef[],ctx:Context){
 if(!isValid('DashboardWidget',widget))throw unsupported();
 if(widget.kind==='text')return;
 if(!tokenAllows(ctx.tokenScopes,{family:'transformacao',access:'read'}))throw new Refusal(403,'forbidden');
 if(!options.queries)throw new Refusal(503,'dependency_unavailable');
 inScope(scope.session,scope.identity,widget.query);
 const query=unwrap(await options.queries.get(scope.session,scope.identity,widget.query.id,widget.query.version,ctx));
 // Queries publishes entries with version=current; evidence has already confirmed the current snapshot of each concrete ref.
 if(!same(query.ref,widget.query)||query.datasets.some(r=>!refs.some(v=>same(v,r.version==='current'?{...r,version:v.version}:r))))throw hidden();
 // Mappings refer to query output columns, including aliases.
 // Dashboard validates the mappings against the actual result when performing the suggestion.
}
// Redact secrets. Always pass free text through safeText, including questions, SQL, errors, titles, Markdown, descriptions and answers.
// Preserve structural strings such as IDs, queries, column names and mappings only if they look like identifiers,
// contain a letter and pass redaction unchanged. This allows dated IDs but excludes numbers, tokens, keys and JWTs.
// Apply the same checks recursively to strings in mapping and layout objects and arrays.
const STRUCTURAL=new Set(['id','query','tenantId','workspaceId','kind','version','mapping','name','x','y','columns','value']);
const keepable=(text:string)=>identifier.test(text)&&/[A-Za-z]/.test(text)&&redactText(text)===text;
export const scrub=(value:unknown,structural=false,content=false):unknown=>typeof value==='string'?(structural&&keepable(value)?value:safeText(value,content)):Array.isArray(value)?value.map(item=>scrub(item,structural,content)):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).map(([k,item])=>[k,scrub(item,structural||STRUCTURAL.has(k),content)])):value;
const FREE=(text:unknown,content=false)=>typeof text==='string'?safeText(text,content):undefined;
export const modelView=(operation:string,input:Request,content:unknown[])=>({operation,prompt:FREE(input.prompt),sql:FREE(input.sql),error:FREE(input.error),...(operation==='notebook.generate'?{language:input.language,cellSource:FREE(input.cellSource,true),neighbors:input.neighbors?.map(c=>({language:c.language,source:FREE(c.source,true)}))}:{}),...(input.currentWidget?{currentWidget:scrub(input.currentWidget)}:{}),context:safeText(JSON.stringify(content.map(item=>{if(!item||typeof item!=='object'||Array.isArray(item))return item;const {ref,snapshot,rowFilterDigest,filterDigest,resultId,order,...rest}=item as Record<string,unknown>;const readDataset=operation==='notebook.generate'&&input.language==='python'?(ref as ResourceRef|undefined)?.id:undefined;void snapshot;void rowFilterDigest;void filterDigest;void resultId;void order;return {...rest,...(readDataset?{readDataset}:{})};})),operation==='notebook.generate')});

/** The sample token comes from the adapter within operationInput; it is not part of the operation schema and is validated by the owner (catalog) at each reading. */
export function splitInput(raw:unknown):{body:Record<string,unknown>;token?:string}{
 const {sampleAuthorizationToken,...body}=(raw??{}) as Record<string,unknown>;
 return {body,...(typeof sampleAuthorizationToken==='string'?{token:sampleAuthorizationToken}:{})};
}
export const validInput=(operation:string,raw:unknown):boolean=>Object.hasOwn(assistantSchemas,operation)&&isValid(assistantSchemas[operation as AssistantOperation],splitInput(raw).body);
