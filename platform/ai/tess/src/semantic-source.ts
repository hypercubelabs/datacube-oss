import {digest,Refusal} from '@datacube/contracts-ts';
import type {ResourceRef,SemanticSourceRequest,ObjectRecord,TypedValue} from '@datacube/contracts-ts';
import {Denied} from '@datacube/catalog';
import type {TenantSession} from '@datacube/db';
import type {ResolvedIdentity} from '@datacube/identity';
import type {DecideOptions} from '@datacube/policy';
import type {OntologyService} from '@datacube/ontology';
import {createStore} from './store.ts';
import {createMediaExtractionService} from './media-extraction.ts';
import type {MediaSourcePort} from './media-extraction.ts';
import {SemanticSourceError} from './semantic-table.ts';
import type {SemanticTablePort,SemanticTableName} from './semantic-table.ts';

export type SemanticContext={requestId:string};
export type SemanticChunk={key:string;origin:ResourceRef;title:string;text:string;location:{property?:string;page?:number;startMillis?:number;endMillis?:number};classification:'public'|'internal'|'restricted';digest:string;provenance:{source:SemanticSourceRequest;objectId?:string;part:number;segment?:number;rowKey?:string};row?:{key:string;columns:Record<string,TypedValue>}};
export interface SemanticSourcePort {
 expand(s:TenantSession,i:ResolvedIdentity,source:SemanticSourceRequest,ctx:SemanticContext):Promise<SemanticChunk[]>;
 revalidate(s:TenantSession,i:ResolvedIdentity,chunk:SemanticChunk,ctx:SemanticContext):Promise<SemanticChunk|null>;
 /** Cheap validation at create/rebuild (access and columns) when reading every source would be too heavy. */
 check?(s:TenantSession,i:ResolvedIdentity,source:SemanticSourceRequest,ctx:SemanticContext):Promise<void>;
}
/** Rows read from a table at once, and chunks per index (same cap as every other source). */
export const SEMANTIC_TABLE_MAX_ROWS=1000,SEMANTIC_MAX_CHUNKS=256;
const KEY_TYPES=new Set(['string','integer','decimal','date','timestamp','boolean','double']);
const missing=()=>new Refusal(404,'not_found');
const limit=()=>new Refusal(422,'invalid_schema');
/** Reads through owner services only; never shares an ACL cache across requests. */
export function createSemanticSource(options:{policy:DecideOptions;ontology?:OntologyService;media?:MediaSourcePort;cursorKey:Uint8Array;tables?:SemanticTablePort}):SemanticSourcePort {
 type TableSource=Extract<SemanticSourceRequest,{kind:'table'}>;
 const tableMemo=new WeakMap<TenantSession,Map<string,Promise<Awaited<ReturnType<SemanticTablePort['read']>>>>>();
 const nameOf=(source:TableSource):SemanticTableName=>{const [catalog,schema,table]=source.table.split('.');return {catalog:catalog!,schema:schema!,table:table!};};
 const wanted=(source:TableSource)=>[...new Set([source.primaryKey,source.textColumn,...source.columns??[]])];
 function readTable(s:TenantSession,i:ResolvedIdentity,source:TableSource,ctx:SemanticContext,maxRows=SEMANTIC_TABLE_MAX_ROWS){
  if(!options.tables)throw new Refusal(503,'dependency_unavailable');
  let memo=tableMemo.get(s);if(!memo){memo=new Map();tableMemo.set(s,memo);}
  const id=`${i.principal.subjectId}|${maxRows}|${source.table}|${wanted(source).join(',')}`;let hit=memo.get(id);
  if(!hit){hit=options.tables.read(s,i,nameOf(source),wanted(source),ctx,maxRows);memo.set(id,hit);}
  return hit;
 }
 function checkColumns(source:TableSource,schema:{columns:Array<{name:string;type:string}>}){
  const type=(n:string)=>schema.columns.find(c=>c.name===n)?.type;
  if(!KEY_TYPES.has(type(source.primaryKey)??''))throw new SemanticSourceError('invalid_source',`Primary key column "${source.primaryKey}" must be a string, number, date, timestamp or boolean column.`);
  if(type(source.textColumn)!=='string')throw new SemanticSourceError('invalid_source',`Text column "${source.textColumn}" must be a string column.`);
  if((source.columns??[]).some(c=>c===source.primaryKey||c===source.textColumn))throw new SemanticSourceError('invalid_source','Extra columns cannot repeat the primary key or the text column.');
 }
 async function tableChunks(s:TenantSession,i:ResolvedIdentity,source:TableSource,ctx:SemanticContext):Promise<SemanticChunk[]>{
  const data=await readTable(s,i,source,ctx);checkColumns(source,data.schema);
  const names=wanted(source),at=(n:string)=>names.indexOf(n),extras=source.columns??[],seen=new Map<string,number>(),result:SemanticChunk[]=[];
  data.rows.forEach((row,n)=>{
   const cell=row[at(source.primaryKey)]!;
   if(cell.type==='null')throw new SemanticSourceError('invalid_key',`Row ${n+1} has a null primary key in column "${source.primaryKey}".`);
   const key=String((cell as {value:unknown}).value);if(key.length>512)throw new SemanticSourceError('invalid_key',`Primary key values are limited to 512 characters (row ${n+1}).`);
   if(seen.has(key))throw new SemanticSourceError('invalid_key',`Primary key "${source.primaryKey}" is not unique: rows ${seen.get(key)} and ${n+1} have the same value.`);
   seen.set(key,n+1);
   const textCell=row[at(source.textColumn)]!;if(textCell.type!=='string'||!textCell.value.trim())return;
   if(textCell.value.length>512*1024)throw new SemanticSourceError('limit',`The text of row ${n+1} is too large.`);
   const columns:Record<string,TypedValue>={};for(const c of extras)columns[c]=row[at(c)]!;
   const origin:ResourceRef={...data.dataset,version:data.snapshotId};
   for(let from=0,part=0;from<textCell.value.length;from+=200,part++){
    const piece=textCell.value.slice(from,from+200);if(!piece.trim())continue;
    const provenance={source,rowKey:key,part},location={};
    result.push({key:digest({provenance,location}),origin,title:key.slice(0,160),text:piece,location,classification:'restricted',digest:digest({origin:data.dataset,rowKey:key,text:piece,columns}),provenance,row:{key,columns}});
    if(result.length>SEMANTIC_MAX_CHUNKS)throw new SemanticSourceError('limit',`The table produces more than ${SEMANTIC_MAX_CHUNKS} text chunks (200 characters each); an AI Search index accepts at most ${SEMANTIC_MAX_CHUNKS}.`);
   }
  });
  return result;
 }
 async function checkTable(s:TenantSession,i:ResolvedIdentity,source:TableSource,ctx:SemanticContext){
  try{const data=await readTable(s,i,source,ctx,0);checkColumns(source,data.schema);}
  catch(e){if(e instanceof SemanticSourceError)throw e.code==='source_access_denied'?new Refusal(404,'not_found'):new Refusal(400,'invalid_schema',[{field:'sources',reason:'invalid'}],{message:e.message});throw e;}
 }

 async function expand(s:TenantSession,i:ResolvedIdentity,source:SemanticSourceRequest,ctx:SemanticContext):Promise<SemanticChunk[]>{
  const result:SemanticChunk[]=[];
  const add=(origin:ResourceRef,title:string,text:string,location:SemanticChunk['location'],classification:SemanticChunk['classification'],objectId?:string,segment?:number)=>{
   if(typeof text!=='string'||text.length>512*1024)throw limit();
   for(let at=0,part=0;at<text.length;at+=200,part++){
    const piece=text.slice(at,at+200);if(!piece.trim())continue;
    const provenance={source,...objectId?{objectId}:{},part,...segment!==undefined?{segment}:{}};
    const key=digest({provenance,location}),contentDigest=digest({origin,text:piece,location});result.push({key,origin,title:title.slice(0,160)||origin.id,text:piece,location,classification,digest:contentDigest,provenance});if(result.length>256)throw limit();
   }
  };
  if(source.kind==='table')return tableChunks(s,i,source,ctx);
  if(source.kind==='document'){
   const doc=await createStore(options.policy,ctx).document(s,i,source.documentId);add(doc.ref,doc.document.title,doc.document.text,{},doc.document.classification);return result;
  }
  if(!options.ontology)throw new Refusal(503,'dependency_unavailable');
  const objectChunks=(object:ObjectRecord,properties:string[])=>{
   if(['tombstone','inconsistent'].includes(object.state))throw missing();
   for(const property of properties){const value=object.properties[property];if(!value)throw missing();if(value.type==='null')continue;if(value.type!=='string')throw limit();add({...object.object.resource,version:`r${object.object.revision}`},object.object.objectId,value.value,{property},'restricted',object.object.resource.id);}
  };
  if(source.kind==='object'){
   const obj=await options.ontology.getObject(s,i,source.objectId,ctx);if(obj instanceof Denied)throw missing();objectChunks(obj,source.properties);return result;
  }
  if(source.kind==='type'){
   const type:ResourceRef={tenantId:s.tenantId,workspaceId:i.principal.workspaceId,kind:'object-type',id:source.typeId,version:'current'};let cursor:string|null=null;
   do{const page=await options.ontology.queryObjects(s,i,{type,filters:[],select:source.properties,orderBy:[],cursor,limit:100},ctx);if(page instanceof Denied)throw missing();if(page.page.partial)throw limit();for(const obj of page.items)objectChunks(obj,source.properties);cursor=page.page.nextCursor;if(cursor&&result.length>=256)throw limit();}while(cursor);return result;
  }
  if(!options.media)throw new Refusal(503,'dependency_unavailable');
  const service=createMediaExtractionService({source:options.media,cursorKey:options.cursorKey});const extraction=await service.get(s,i,source.objectId,source.property,source.extractionId,ctx);if(extraction instanceof Denied||extraction.state!=='succeeded')throw missing();
  const obj=await options.ontology.getObject(s,i,source.objectId,ctx);if(obj instanceof Denied)throw missing();let cursor:string|undefined;
  do{const page=await service.segments(s,i,source.objectId,source.property,source.extractionId,{limit:100,cursor},ctx);if(page instanceof Denied)throw missing();for(const item of page.items)add({...obj.object.resource,version:`r${obj.object.revision}`},obj.object.objectId,item.text,{property:source.property,...item.page!==undefined?{page:item.page}:{},...item.startMillis!==undefined?{startMillis:item.startMillis}:{},...item.endMillis!==undefined?{endMillis:item.endMillis}:{}},'restricted',source.objectId,item.index);cursor=page.nextCursor??undefined;if(cursor&&result.length>=256)throw limit();}while(cursor);return result;
 }
 return {expand,async check(s,i,source,ctx){if(source.kind==='table')return checkTable(s,i,source,ctx);await expand(s,i,source,ctx);},async revalidate(s,i,chunk,ctx){try{const original=chunk.provenance.source;let selected=original;
   if(original.kind==='table'){
    // Triggered index: serve what was synced, but only while the person still reads the row and its columns today.
    const data=await readTable(s,i,original,ctx);checkColumns(original,data.schema);const at=wanted(original).indexOf(original.primaryKey);
    return data.rows.some(row=>{const c=row[at]!;return c.type!=='null'&&String((c as {value:unknown}).value)===chunk.row?.key;})?chunk:null;
   }

   if((original.kind==='object'||original.kind==='type')&&chunk.provenance.objectId&&chunk.location.property){
    if(!options.ontology)throw new Refusal(503,'dependency_unavailable');const object=await options.ontology.getObject(s,i,chunk.provenance.objectId,ctx);if(object instanceof Denied||['tombstone','inconsistent'].includes(object.state))return null;
    const value=object.properties[chunk.location.property];if(!value)return null;
    if(value.type!=='string')return {...chunk,digest:digest({changed:chunk.digest})};
    selected={kind:'object',objectId:chunk.provenance.objectId,properties:[chunk.location.property]};
   }
   const entries=await expand(s,i,selected,ctx);for(const entry of entries){entry.provenance.source=original;entry.key=digest({provenance:entry.provenance,location:entry.location});if(entry.key===chunk.key)return entry;}
   // Source remains readable, but the indexed part has been removed or shortened.
   return {...chunk,digest:digest({changed:chunk.digest})};}catch(e){if(e instanceof Denied||e instanceof SemanticSourceError||e instanceof Refusal&&[403,404,409].includes(e.status))return null;throw e;}}};
}
