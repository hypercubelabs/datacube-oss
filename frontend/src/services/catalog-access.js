import {phrase} from '../core/i18n.js';
import {store} from '../core/store.js';
import {sharedReadContext,readableMetadata} from './shared-read.js';
import {ingestionFlags,ingestionRegistry,resolveIngestionTarget,ingestionObjectKey,assertIngestionWorkspace} from './ingestion-access.js';
const fold=value=>String(value).toLowerCase(),plain=value=>!!value&&typeof value==='object'&&!Array.isArray(value);
function fail(){throw Error(phrase('This catalog object is unavailable or read-only. Existing data was preserved.'));}
export function catalogRoot(data,{write=false,capability='canEdit'}={}){if(store.error()||data.version!==1||!sharedReadContext(data))fail();for(const row of [data,data.preferences??{}]){const f=ingestionFlags(row);if(!readableMetadata(row)||write&&(!f.editable||!f.allows(capability)))fail();}return data;}
export function catalogAccess(data,object,{write=false}={}){
 catalogRoot(data,{write});if(!plain(object)||!readableMetadata(object)||typeof object.id!=='string'||!object.id)fail();
 const reg=ingestionRegistry(data),kind={Catalog:'catalogs',Schema:'schemas',Table:'tables',Volume:'volumes'}[object.type];if(!kind)fail();
 const check=row=>{if(!readableMetadata(row))fail();const f=ingestionFlags(row);if(write&&(!f.editable||!f.allows('canEdit')))fail();assertIngestionWorkspace(data,row,{write,capability:'canEdit'});};
 const ownFlags=ingestionFlags(object);if(write&&(!ownFlags.editable||!ownFlags.allows('canEdit')||['sample','reference'].includes(object.source)||object.catalog==='samples'))fail();
 const resource=data.resources.find(row=>row.id===object.id);if(resource&&resource.type!==object.type)fail();
 let parents;if(object.type==='Catalog'){const matches=reg.catalogs.filter(row=>[row.id,row.name].some(alias=>[object.id,object.name].some(value=>fold(value)===fold(alias))));if(matches.length>1)fail();parents={catalog:matches[0]};}
 else parents=resolveIngestionTarget(data,{catalog:object.catalog,schema:object.type==='Schema'?object.id:object.schema??object.schemaId},reg);
 for(const parent of [parents.catalog,parents.schema].filter(Boolean))check(parent.raw);
 const key=['Table','Volume'].includes(object.type)?ingestionObjectKey(data,object,reg):null;
 const matches=reg[kind].filter(row=>fold(row.id)===fold(object.id)||row.fullName&&fold(row.fullName)===fold(object.fullName||object.id)||key&&ingestionObjectKey(data,row,reg)===key);
 if(matches.length>1)fail();for(const row of matches)check(row.raw);
 if(resource&&!matches.some(row=>row.raw===resource))fail();
 if(!resource&&object.folder!==undefined&&object.folder!==null&&matches.length===0)assertIngestionWorkspace(data,object,{write,capability:'canEdit'});
 return {catalog:parents.catalog,schema:parents.schema,canEdit:write||(()=>{try{catalogAccess(data,object,{write:true});return true;}catch{return false;}})()};
}
const textFields=['id','name','fullName','type','catalog','catalogName','schema','schemaId','schemaName','source','owner','description','comment','createdAt','at','updatedAt','createdLabel','state','catalogType','databaseType','tableType','dataSource','metadataEvidence','evidenceId','stepId','deletedAt'];
const boolFields=['readOnly','metadataWritable','childrenObserved','columnsObserved','metadataObserved','filesManagedLocally','metricViewDerived','canEdit','canRestore','canFavorite'];
export function catalogMetadata(value){
 if(!value)return null;const result={};for(const key of textFields)if(typeof value[key]==='string'||value[key]===null)result[key]=value[key];for(const key of boolFields)if(typeof value[key]==='boolean')result[key]=value[key];for(const key of ['tableCount','volumeCount','revision'])if(Number.isSafeInteger(value[key])&&value[key]>=0)result[key]=value[key];
 if(Array.isArray(value.columns))result.columns=value.columns.flatMap(row=>{if(!plain(row)||typeof row.name!=='string'||!readableMetadata(row))return [];const column={name:row.name};for(const key of ['type','comment'])if(typeof row[key]==='string'||row[key]===null)column[key]=row[key];for(const key of ['nullable','primaryKey'])if(typeof row[key]==='boolean')column[key]=row[key];if(Number.isSafeInteger(row.position)&&row.position>=0)column.position=row.position;return [column];});
 if(Array.isArray(value.tags))result.tags=value.tags.flatMap(tag=>typeof tag==='string'?[tag]:plain(tag)&&readableMetadata(tag)&&typeof tag.key==='string'&&(tag.value===undefined||typeof tag.value==='string')?[{key:tag.key,value:tag.value||''}]:[]);return result;
}
