import {phrase} from '../core/i18n.js';
import {experimentWorkspace,EXPERIMENT_RESOURCE_TYPE} from './experiments.js';
import {PIPELINE_TYPES,pipelines} from './pipelines.js';
import {visualDataPrep} from './visual-data-prep.js';
import {migrationProjects} from './migration-projects.js';
import {alerts} from './alerts.js';
import {genieAgents} from './genie-agents.js';
import {dashboards} from './dashboards.js';
import {store} from '../core/store.js';
import {resources} from './resources.js';
import {catalog} from './catalog.js';
import {schemas} from '../data/schemas.js';
import {sharedReadContext} from './shared-read.js';
const DAY=86400000;
const filterType=type=>({Markdown:'File','Legacy Alert':'Alert',Experiment:'MLflow experiment',Pipeline:'ETL Pipeline','ETL pipeline':'ETL Pipeline'}[type]||type);
export const RECENT_TYPES=[['Notebooks','Notebook'],['Jobs','Job'],['Files','File'],['Queries','Query'],['Tables','Table'],['Dashboards','Dashboard'],['Volumes','Volume'],['Schemas','Schema'],['Catalogs','Catalog'],['Pipelines','ETL Pipeline'],['Pipeline editor','Pipeline editor'],['Tess Agents','Tess Agent'],['Apps','App'],['Experiments','MLflow experiment'],['Models','Model'],['Endpoints','Serving endpoint'],['Functions','Function'],['Alerts','Alert'],['Feature tables','Feature table'],['Visual data preps','Visual data prep'],['Libraries','Library'],['Migration Projects','Migration Project'],['Lakewatch queries','Lakewatch query'],['Datacube Database projects','Datacube Database project']];
const time=value=>{const parsed=new Date(value).getTime();return Number.isFinite(parsed)?parsed:0;};
const sampleName=id=>typeof id==='string'&&id.startsWith('samples.bakehouse.')&&Object.hasOwn(schemas,id.slice(18))?id.slice(18):null;
async function wait(signal){signal?.throwIfAborted();await new Promise((resolve,reject)=>{const abort=()=>{clearTimeout(timer);signal.removeEventListener('abort',abort);reject(signal.reason);},timer=setTimeout(()=>{signal?.removeEventListener('abort',abort);resolve();},100);signal?.addEventListener('abort',abort,{once:true});});signal?.throwIfAborted();}
const summary=r=>Object.fromEntries(['id','name','type','folder','owner','catalog','schema'].filter(key=>['string','number','boolean'].includes(typeof r[key])).map(key=>[key,r[key]]));
function metadata(r){
 const allowed=['id','name','type','folder','owner','createdAt','updatedAt','catalog','schema','fullName','source','readOnly','state','tableType','dataSource','defaultLanguage','language','isManaged','canEdit','canFavorite'];
 const value=Object.fromEntries(allowed.filter(key=>['string','number','boolean'].includes(typeof r[key])).map(key=>[key,r[key]]));
 if(Array.isArray(r.permissions))value.permissions=r.permissions.map(p=>Object.fromEntries(['name','principal','kind','level'].filter(key=>typeof p?.[key]==='string').map(key=>[key,p[key]])));
 if(Array.isArray(r.tags))value.tags=r.tags.filter(tag=>typeof tag==='string'||tag&&typeof tag.key==='string').map(tag=>typeof tag==='string'?tag:{key:tag.key,...(typeof tag.value==='string'?{value:tag.value}:{})});
 if(typeof r.description==='string'||typeof r.comment==='string')value.description=(typeof r.description==='string'?r.description:r.comment).slice(0,1200);
 const content=r.type==='Notebook'?[r.content||'',...(Array.isArray(r.cells)?r.cells:[]).map(cell=>cell.content||'')].join('\n'):r.content;
 if(content!=null){const bytes=new TextEncoder().encode(content).length;value.sizeLabel=bytes<1024?`${bytes} B`:`${(bytes/1024).toFixed(2)} KB`;}
 return value;
}
export const recents={
 resolve(id){if(store.error())throw store.error();const access=sharedReadContext(store.get());if(!access)return null;const existing=resources.get(id);if(existing&&!access.workspace(id))return null;if(existing?.type===EXPERIMENT_RESOURCE_TYPE){try{return experimentWorkspace.asset(id);}catch{return null;}}if(PIPELINE_TYPES.has(existing?.type)){try{return pipelines.asset(id);}catch{return null;}}if(['Dashboard','Tess Agent','Alert','Legacy Alert','Visual data prep','Migration Project'].includes(existing?.type)){try{return (existing.type==='Visual data prep'?visualDataPrep:existing.type==='Migration Project'?migrationProjects:existing.type==='Dashboard'?dashboards:existing.type==='Tess Agent'?genieAgents:alerts).asset(id);}catch{return null;}}const row=existing||catalog.resolve(id);return row&&(!['Catalog','Schema','Table','Volume','Metric view'].includes(row.type)||access.catalog(row))?row:null;},
 path(r){const current=this.resolve(r.id);if(!current)return '';if(['Table','View','Volume','Metric view'].includes(current.type)&&current.catalog)return [current.catalog,current.schema].filter(Boolean).join('.');if(current.type==='Schema')return current.catalog||'';if(current.type==='Catalog')return '';if(sampleName(current.id))return 'samples.bakehouse';return sharedReadContext(store.get())?.path(current.folder||phrase('Home'))||'';},
 fullPath(r){const current=this.resolve(r.id);if(!current)return '';if(['Catalog','Schema','Table','Volume','Metric view'].includes(current.type))return current.fullName||[current.catalog,['Table','Volume','Metric view'].includes(current.type)?current.schema:null,current.name].filter(Boolean).join('.')||current.id;return sharedReadContext(store.get())?.path(current.id,{notebookExtension:true})||'';},
 destination(r){if(r.type==='Metric view')return '#/catalog?metric='+encodeURIComponent(r.id);if(r.type===EXPERIMENT_RESOURCE_TYPE&&r.isManaged===true)return '#/experiments?id='+encodeURIComponent(r.id);if(PIPELINE_TYPES.has(r.type))return '#/jobs-and-pipelines?pipeline='+encodeURIComponent(r.id);if(r.type==='Visual data prep')return '#/visual-data-prep?id='+encodeURIComponent(r.id);if(r.type==='Migration Project')return '#/migration-project?project='+encodeURIComponent(r.id);const table=sampleName(r.id);if(table)return '#/catalog?table='+encodeURIComponent('samples.bakehouse.'+table);if(r.type==='Table')return '#/catalog?table='+encodeURIComponent(r.id);if(['Catalog','Schema'].includes(r.type))return '#/catalog?catalog='+encodeURIComponent(r.id);if(r.type==='Folder')return '#/workspace?folder='+encodeURIComponent(r.id);if(['Query','Notebook','File','Markdown'].includes(r.type))return '#/editor?id='+encodeURIComponent(r.id);if(r.type==='Tess Agent')return '#/genie-agents?id='+encodeURIComponent(r.id);if(['Alert','Legacy Alert'].includes(r.type))return '#/alerts?id='+encodeURIComponent(r.id);if(r.type==='Dashboard')return '#/dashboards?id='+encodeURIComponent(r.id);if(r.type==='Job')return '#/jobs-and-pipelines?id='+encodeURIComponent(r.id);return null;},
 list({query='',types=[],period=''}={}){
  if(store.error())throw store.error();const minimum=period?Date.now()-Number(period)*DAY:0,needle=query.trim().toLowerCase(),byId=new Map();
  for(const entry of store.get().recents){if(!entry||typeof entry.id!=='string'||!time(entry.at))continue;const prior=byId.get(entry.id);if(!prior||time(entry.at)>time(prior.at))byId.set(entry.id,entry);}
  return [...byId.values()].map(entry=>({entry,resource:this.resolve(entry.id)})).filter(({entry,resource})=>resource&&!resource.deletedAt&&(!minimum||time(entry.at)>=minimum)).map(({resource,entry})=>({resource:summary(resource),entry:{id:entry.id,at:entry.at},path:this.path(resource),destination:this.destination(resource)})).filter(({resource})=>!types.length||types.includes(filterType(resource.type))).filter(({resource,path})=>!needle||[resource.name,path].join(' ').toLowerCase().includes(needle)).sort((a,b)=>time(b.entry.at)-time(a.entry.at));
 },
 async load({signal,...filters}={}){await wait(signal);return this.list(filters);},
 async getMetadata(id,{signal}={}){signal?.throwIfAborted();const r=this.resolve(id);if(!r||r.deletedAt)throw new Error(phrase('Resource no longer available'));if(['Dashboard','Tess Agent','Alert','Legacy Alert','Visual data prep'].includes(r.type)){await wait(signal);const current=this.resolve(id);if(!current)throw Error(phrase('Resource no longer available'));return metadata(current);}await (['Catalog','Schema','Table','Volume','Metric view'].includes(r.type)?catalog.getObject(id,{signal}):resources.getMetadata(id,{signal}));signal?.throwIfAborted();const current=this.resolve(id);if(!current)throw new Error(phrase('Resource no longer available'));return metadata(current);},
 remove(id){store.update(data=>{data.recents=data.recents.filter(entry=>entry.id!==id);});},
 clear(){store.update(data=>{data.recents=[];});},
 types(){return [...new Set(this.list().map(({resource})=>resource.type))].sort();}
};
