import {visualDataPrep} from './visual-data-prep.js';
import {alerts} from './alerts.js';
import {genieAgents} from './genie-agents.js';
import {dashboards} from './dashboards.js';
import {store,OWNER} from '../core/store.js';
import {resources} from './resources.js';
import {catalog} from './catalog.js';
import {recents} from './recents.js';
import {schemas} from '../data/schemas.js';
import reference from '../data/catalog-reference.json' with {type:'json'};
import {sharedReadContext} from './shared-read.js';

import {csv} from './search-filters.js';

function projection(resource,viewed,access){
 const type=String(resource.type||'Asset'),folder=resources.get(resource.folder)?.type==='Folder'?resource.folder:'Home';
 const href=recents.destination(resource)||`#/workspace?folder=${encodeURIComponent(folder)}&inspect=${encodeURIComponent(resource.id)}`;
 return {id:String(resource.id),name:typeof resource.name==='string'?resource.name:resource.id,type,owner:typeof resource.owner==='string'?resource.owner:'',path:['Table','Schema','Catalog','Volume','Metric view'].includes(type)?recents.path(resource):access.path(resource.folder),href,viewed:viewed||null,description:typeof resource.description==='string'?resource.description.slice(0,180):''};
}
function index(data,access){
 const values=resources.list().flatMap(row=>{if(!access.workspace(row.id))return [];const resource=recents.resolve(row.id);return resource?[resource]:[];}),ids=new Set(['samples',...reference.observedCatalogs,...reference.sampleSchemas.map(name=>'samples.'+name),...Object.keys(schemas).map(name=>'samples.bakehouse.'+name)]);
 for(const id of catalog.knownReferenceIds())ids.add(id);
 const records=list=>Array.isArray(list)?list.filter(value=>value&&typeof value==='object'):[];
 for(const item of [...values,...records(data.catalogs),...records(data.schemas),...records(data.tables),...(Array.isArray(data.resourceTables)?records(data.resourceTables):records(Object.values(data.resourceTables||{})))]){
  if(item.deletedAt)continue;
  const id=item.id||item.fullName||[item.catalog,item.schema,item.name].filter(Boolean).join('.');if(id)ids.add(id);
  if(item.catalog)ids.add(item.catalog);if(item.catalog&&item.schema)ids.add(`${item.catalog}.${item.schema}`);
  for(const schema of Array.isArray(item.schemas)?item.schemas:[]){if(typeof schema==='string')ids.add(`${id}.${schema}`);else if(schema&&typeof schema==='object'&&!schema.deletedAt)ids.add(schema.id||`${id}.${schema.name}`);}
 }
 for(const id of ids){const resource=catalog.resolve(id);if(resource&&access.catalog(resource))values.push(resource);}
 const unique=new Map();for(const value of values)if(!unique.has(value.id)&&(!['Table','Schema','Catalog','Volume','Metric view'].includes(value.type)||access.catalog(value)))unique.set(value.id,value);return [...unique.values()];
}
async function delay(signal){signal?.throwIfAborted();await new Promise((resolve,reject)=>{const timer=setTimeout(()=>{signal?.removeEventListener('abort',abort);resolve();},100),abort=()=>{clearTimeout(timer);signal.removeEventListener('abort',abort);reject(signal.reason);};signal?.addEventListener('abort',abort,{once:true});});signal?.throwIfAborted();}
export const searchService={
 async list({query='',type='',mine=false,certified=false,recent=false,limit=6,signal}={}){
  await delay(signal);if(store.error())throw store.error();const needle=String(query).trim().toLowerCase(),data=store.get(),access=sharedReadContext(data);if(!access)return [];
  const entries=recent?recents.list().map(({resource,entry})=>({resource,viewed:entry.at})):index(data,access).map(resource=>({resource}));
  const types=csv(type).map(t=>t.toLowerCase()),local=entries.filter(({resource})=>(!types.length||types.includes(String(resource.type).toLowerCase()))&&(!mine||resource.owner===OWNER)&&!certified).map(({resource,viewed})=>projection(resource,viewed,access)).filter(item=>!needle||[item.name,item.path,item.type].join(' ').toLowerCase().includes(needle)).sort((a,b)=>recent?0:a.name.localeCompare(b.name));
  return local.slice(0,limit);
 }
};
