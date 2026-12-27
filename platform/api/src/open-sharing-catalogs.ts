// CON-06 (consumer, slice 2): catalogue created from an imported provider share ("Create catalog") and the LEITURA of the tables.
//   create CREATE CATALOG by the usual port; schemes and tables come from share metadata by protocol (nothing is copied); each table
//            wins a dataset without snapshot (SELECT's policy is his, as in foreign) and the name catalog.schema.table.
//   prior rows of Catalog Explorer: SELECT + USE CATALOG/USE SCHEMA checked, token opened in the vault (provider's source workspace),
//            `query` on the provider, presigned files downloaded by the consumer barrier, Parquet decoded by the snapshot reader.
//   SQL `SELECT ... FROM shared.schema.tabela [WHERE] [ORDER BY] [LIMIT]` in editor turns reading right here (plan of the evaluated federated
//            in memory, 100 000 lines limit) and result derived in dados.results (id = synthetic run already `succeeded`), readable in GET /v1/results/{run}.
// Network never within database transaction (idle_in_transaction_session_timeout of 30 s and pool connection stuck): each operation is a
// SharingDeferred in three stages: (A) short transaction that authorizes, confers the provider and opens the token; (B) network with full time, outside
// any transaction, zeroed token at the end; (C) short transaction that reconstitutes authorization and provider (repeal/removal in the middle) and records.
// Read only: writing is refused. Token never appears in response, track, error or log.
import {randomUUID} from 'node:crypto';
import {record} from '@datacube/audit';
import {Denied,beginIdempotent,finishIdempotent,hidden,sharingProviderRow,toSharingTable} from '@datacube/catalog';
import type {CatalogService,OpenSharingProviders,SharingProviderCredential,SharingTableAccess,SharingTableRow} from '@datacube/catalog';
import {Refusal,assertValid,digest,isValid} from '@datacube/contracts-ts';
import type {LogicalColumn,LogicalSchema,OpenSharingCatalog,OpenSharingCatalogPage,OpenSharingCatalogRequest,OpenSharingTablePage,OpenSharingTableRows,ResourceRef,Run,TypedValue} from '@datacube/contracts-ts';
import type {TenantSession} from '@datacube/db';
import type {ResolvedIdentity} from '@datacube/identity';
import {FEDERATED_MAX_ROWS,WRITE_VERBS,parseFederatedSelect,statementVerb} from '@datacube/ingestion';
import type {FederatedPlan} from '@datacube/ingestion';
import {catalogExecutionPolicyVersion,currentPolicyVersion,ensureOwnerRead} from '@datacube/policy';
import type {DecideOptions} from '@datacube/policy';
import type {FederatedQueries,ForeignTableName,QueriesContext} from '@datacube/queries';
import type {Outcome,SubmitResult} from '@datacube/runs';
import {signCursor,verifyCursor} from '@datacube/search';
import {isMetastoreAdmin} from '../../catalog/src/governed-tags.ts';
import {decodeSnapshotParquet} from '../../storage/src/snapshot-parquet.ts';
import {sharingRefusal} from './open-sharing-consumer.ts';
import type {SharingProviderClient} from './open-sharing-consumer.ts';

export interface SharingCatalogsOptions {catalog:CatalogService;policy:DecideOptions;providers:OpenSharingProviders;client:SharingProviderClient;now?:()=>Date}
interface Ctx {requestId:string;traceId?:string}
interface CatalogRow {workspace_id:string;catalog_name:string;provider_id:string;share_name:string;owner_subject_id:string;revision:number;created_at:Date;schemas:string;tables:string;provider_name:string|null}
type Predicate=NonNullable<FederatedPlan['where']>;
const NAME=/^[a-z0-9][a-z0-9_]{0,62}$/;
export const MAX_READ_ROWS=FEDERATED_MAX_ROWS,MAX_READ_CELLS=2_000_000,READ_DEADLINE_MS=25_000;
/**
 * * Three-phase operation. `fetch` runs out of transaction (network) and returns what the C phase saves; `commit` runs in a new transaction, with the
 * identity solved again, and reconfigures authorization and provider. Token lives only within `fetch` and is zeroed out at the end of it.
 */
export class SharingDeferred<F,R>{
 readonly fetch:()=>Promise<F>;
 readonly commit:(s:TenantSession,i:ResolvedIdentity,fetched:F)=>Promise<R|Denied>;
 constructor(fetch:()=>Promise<F>,commit:(s:TenantSession,i:ResolvedIdentity,fetched:F)=>Promise<R|Denied>){this.fetch=fetch;this.commit=commit;}
}
const pendingRuns=new WeakMap<Run,SharingDeferred<TypedValue[][],Outcome<SubmitResult>>>();
/** Run returned by the federated port in phase A: the query module finishes phases B and C before responding. */
export const sharingDeferredOf=(run:Run)=>pendingRuns.get(run);
/** Datacube Catalog name for a share identifier: lowercase, digits and `_`; the original is in share_schema/share_table. */
export const unityName=(text:string):string=>{const base=text.toLowerCase().replace(/[^a-z0-9_]+/g,'_').replace(/^_+|_+$/g,'');return (NAME.test(base)?base:'t_'+base).slice(0,63);};
const readOnly=():Refusal=>new Refusal(403,'forbidden',[{field:'body.sql',reason:'denied'}],{errorClass:'unsupported_statement',message:'[SHARED_TABLE_READ_ONLY] Shared catalogs are read-only: OpenSharing never writes to the provider.'});
const unsupported=(message:string)=>new Refusal(422,'capability_unsupported',[{field:'body.sql',reason:'unsupported'}],{errorClass:'unsupported_statement',message});
const ref=(s:TenantSession,workspaceId:string,kind:string,id:string,version='current'):ResourceRef=>({tenantId:s.tenantId,workspaceId,kind,id,version});
async function catalogRow(s:TenantSession,w:string,name:string):Promise<CatalogRow|null>{
 return (await s.query<CatalogRow>(`SELECT c.*,p.name AS provider_name,
  (SELECT count(DISTINCT t.schema_name) FROM dados.open_sharing_tables t WHERE t.tenant_id=c.tenant_id AND t.workspace_id=c.workspace_id AND t.catalog_name=c.catalog_name) AS schemas,
  (SELECT count(*) FROM dados.open_sharing_tables t WHERE t.tenant_id=c.tenant_id AND t.workspace_id=c.workspace_id AND t.catalog_name=c.catalog_name) AS tables
  FROM dados.open_sharing_catalogs c LEFT JOIN dados.open_sharing_providers p ON p.tenant_id=c.tenant_id AND p.workspace_id=c.workspace_id AND p.provider_id=c.provider_id
  WHERE c.tenant_id=$1 AND c.workspace_id=$2 AND c.catalog_name=$3`,[s.tenantId,w,name])).rows[0]??null;
}
// --- assessment in memory of the SELECT plan (same grammar as federated: projection, WHERE, ORDER BY, LIMIT) ---
const numeric=new Set(['integer','double','decimal']);
function compareCells(type:string,a:TypedValue,b:TypedValue):number{
 if(a.type==='null'||b.type==='null')return a.type===b.type?0:a.type==='null'?1:-1;
 if(numeric.has(type)){const x=Number(a.value),y=Number(b.value);return x<y?-1:x>y?1:0;}
 if(type==='boolean')return Number(a.value)-Number(b.value);
 const x=String(a.value),y=String(b.value);return x<y?-1:x>y?1:0;
}
/** SQL literal in column type; incompatible type (text against number, number against boolean...) is rejected in plan, never silent "false". */
function literalCell(column:LogicalColumn,literal:{kind:string;value?:unknown;text?:string}):TypedValue|null{
 if(literal.kind==='null')return null;
 const ok=literal.kind==='number'?numeric.has(column.type):literal.kind==='boolean'?column.type==='boolean':!numeric.has(column.type)&&column.type!=='boolean';
 if(!ok)throw unsupported(`[SHARED_TABLE_QUERY_UNSUPPORTED] The literal compared with column ${column.name} (${column.type}) has an incompatible type.`);
 if(literal.kind==='number')return {type:'double',value:String(Number(literal.text))} as TypedValue;
 if(literal.kind==='boolean')return {type:'boolean',value:literal.value as boolean};
 return {type:'string',value:String(literal.value)};
}
function likeMatcher(pattern:string):RegExp{let out='^';for(const ch of pattern){if(ch==='%')out+='[\\s\\S]*';else if(ch==='_')out+='[\\s\\S]';else out+=ch.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');}return new RegExp(out+'$','s');}
type Index=Map<string,{at:number;column:LogicalColumn}>;
/** Check predicate literal types before any line (unable plan = 422 before network). */
function validate(predicate:Predicate,index:Index):void{
 switch(predicate.op){
  case 'and':case 'or':predicate.items.forEach(item=>validate(item,index));return;
  case 'not':validate(predicate.item,index);return;
  case 'compare':literalCell(index.get(predicate.column)!.column,predicate.value);return;
  case 'in':predicate.values.forEach(v=>literalCell(index.get(predicate.column)!.column,v));return;
  case 'like':if(numeric.has(index.get(predicate.column)!.column.type)||index.get(predicate.column)!.column.type==='boolean')throw unsupported('[SHARED_TABLE_QUERY_UNSUPPORTED] LIKE applies to text columns only.');return;
  default:return;
 }
}
function evaluate(predicate:Predicate,row:TypedValue[],index:Index):boolean{
 switch(predicate.op){
  case 'and':return predicate.items.every(item=>evaluate(item,row,index));
  case 'or':return predicate.items.some(item=>evaluate(item,row,index));
  case 'not':return !evaluate(predicate.item,row,index);
  case 'null':{const c=index.get(predicate.column)!;return (row[c.at]!.type==='null')!==predicate.negate;}
  case 'compare':{const c=index.get(predicate.column)!,cell=row[c.at]!;if(cell.type==='null')return false;const other=literalCell(c.column,predicate.value);if(!other)return false;const d=compareCells(c.column.type,cell,other);
   switch(predicate.comparator){case '=':return d===0;case '<>':return d!==0;case '<':return d<0;case '<=':return d<=0;case '>':return d>0;default:return d>=0;}}
  case 'in':{const c=index.get(predicate.column)!,cell=row[c.at]!;if(cell.type==='null')return false;const hit=predicate.values.some(v=>{const other=literalCell(c.column,v);return !!other&&compareCells(c.column.type,cell,other)===0;});return hit!==predicate.negate;}
  case 'like':{const c=index.get(predicate.column)!,cell=row[c.at]!;if(cell.type==='null')return false;return likeMatcher(predicate.pattern).test(String(cell.value))!==predicate.negate;}
 }
}
export function validatePlan(plan:FederatedPlan,columns:LogicalColumn[]):void{
 const index:Index=new Map(columns.map((column,at)=>[column.name,{at,column}]));
 if(plan.where)validate(plan.where,index);
}
export function applyPlan(plan:FederatedPlan,columns:LogicalColumn[],rows:TypedValue[][]):TypedValue[][]{
 const index:Index=new Map(columns.map((column,at)=>[column.name,{at,column}]));
 let kept=plan.where?rows.filter(row=>evaluate(plan.where!,row,index)):rows;
 if(plan.orderBy.length)kept=[...kept].sort((a,b)=>{for(const o of plan.orderBy){const c=index.get(o.column)!;const d=compareCells(c.column.type,a[c.at]!,b[c.at]!);if(d)return o.direction==='DESC'?-d:d;}return 0;});
 if(plan.limit!==null)kept=kept.slice(0,plan.limit);
 return kept.map(row=>plan.projection.map(p=>row[index.get(p.source)!.at]!));
}
export function createSharingCatalogs(options:SharingCatalogsOptions){
 const now=options.now??(()=>new Date()),{catalog,policy,providers,client}=options;
 const view=(s:TenantSession,row:CatalogRow,displayName=row.catalog_name):OpenSharingCatalog=>assertValid<OpenSharingCatalog>('OpenSharingCatalog',{
  ref:ref(s,row.workspace_id,'open-sharing-catalog',row.catalog_name,String(row.revision)),name:displayName,providerId:row.provider_id,providerName:row.provider_name,share:row.share_name,ownerSubjectId:row.owner_subject_id,
  schemas:Number(row.schemas),tables:Number(row.tables),revision:row.revision,createdAt:row.created_at.toISOString()});
 /** The catalogue visible to the person (consumer name, link and policy of the catalog), or Denied. */
 async function visible(s:TenantSession,i:ResolvedIdentity,name:string,ctx:Ctx):Promise<{row:CatalogRow;displayName:string}|Denied>{
  const seen=await catalog.getCatalogMetadata(s,i,name,ctx);if(seen instanceof Denied)return seen;
  const row=await catalogRow(s,seen.ref.workspaceId,seen.ref.id);if(!row)return hidden();
  return {row,displayName:seen.name};
 }
 async function page<T>(s:TenantSession,i:ResolvedIdentity,items:T[],query:{limit?:number;cursor?:string},resource:string){
  const limit=query.limit??50;if(!Number.isInteger(limit)||limit<1||limit>100)throw new Refusal(400,'invalid_schema');
  const binding={t:s.tenantId,w:i.principal.workspaceId,u:i.principal.subjectId,p:await currentPolicyVersion(s,i.principal.workspaceId,policy.versionKey),r:resource,f:''};
  const offset=query.cursor?verifyCursor(policy.versionKey,'workspace-cursor',query.cursor,binding,now().getTime()):0;
  return {items:items.slice(offset,offset+limit),nextCursor:items.length>offset+limit?signCursor(policy.versionKey,'workspace-cursor',binding,offset+limit,now().getTime()+600000):null};
 }
 /** Catalogue provider: removed or with an expired profile refuse with clear reason. */
 async function providerOf(s:TenantSession,row:SharingTableRow){
  const provider=await sharingProviderRow(s,row.workspace_id,row.provider_id);
  if(!provider)throw new Refusal(403,'credential_missing',[{field:'provider',reason:'denied'}],{message:'The provider of this shared catalog was removed. Import the provider again and create a new catalog.'});
  return provider;
 }
 /** Phase A of reading: access (SELECT + USE + governance), visible columns and open credentials. */
 async function prepareRead(s:TenantSession,i:ResolvedIdentity,name:ForeignTableName,ctx:Ctx,purpose:string):Promise<{access:SharingTableAccess;columns:LogicalColumn[];credential:SharingProviderCredential}|Denied>{
  const access=await catalog.sharingTableAccess(s,i,name,ctx);if(access instanceof Denied)return access;
  const columns=visibleColumns(access);if(!columns.length)return hidden();
  const credential=await providers.credential(s,i.principal,ctx.requestId,await providerOf(s,access.row),purpose);
  return {access,columns,credential};
 }
 /** Phase C of the reading: same new authorization (repeal of SELECT or provider in the middle of the network discards result). */
 async function recheckRead(s:TenantSession,i:ResolvedIdentity,name:ForeignTableName,ctx:Ctx,before:SharingTableAccess):Promise<SharingTableAccess|Denied>{
  const access=await catalog.sharingTableAccess(s,i,name,ctx);if(access instanceof Denied)return access;
  if(access.row.dataset_id!==before.row.dataset_id||access.decision.allowedColumns.join()!==before.decision.allowedColumns.join())return hidden();
  const provider=await providerOf(s,access.row);
  if(provider.token_expires_at&&provider.token_expires_at.getTime()<=now().getTime())throw new Refusal(403,'credential_missing',[{field:'profile.expirationTime',reason:'expired'}],{message:'The provider profile has expired. Import a new profile from the provider to restore access.'});
  return access;
 }
 /** Phase B: low and decodes the table (visible columns), with line, cell and total time limits; the token is zeroed at the end. */
 async function fetchRows(credential:SharingProviderCredential,row:SharingTableRow,columns:LogicalColumn[],limitHint?:number):Promise<TypedValue[][]>{
  const deadline=Date.now()+READ_DEADLINE_MS,rows:TypedValue[][]=[];
  const expired=()=>new Refusal(429,'quota_exceeded',[],{message:'Reading the shared table took longer than the request allows.'});
  try{
   const query=await client.query(credential,row.share_name,row.share_schema,row.share_table,limitHint);
   const remote=new Map(query.columns.map(c=>[c.name,c]));
   for(const c of columns){const r=remote.get(c.name);if(!r||r.type!==c.type)throw new Refusal(409,'snapshot_conflict',[{field:'columns',reason:'conflict'}],{message:'The provider changed the schema of this table (column '+c.name+'). Create the catalog again to pick up the new schema.'});}
   for(const file of query.files){
    if(Date.now()>=deadline)throw expired();
    const bytes=await client.file(file,Math.max(1000,deadline-Date.now()));
    for await(const event of decodeSnapshotParquet(bytes,columns)){
     if(event.kind!=='batch')continue;
     if(Date.now()>=deadline)throw expired();
     for(const r of event.batch){rows.push(r);if(rows.length>MAX_READ_ROWS||rows.length*columns.length>MAX_READ_CELLS)throw new Refusal(429,'quota_exceeded',[],{errorClass:'result_too_large',message:'The shared table has more rows than this installation reads in one query (limit '+MAX_READ_ROWS+'). Add a WHERE or LIMIT.'});}
    }
   }
  }catch(error){
   if(error instanceof Refusal)throw error;
   if(error instanceof Error&&error.message==='snapshot_read_unavailable')throw new Refusal(422,'capability_unsupported',[],{message:'The provider delivered a file this installation cannot read (parquet_unsupported).'});
   throw sharingRefusal(error);
  }finally{credential.token.fill(0);}
  return rows;
 }
 const visibleColumns=(access:SharingTableAccess)=>{const allowed=new Set(access.decision.allowedColumns);return access.row.columns.filter(c=>allowed.has(c.name));};
 interface Discovered {name:string;schema:string;share:string;columns:LogicalColumn[];unsupported:string[]}
 const service={
  /** Phase A: Valid, idempotence replay, provider visible to admin and credentials. B/C phases in SharingDeferred. */
  async create(s:TenantSession,i:ResolvedIdentity,providerId:string,request:unknown,key:string,ctx:Ctx):Promise<OpenSharingCatalog|Denied|SharingDeferred<Discovered[],OpenSharingCatalog>>{
   if(!isValid('OpenSharingCatalogRequest',request))throw new Refusal(400,'invalid_schema',[{field:'body',reason:'invalid'}]);
   const body=request as OpenSharingCatalogRequest,p=i.principal,w=p.workspaceId;
   const op='open-sharing.catalog.create',d=digest({workspaceId:w,providerId,body}),started=await beginIdempotent<OpenSharingCatalog>(s,p.subjectId,op,key,d);
   if(started.replay){const again=await visible(s,i,started.replay.name,ctx);return again instanceof Denied?again:view(s,again.row,again.displayName);}
   // The provider is only visible to the metastore admin (such as "USE PROVIDER"); nonexistent, from another workspace or without permission respond 404.
   const provider=await sharingProviderRow(s,w,providerId);
   if(!provider||i.delegate||p.delegatedSubjectId||!await isMetastoreAdmin(s,i))return hidden();
   if(await catalog.getCatalogMetadata(s,i,body.name,ctx) instanceof Denied===false)throw new Refusal(409,'revision_conflict',[{field:'body.name',reason:'conflict'}]);
   const credential=await providers.credential(s,p,ctx.requestId,provider,'create-catalog');
   const fetch=async():Promise<Discovered[]>=>{
    const deadline=Date.now()+READ_DEADLINE_MS;
    try{
     const listed=await client.allTables(credential,body.share);
     if(!listed.length)throw new Refusal(422,'capability_unsupported',[{field:'share',reason:'unsupported'}],{message:'The share has no tables to mount.'});
     if(listed.length>200)throw new Refusal(422,'capability_unsupported',[{field:'share',reason:'unsupported'}],{message:'The share has more than 200 tables.'});
     const tables:Discovered[]=[];
     for(const t of listed){
      if(Date.now()>=deadline)throw new Refusal(429,'quota_exceeded',[],{message:'Reading the share metadata took longer than the request allows.'});
      const meta=await client.metadata(credential,body.share,t.schema,t.name);if(!meta.columns.length)continue;tables.push({...t,columns:meta.columns,unsupported:meta.unsupported});
     }
     if(!tables.length)throw new Refusal(422,'capability_unsupported',[{field:'share',reason:'unsupported'}],{message:'No table of the share has columns this installation can read.'});
     return tables;
    }catch(error){if(error instanceof Refusal)throw error;throw sharingRefusal(error);}
    finally{credential.token.fill(0);}
   };
   const commit=async(s2:TenantSession,i2:ResolvedIdentity,tables:Discovered[]):Promise<OpenSharingCatalog|Denied>=>{
    const p2=i2.principal;
    const again=await beginIdempotent<OpenSharingCatalog>(s2,p2.subjectId,op,key,d);
    if(again.replay){const seen=await visible(s2,i2,again.replay.name,ctx);return seen instanceof Denied?seen:view(s2,seen.row,seen.displayName);}
    // Reconfigures the provider (removed or exchanged during the network) and those who ask.
    const current=await sharingProviderRow(s2,p2.workspaceId,providerId);
    if(!current||current.revision!==provider.revision||i2.delegate||p2.delegatedSubjectId||!await isMetastoreAdmin(s2,i2))return hidden();
    // Datacube Catalog names for schemes and tables; two share objects that saw the same name is conflict, do not choose silent.
    const schemas=new Map<string,string>(),named=new Map<string,Discovered>();
    for(const t of tables){
     const schema=unityName(t.schema),table=unityName(t.name),prior=schemas.get(schema);
     if(prior!==undefined&&prior!==t.schema)throw new Refusal(409,'revision_conflict',[{field:'schema',reason:'conflict'}],{message:`Schemas "${prior}" and "${t.schema}" would both be named ${schema}.`});
     schemas.set(schema,t.schema);const full=schema+'.'+table;
     if(named.has(full))throw new Refusal(409,'revision_conflict',[{field:'table',reason:'conflict'}],{message:`Two tables would both be named ${full}.`});
     named.set(full,t);
    }
    // CREATE CATALOG by the usual port (politics, single name in the tenant, index, track). From now on any refusal undoes the entire transaction.
    const created=await catalog.createCatalog(s2,i2,{name:body.name},key+':catalog',ctx);if(created instanceof Denied)return created;
    await s2.query('INSERT INTO dados.open_sharing_catalogs(tenant_id,workspace_id,catalog_name,provider_id,share_name,owner_subject_id,created_at) VALUES($1,$2,$3,$4,$5,$6,$7)',[s2.tenantId,p2.workspaceId,body.name,providerId,body.share,p2.subjectId,now()]);
    for(const [schema] of schemas){const made=await catalog.createSchema(s2,i2,body.name,{name:schema},key+':schema:'+schema,ctx);if(made instanceof Denied)throw made.refusal;}
    for(const [full,t] of named){
     const [schema,table]=full.split('.') as [string,string];
     const asset=await catalog.createAsset(s2,i2,{parent:null,kind:'dataset',name:table,classification:'internal'},key+':table:'+full,{...ctx,tableSchema:{catalog:body.name,schema}});
     if(asset instanceof Denied)throw asset.refusal;
     const datasetId=asset.ref.id;
     await catalog.registerTable(s2,p2.workspaceId,{catalog:body.name,schema,table,datasetId,createdBy:p2.subjectId,now:now(),ownershipActor:p2,requestId:ctx.requestId});
     await ensureOwnerRead(s2,{actor:p2,requestId:ctx.requestId},{workspaceId:p2.workspaceId,datasetId,subject:{kind:p2.subjectKind,id:p2.subjectId},columns:t.columns.map(c=>c.name)});
     await s2.query('INSERT INTO dados.open_sharing_tables(tenant_id,workspace_id,catalog_name,schema_name,table_name,dataset_id,share_schema,share_table,columns,unsupported_columns,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11)',
      [s2.tenantId,p2.workspaceId,body.name,schema,table,datasetId,t.schema,t.name,JSON.stringify(t.columns),JSON.stringify(t.unsupported),now()]);
    }
    await record(s2,{principal:p2,operation:op,resource:{kind:'open-sharing-catalog',id:body.name},decision:'allowed',policyVersion:await currentPolicyVersion(s2,p2.workspaceId,policy.versionKey),requestId:ctx.requestId,payload:{provider:providerId,share:body.share,schemas:schemas.size,tables:named.size}});
    const result=view(s2,(await catalogRow(s2,p2.workspaceId,body.name))!);
    await finishIdempotent(s2,p2.subjectId,op,key,d,result);
    return result;
   };
   return new SharingDeferred(fetch,commit);
  },
  async get(s:TenantSession,i:ResolvedIdentity,name:string,ctx:Ctx):Promise<OpenSharingCatalog|Denied>{
   const seen=await visible(s,i,name,ctx);return seen instanceof Denied?seen:view(s,seen.row,seen.displayName);
  },
  async list(s:TenantSession,i:ResolvedIdentity,query:{limit?:number;cursor?:string},ctx:Ctx):Promise<OpenSharingCatalogPage>{
   const rows=(await s.query<{catalog_id:string}>('SELECT c.catalog_id FROM dados.open_sharing_catalogs o JOIN dados.catalogs c ON c.tenant_id=o.tenant_id AND c.workspace_id=o.workspace_id AND c.catalog_name=o.catalog_name WHERE o.tenant_id=$1 ORDER BY c.catalog_name LIMIT 1001',[s.tenantId])).rows;
   if(rows.length>1000)throw new Refusal(422,'quota_exceeded');
   const items:OpenSharingCatalog[]=[];
   for(const row of rows){const seen=await visible(s,i,row.catalog_id,ctx);if(!(seen instanceof Denied))items.push(view(s,seen.row,seen.displayName));}
   items.sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
   return assertValid<OpenSharingCatalogPage>('OpenSharingCatalogPage',await page(s,i,items,query,'open-sharing-catalogs'));
  },
  async tables(s:TenantSession,i:ResolvedIdentity,name:string,query:{limit?:number;cursor?:string;schema?:string},ctx:Ctx):Promise<OpenSharingTablePage|Denied>{
   const rows=await catalog.sharingTables(s,i,name,query.schema,ctx);if(rows instanceof Denied)return rows;
   return assertValid<OpenSharingTablePage>('OpenSharingTablePage',await page(s,i,rows.map(row=>toSharingTable(s,row)),query,'open-sharing-tables:'+name+':'+(query.schema??'')));
  },
  async table(s:TenantSession,i:ResolvedIdentity,name:ForeignTableName,ctx:Ctx){
   const access=await catalog.sharingTableAccess(s,i,name,ctx);return access instanceof Denied?access:toSharingTable(s,access.row);
  },
  /** Previa (Catalog Explorer and `/rows`): the first `limit` rows of columns that a person can read. Phase A here; B and C in SharingDeferred. */
  async rows(s:TenantSession,i:ResolvedIdentity,name:ForeignTableName,limit:number,ctx:Ctx):Promise<Denied|SharingDeferred<TypedValue[][],OpenSharingTableRows>>{
   if(!Number.isInteger(limit)||limit<1||limit>1000)throw new Refusal(400,'invalid_schema',[{field:'limit',reason:'invalid'}]);
   const prepared=await prepareRead(s,i,name,ctx,'preview');if(prepared instanceof Denied)return prepared;
   const {access,columns,credential}=prepared;
   return new SharingDeferred(()=>fetchRows(credential,access.row,columns,limit),async(s2,i2,all)=>{
    const again=await recheckRead(s2,i2,name,ctx,access);if(again instanceof Denied)return again;
    await record(s2,{principal:i2.principal,operation:'open-sharing.catalog.preview',resource:{kind:'dataset',id:again.row.dataset_id},decision:'allowed',policyVersion:again.decision.policyVersion,requestId:ctx.requestId,payload:{catalog:again.row.catalog_name,table:again.row.schema_name+'.'+again.row.table_name,rows:Math.min(limit,all.length)}});
    // `limitHint` is a suggestion to the provider: it can send more; the limit is worth here.
    return assertValid<OpenSharingTableRows>('OpenSharingTableRows',{schema:{schemaVersion:'v1',columns},rows:all.slice(0,limit),rowCount:all.length,truncated:all.length>limit});
   });
  },
  // --- federated query port (@datacube/queries): table shared in the editor SQL ---
  async lookup(s:TenantSession,i:ResolvedIdentity,name:ForeignTableName,ctx:QueriesContext):Promise<boolean>{
   const seen=await catalog.getCatalogMetadata(s,i,name.catalog,ctx);if(seen instanceof Denied)return false;
   return !!await catalog.sharingTableRow(s,seen.ref.workspaceId,{...name,catalog:seen.ref.id});
  },
  async access(s:TenantSession,i:ResolvedIdentity,name:ForeignTableName,ctx:QueriesContext):Promise<Denied|null>{
   const access=await catalog.sharingTableAccess(s,i,name,ctx);return access instanceof Denied?access:null;
  },
  /** Phase A: Flat and credential; returns a Run `accepted` whose SharingDeferred the query module terminates (B: network; C: derivative result). */
  async run(s:TenantSession,i:ResolvedIdentity,input:{sql:string;table:ForeignTableName;query:ResourceRef},_key:string,ctx:QueriesContext):Promise<Outcome<SubmitResult>>{
   if(WRITE_VERBS.has(statementVerb(input.sql)))return {ok:false,refusal:readOnly()};
   const prepared=await prepareRead(s,i,input.table,ctx,'query');if(prepared instanceof Denied)return {ok:false,refusal:prepared.refusal};
   const {access,columns,credential}=prepared;
   let plan:FederatedPlan;
   try{plan=parseFederatedSelect(input.sql,{parts:[input.table.catalog,input.table.schema,input.table.table],columns});validatePlan(plan,columns);}
   catch(error){credential.token.fill(0);if(error instanceof Refusal)return {ok:false,refusal:error};throw error;}
   const runId=randomUUID(),runRef=ref(s,i.principal.workspaceId,'run',runId,'1'),createdAt=now().toISOString(),specDigest=digest({sql:input.sql,table:input.table});
   const runView=(state:Run['state']):Run=>assertValid<Run>('Run',{ref:runRef,state,specDigest,attemptIds:[],activeAttemptId:null,correlation:{requestId:ctx.requestId,traceId:ctx.traceId??ctx.requestId,runId},createdAt,revision:1,from_result_cache:false,cache_origin_statement_id:runId});
   const pending=runView('accepted');
   // limitHint only without WHERE and without ORDER BY: the provider can send MENOS files to cover the hint without knowing about the filter
   // (we do not send predicateHints), and filtro/ordena applied here on a subset would give wrong result.
   const limitHint=plan.where||plan.orderBy.length?undefined:plan.limit??undefined;
   pendingRuns.set(pending,new SharingDeferred(()=>fetchRows(credential,access.row,columns,limitHint),async(s2,i2,all):Promise<Outcome<SubmitResult>>=>{
    const again=await recheckRead(s2,i2,input.table,ctx,access);if(again instanceof Denied)return {ok:false,refusal:again.refusal};
    const rows=applyPlan(plan,columns,all),schema:LogicalSchema={schemaVersion:'v1',columns:plan.columns};
    const policyVersion=await catalogExecutionPolicyVersion(s2,i2,[],policy.versionKey);
    const stored=await catalog.storeDerivedResult(s2,i2,{resultId:runId,run:runRef,sources:[],schema,rows,policyVersion,ttlSeconds:3600},{requestId:ctx.requestId});
    if(stored instanceof Denied)return {ok:false,refusal:stored.refusal};
    await record(s2,{principal:i2.principal,operation:'open-sharing.catalog.query',resource:{kind:'dataset',id:again.row.dataset_id},decision:'allowed',policyVersion:again.decision.policyVersion,requestId:ctx.requestId,payload:{run:runId,catalog:again.row.catalog_name,table:again.row.schema_name+'.'+again.row.table_name,query:input.query.id,sqlDigest:digest(input.sql),rows:rows.length}});
    return {ok:true,value:{run:runView('succeeded'),replay:false}};
   }));
   return {ok:true,value:{run:pending,replay:false}};
  },
 } satisfies FederatedQueries&Record<string,unknown>;
 return service;
}
export type SharingCatalogs=ReturnType<typeof createSharingCatalogs>;
/** Compound federated door: the foreign table goes to the database worker; the shared one is read here. A table only houses one of the two. */
export function composeFederated(foreign:FederatedQueries|null,sharing:FederatedQueries):FederatedQueries{
 if(!foreign)return sharing;
 const pick=async(s:TenantSession,i:ResolvedIdentity,name:ForeignTableName,ctx:QueriesContext)=>await sharing.lookup(s,i,name,ctx)?sharing:await foreign.lookup(s,i,name,ctx)?foreign:null;
 return {
  async lookup(s,i,name,ctx){return (await pick(s,i,name,ctx))!==null;},
  async access(s,i,name,ctx){const port=await pick(s,i,name,ctx);return port?port.access(s,i,name,ctx):hidden();},
  async run(s,i,input,key,ctx){const port=await pick(s,i,input.table,ctx);return port?port.run(s,i,input,key,ctx):{ok:false,refusal:hidden().refusal};},
 };
}
