import {phrase} from '../core/i18n.js';
import {schemas} from '../data/schemas.js';
import {sampleRows} from '../data/sample-data.js';
import {geniePlain as plain,genieFlags,genieIndex} from './genie-access.js';
import {resolveIngestionTarget} from './ingestion-access.js';
import {workspaceAccess} from './workspace-access.js';

const PREFIX='samples.bakehouse.';
const list=(value,label)=>{if(value===undefined)return [];if(Array.isArray(value)&&value.every(plain))return value;if(plain(value)&&Object.values(value).every(plain))return Object.values(value);throw Error('Local '+label+phrase(' have an unsupported format.'));};
const identity=r=>(typeof r.id==='string'&&r.id)||(typeof r.fullName==='string'&&r.fullName)||([r.catalog,r.schema,r.name].every(x=>typeof x==='string'&&x)?[r.catalog,r.schema,r.name].join('.'):null);
function allowed(record){return !record.deletedAt&&!genieFlags(record).hidden;}
function registry(data){
 const index=genieIndex(data);if(!allowed(data)||!allowed(data.preferences??{}))return {rows:[],index,parents:[]};
 const catalogs=[...list(data.catalogs,'catalogs'),...data.resources.filter(r=>r.type==='Catalog')],parents=[...catalogs,...list(data.schemas,'schemas'),...data.resources.filter(r=>r.type==='Schema')];
 for(const c of catalogs){if(c.schemas!==undefined&&!Array.isArray(c.schemas))throw Error(phrase('Local catalog schemas have an unsupported format.'));for(const value of c.schemas||[]){const s=typeof value==='string'?{id:(c.id||c.name)+'.'+value,name:value}:value;if(!plain(s))throw Error(phrase('Local catalog schemas have an unsupported format.'));parents.push({...s,catalog:s.catalog||c.id||c.name});}}
 const values=[...list(data.tables,'tables'),...list(data.resourceTables,'tables'),...data.resources.filter(r=>['Table','View','Metric view'].includes(r.type))],ids=new Set();
 for(const row of values){const id=identity(row);if(!id||ids.has(id))throw Error(phrase('Tess data source identity is ambiguous.'));ids.add(id);}
 return {rows:values,index,parents};
}
function sourceRecord(data,id,r=registry(data)){
 if(typeof id!=='string'||!id)throw Error(phrase('This data source is unavailable.'));const local=r.rows.find(row=>identity(row)===id),sample=id.startsWith(PREFIX)&&Object.hasOwn(schemas,id.slice(PREFIX.length));
 // Metric views live on the server (/v1/metric-views); old local storage is not a data source.
 if(id.startsWith('metric_'))throw Error(phrase('This data source is unavailable.'));
 const row=local||(sample?{id,name:id.slice(PREFIX.length),catalog:'samples',schema:'bakehouse',type:'Table',publicFixture:true}:null);if(!row||!allowed(row))throw Error(phrase('This data source is unavailable.'));
 if(r.index.has(id)){if(r.index.get(id)!==row)throw Error(phrase('Tess data source identity is ambiguous.'));workspaceAccess(data,id,{types:['Table','View','Metric view']});}
 if(row.folder!==undefined&&row.folder!==null){if(typeof row.folder!=='string'||!row.folder)throw Error(phrase('This data source is unavailable.'));workspaceAccess(data,row.folder,{types:['Folder']});}
 const full=typeof row.fullName==='string'?row.fullName:id,parts=full.split('.'),catalog=typeof row.catalog==='string'?row.catalog:parts.length>=3?parts.slice(0,-2).join('.'):'',schema=typeof row.schema==='string'?row.schema:parts.length>=3?parts.at(-2):'',namespace=[catalog,schema].filter(Boolean).join('.');
 const parentAllowed=p=>{if(!allowed(p))return false;if(r.index.has(p.id)){try{workspaceAccess(data,p.id);}catch{return false;}}return true;};
 if(!sample){const parents=resolveIngestionTarget(data,{catalog,schema});if(!parents.catalog||!parents.schema||[parents.catalog.raw,parents.schema.raw].some(p=>!parentAllowed(p)))throw Error(phrase('This data source is unavailable.'));}
 else{const matchParent=(p,key)=>[p.id,p.fullName,p.name,p.catalog&&p.name?p.catalog+'.'+p.name:null].some(v=>typeof v==='string'&&v===key);for(const key of [catalog,namespace].filter(Boolean)){const matches=r.parents.filter(p=>matchParent(p,key));if(matches.some(p=>!parentAllowed(p)))throw Error(phrase('This data source is unavailable.'));if(matches.length>1&&new Set(matches.map(p=>p.id||p.fullName||p.name)).size>1)throw Error(phrase('Tess data source identity is ambiguous.'));}}
 // Persisted catalog/schema overrides also constrain retained public sample fixtures.
 for(const p of r.parents){const key=p.fullName||p.id||(p.catalog&&p.name?p.catalog+'.'+p.name:p.name);if(typeof key==='string'&&(id===key||id.startsWith(key+'.'))&&!parentAllowed(p))throw Error(phrase('This data source is unavailable.'));}
 return {row,id,sample:sample&&!local,namespace,name:typeof row.name==='string'?row.name:parts.at(-1),type:['Table','View','Metric view'].includes(row.type)?row.type:'Table'};
}
function project(value){return {id:value.id,name:value.name,namespace:value.namespace,type:value.type,synthetic:value.sample,description:typeof value.row.description==='string'?value.row.description:''};}
export const genieSources={
 list(data){const r=registry(data),ids=[...new Set([...Object.keys(schemas).map(name=>PREFIX+name),...r.rows.map(identity)])];return ids.flatMap(id=>{try{return [project(sourceRecord(data,id,r))];}catch{return [];}});},
 get(data,id){return project(sourceRecord(data,id));},
 preview(data,id){const value=sourceRecord(data,id);let rows;if(value.sample)rows=sampleRows(value.name,12);else{if(value.type==='Metric view'||!Array.isArray(value.row.rows))return {...project(value),available:false,rows:[],columns:[]};rows=value.row.rows.slice(0,100);if(rows.some(row=>!plain(row)||Object.values(row).some(v=>v!==null&&!['string','number','boolean'].includes(typeof v)||typeof v==='number'&&!Number.isFinite(v))))throw Error(phrase('This source preview has an unsupported format.'));}return {...project(value),available:true,rows:structuredClone(rows),columns:Object.keys(rows[0]||{})};}
};
