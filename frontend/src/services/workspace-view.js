import {phrase} from '../core/i18n.js';
import {experimentWorkspace,EXPERIMENT_RESOURCE_TYPE} from './experiments.js';
import {PIPELINE_TYPES,pipelines} from './pipelines.js';
import {store} from '../core/store.js';
import {resources} from './resources.js';
import {workspaceAccess,workspacePreferencesEditable} from './workspace-access.js';
import {WORKSPACE_ROOTS,isWorkspaceRoot,isSharedDirectlyWith} from './workspace-structure.js';
import {dashboards} from './dashboards.js';
import {genieAgents} from './genie-agents.js';
import {alerts} from './alerts.js';
import {visualDataPrep} from './visual-data-prep.js';
import {migrationProjects} from './migration-projects.js';
const collections=new Set(['Favorites','Shared with me','Trash']);
const text=value=>typeof value==='string'?value:'';
const tags=value=>Array.isArray(value)?value.flatMap(tag=>typeof tag==='string'?[tag]:tag&&typeof tag.key==='string'?[{key:tag.key,...(typeof tag.value==='string'?{value:tag.value}:{})}]:[]):[];
const dedicated=type=>type===EXPERIMENT_RESOURCE_TYPE?experimentWorkspace:PIPELINE_TYPES.has(type)?pipelines:type==='Dashboard'?dashboards:type==='Tess Agent'?genieAgents:['Alert','Legacy Alert'].includes(type)?alerts:type==='Visual data prep'?visualDataPrep:type==='Migration Project'?migrationProjects:null;
const contentFields=['content','language','defaultLanguage','primaryCellId','cellTitle'];
function content(row){
 const result=Object.fromEntries(contentFields.filter(key=>typeof row[key]==='string').map(key=>[key,row[key]]));
 for(const key of ['collapsed','skip'])if(typeof row[key]==='boolean')result[key]=row[key];
 if(Array.isArray(row.cells))result.cells=row.cells.map(cell=>Object.fromEntries(['id','language','content','title','collapsed','skip'].filter(key=>['string','boolean'].includes(typeof cell?.[key])).map(key=>[key,cell[key]])));
 if(Array.isArray(row.parameters))result.parameters=row.parameters.map(parameter=>Object.fromEntries(['id','name','title','type','value'].filter(key=>['string','number','boolean'].includes(typeof parameter?.[key])||parameter?.[key]===null).map(key=>[key,parameter[key]])));
 return result;
}
function sizeLabel(row){
 if(!['Query','Notebook','File','Markdown'].includes(row.type)||typeof row.content!=='string')return '';
 const source=[row.content,...(row.type==='Notebook'&&Array.isArray(row.cells)?row.cells.map(cell=>text(cell?.content)):[])].join('\n'),bytes=new TextEncoder().encode(source).length;
 return bytes<1024?`${bytes} B`:`${(bytes/1024).toFixed(2)} KB`;
}
function snapshot({trash=false}={}){
 const data=store.get(),preferencesEditable=workspacePreferencesEditable(data),cache=new Map();
 function resolve(id){
  if(cache.has(id))return cache.get(id);
  let result;
  try{
   if(collections.has(id)){workspaceAccess(data,'Workspace');result={id,name:id,type:id,folder:null,protected:true,virtual:true,canEdit:false,canFavorite:false,canExport:false};}
   else{
    const access=workspaceAccess(data,id,{allowDeleted:trash}),row=access.row,service=dedicated(row.type),managed=service?.asset(id,{trash:!!row.deletedAt});
    const source=managed||row;
    const canEdit=access.canEdit&&(managed?managed.canEdit!==false&&!managed.readOnly&&!managed.protected:true);
    result={id:row.id,name:text(source.name)||row.id,type:row.type,folder:source.folder,owner:text(source.owner)||phrase('Unknown'),createdAt:text(source.createdAt)||null,updatedAt:text(source.updatedAt??source.modifiedAt)||null,deletedAt:text(row.deletedAt)||null,protected:!!row.protected,system:!!row.system,canEdit,canFavorite:preferencesEditable&&Array.isArray(data.favorites)&&!row.deletedAt&&(!managed||!Object.hasOwn(managed,'canFavorite')||managed.canFavorite===true),canExport:!row.deletedAt,favorite:Array.isArray(data.favorites)&&data.favorites.includes(id),description:text(source.description),tags:tags(source.tags),language:text(source.language),defaultLanguage:text(source.defaultLanguage),sizeLabel:managed?'':sizeLabel(row)};
    if(typeof source.isManaged==='boolean')result.isManaged=source.isManaged;if(Number.isFinite(source.order))result.order=source.order;
    if(typeof source.sharedAt==='string')result.sharedAt=source.sharedAt;
    for(const key of ['state','tableType','dataSource'])if(typeof source[key]==='string')result[key]=source[key];
    if(Array.isArray(source.permissions))result.permissions=source.permissions.flatMap(value=>{const name=text(value?.name)||text(value?.principal);return name?[{name,level:text(value.level)||text(value.permission)||phrase('Can View'),kind:value.kind==='Group'?'Group':'User'}]:[];});
   }
  }catch{result=undefined;}
  cache.set(id,result);return result;
 }
 function require(id,capability){const row=resolve(id);if(!row||capability&&!row[capability])throw Error(phrase('This resource is unavailable or read-only. Existing data was preserved.'));return structuredClone(row);}
 function ancestors(id){let row=resolve(id);if(!row||row.virtual)return [];const result=[];while(row.folder){row=resolve(row.folder);if(!row)return [];result.unshift(structuredClone(row));}return result;}
 function path(id,{notebookExtension=false}={}){const row=resolve(id);if(!row||row.virtual)return '';if(id==='Workspace')return '/';const parts=[...ancestors(id),row].filter(value=>value.id!=='Workspace').map(value=>value.name);if(notebookExtension&&row.type==='Notebook'&&!parts.at(-1).endsWith('.ipynb'))parts[parts.length-1]+='.ipynb';return '/'+parts.join('/');}
 const ids=[...new Set([...WORKSPACE_ROOTS.map(row=>row.id),'folder-drafts','folder-assistant',...(Array.isArray(data.resources)?data.resources:[]).map(row=>row?.id).filter(id=>typeof id==='string')])];
 function list(folder){
  const parent=require(folder);if(parent.type!=='Folder'&&!parent.virtual)throw Error(phrase('This folder is unavailable.'));
  return ids.flatMap(id=>{const row=resolve(id);if(!row)return [];const source=(Array.isArray(data.resources)?data.resources:[]).find(value=>value?.id===id)||row;const belongs=folder==='Trash'?!!row.deletedAt:folder==='Favorites'?Array.isArray(data.favorites)&&data.favorites.includes(id)&&!row.deletedAt:folder==='Shared with me'?isSharedDirectlyWith(source)&&!row.deletedAt:row.folder===folder&&!row.deletedAt;return belongs?[structuredClone(row)]:[];});
 }
 function folders({exclude}={}){return ids.flatMap(id=>{const row=resolve(id);return row?.type==='Folder'&&row.canEdit&&!row.deletedAt&&row.id!==exclude&&!ancestors(id).some(parent=>parent.id===exclude)?[{...structuredClone(row),name:row.id==='Home'?'Home':row.name}]:[];});}
 return {resolve:id=>{const row=resolve(id);return row&&structuredClone(row);},require,ancestors,path,list,folders,preferencesEditable};
}
export const workspaceView={
 snapshot,
 resolve(id,options){return snapshot(options).resolve(id);},
 require(id,capability,options){return snapshot(options).require(id,capability);},
 path(id,options){return snapshot().path(id,options);},
 folders(options){return snapshot().folders(options);},
 async listFolder(folder,{signal}={}){await resources.listFolder(folder,{signal});signal?.throwIfAborted();return snapshot({trash:folder==='Trash'}).list(folder);},
 async getMetadata(id,{signal}={}){await resources.getMetadata(id,{signal});signal?.throwIfAborted();return snapshot().require(id);},
 reconcile(cache){
  const view=snapshot({trash:cache.folder==='Trash'}),tree=snapshot();let items=[],available=true;
  try{items=view.list(cache.folder);}catch{available=false;}
  const visible=new Set(items.map(row=>row.id)),treeLoads={};
  for(const [id,load]of Object.entries(cache.treeLoads||{}))if(tree.resolve(id)){try{treeLoads[id]={...load,status:'success',items:tree.list(id),error:null};}catch{treeLoads[id]={status:'error',items:[],error:phrase('This folder is unavailable.')};}}
  const details=cache.details&&view.resolve(cache.details.id);
  return {items,selected:new Set([...cache.selected].filter(id=>visible.has(id))),expanded:new Set([...cache.expanded].filter(id=>tree.resolve(id)?.type==='Folder'&&!tree.resolve(id)?.virtual)),treeLoads,details:details&&!details.deletedAt?{...cache.details,status:'success',item:details,error:null}:null,status:available?'success':'error',error:available?null:phrase('This folder is unavailable. Existing data was preserved.')};
 },
 favorite(id){const metadata=snapshot().require(id,'canFavorite'),service=dedicated(metadata.type);if(service&&!PIPELINE_TYPES.has(metadata.type))return metadata.type==='Visual data prep'?visualDataPrep.favorite(id,{expectedRevision:visualDataPrep.asset(id).revision,favorite:!metadata.favorite}):service.favorite(id);return store.update(data=>{workspaceAccess(data,id);if(!workspacePreferencesEditable(data))throw Error(phrase('Workspace preferences are read-only.'));data.favorites=data.favorites.includes(id)?data.favorites.filter(value=>value!==id):[...data.favorites,id];});},
 export(id){
  const view=snapshot(),root=view.require(id,'canExport'),rows=root.type==='Folder'?resources.subtree(id):[resources.get(id)];
  return rows.flatMap(row=>{const metadata=view.resolve(row.id);if(!metadata?.canExport)return [];const service=dedicated(row.type);if(service){try{return [row.type===EXPERIMENT_RESOURCE_TYPE?experimentWorkspace.getCurrent(row.id):PIPELINE_TYPES.has(row.type)?pipelines.getCurrent(row.id):row.type==='Dashboard'?dashboards.get(row.id,{mode:metadata.canEdit?'draft':'published'}):row.type==='Tess Agent'?genieAgents.preview(row.id):row.type==='Visual data prep'?visualDataPrep.getCurrent(row.id):row.type==='Migration Project'?migrationProjects.getCurrent(row.id):alerts.getMetadata(row.id)];}catch(error){if(row.id===id)throw error;return [];}}const {canEdit,canFavorite,canExport,sizeLabel,permissions,...value}=metadata;return [{...value,...(['Query','Notebook','File','Markdown'].includes(row.type)?content(row):{})}];});
 },
};
