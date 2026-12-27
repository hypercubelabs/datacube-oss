import {WORKSPACE_ROOTS} from './workspace-structure.js';

const plain=value=>!!value&&typeof value==='object'&&!Array.isArray(value);
const catalogTypes=new Set(['Catalog','Schema','Table','Volume','Metric view']);
const records=value=>Array.isArray(value)?value.filter(plain):[];
// Read guards for shared discovery. No resource payload or storage write crosses here.
export function readableMetadata(value){
 if(!plain(value)||value.deletedAt)return false;
 for(const key of ['private','hidden','accessible','canView'])if(Object.hasOwn(value,key)&&typeof value[key]!=='boolean')return false;
 if(value.visibility!==undefined&&typeof value.visibility!=='string')return false;
 if(value.permissions!==undefined&&!plain(value.permissions)&&!Array.isArray(value.permissions))return false;
 if(plain(value.permissions)&&Object.hasOwn(value.permissions,'canView')&&typeof value.permissions.canView!=='boolean')return false;
 return !(value.private===true||value.hidden===true||value.accessible===false||value.canView===false||value.permissions?.canView===false||['private','hidden','restricted'].includes(value.visibility?.trim().toLowerCase()));
}
export function sharedReadContext(data){
 if(!readableMetadata(data)||!readableMetadata(data.preferences??{})||!Array.isArray(data.resources))return null;
 const index=new Map();
 for(const row of data.resources){if(!plain(row)||typeof row.id!=='string'||!row.id||index.has(row.id)||row.experimentLocal!==undefined&&(row.type!=='MLflow experiment'||!plain(row.experimentLocal)||row.experimentLocal.version!==1))return null;index.set(row.id,row);}
 for(const root of WORKSPACE_ROOTS){const saved=index.get(root.id);if(saved&&(saved.type!=='Folder'||saved.folder!==root.folder))return null;if(!saved)index.set(root.id,root);}
 if(!index.has('folder-drafts'))index.set('folder-drafts',{id:'folder-drafts',name:'Drafts',type:'Folder',folder:'Home'});
 function workspace(id){
  const row=index.get(id),seen=new Set();let current=row;
  while(current){
   if(seen.has(current.id)||!readableMetadata(current)||typeof current.type!=='string')return null;
   seen.add(current.id);
   if(current.id==='Workspace')return current.type==='Folder'&&current.folder===null?row:null;
   if(typeof current.folder!=='string'||!current.folder)return null;
   current=index.get(current.folder);if(current?.type!=='Folder')return null;
  }
  return null;
 }
 function path(id,{notebookExtension=false}={}){
  const row=workspace(id);if(!row)return '';if(id==='Workspace')return '/';
  const parts=[];let current=row;
  while(current.id!=='Workspace'){parts.unshift(typeof current.name==='string'?current.name:current.id);current=index.get(current.folder);}
  if(notebookExtension&&row.type==='Notebook'&&!parts.at(-1).endsWith('.ipynb'))parts[parts.length-1]+='.ipynb';
  return '/'+parts.join('/');
 }
 const catalogs=[...records(data.catalogs),...data.resources.filter(row=>row.type==='Catalog')];
 const schemas=[...records(data.schemas),...data.resources.filter(row=>row.type==='Schema'),...catalogs.flatMap(parent=>(Array.isArray(parent.schemas)?parent.schemas:[]).flatMap(row=>typeof row==='string'?[{name:row,catalog:parent.id||parent.name}]:plain(row)?[{...row,catalog:row.catalog||parent.id||parent.name}]:[]))];
 const tables=[...records(data.tables),...records(data.volumes),...records(Array.isArray(data.resourceTables)?data.resourceTables:Object.values(data.resourceTables||{})),...data.resources.filter(row=>['Table','Volume'].includes(row.type))];
 const visibleSource=row=>readableMetadata(row)&&(!index.has(row.id)||!!workspace(row.id));
 const schemaMatches=(row,catalogId,refs)=>row.catalog===catalogId&&[row.id,row.name,typeof row.name==='string'?catalogId+'.'+row.name:null].some(value=>typeof value==='string'&&refs.includes(value));
 const visibleTable=row=>visibleSource(row)&&schemas.filter(schema=>schemaMatches(schema,row.catalog,[row.schema,row.schemaId].filter(Boolean))).every(visibleSource);
 function catalog(row){
  if(!catalogTypes.has(row?.type)||!readableMetadata(row)||typeof row.id!=='string'||['catalog','schema'].some(key=>row[key]!=null&&typeof row[key]!=='string'))return false;
  if(index.has(row.id)&&!workspace(row.id))return false;
  const identity=value=>value.id||value.fullName||[value.catalog,value.schema,value.name].filter(part=>typeof part==='string'&&part).join('.');
  if([...catalogs,...schemas,...tables].some(value=>(identity(value)===row.id||typeof row.fullName==='string'&&value.fullName===row.fullName)&&!visibleSource(value)))return false;
  const catalogId=row.type==='Catalog'?row.id:row.catalog;
  if(typeof catalogId!=='string'||!catalogId)return false;
  const parents=catalogs.filter(value=>value.id===catalogId||value.name===catalogId);
  if(parents.some(value=>!visibleSource(value)))return false;
  const reference=['sample','reference'].includes(row.source);
  if(!parents.length&&!reference&&!schemas.some(value=>value.catalog===catalogId&&visibleSource(value))&&!tables.some(value=>value.catalog===catalogId&&visibleTable(value)))return false;
  if(row.type!=='Catalog'){
   const refs=(row.type==='Schema'?[row.id,row.name]:[row.schema,row.schemaId]).filter(value=>typeof value==='string'&&value);
   if(!refs.length)return false;
   const parents=schemas.filter(value=>schemaMatches(value,catalogId,refs));
   if(parents.some(value=>!visibleSource(value)))return false;
   if(!parents.length&&!reference&&!tables.some(value=>value.catalog===catalogId&&[value.schema,value.schemaId].some(ref=>refs.includes(ref)||refs.includes(catalogId+'.'+ref))&&visibleTable(value)))return false;
  }
  return true;
 }
 return {workspace,path,catalog};
}
