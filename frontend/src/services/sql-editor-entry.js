import {store} from '../core/store.js';
import {resources} from './resources.js';

const plain=value=>!!value&&typeof value==='object'&&!Array.isArray(value);
const blocked=value=>value.private===true||value.hidden===true||value.accessible===false||value.canView===false||value.permissions?.canView===false||['private','hidden','restricted'].includes(value.visibility?.trim().toLowerCase());
const result=(id,status)=>({id,status});

function resourceIndex(data){
 if(!Array.isArray(data.resources))return null;
 const index=new Map();
 for(const row of data.resources){
  if(!plain(row)||typeof row.id!=='string'||!row.id)return null;
  if(index.has(row.id))return null;
  index.set(row.id,row);
 }
 for(const row of resources.folders())if(!index.has(row.id))index.set(row.id,row);
 return index;
}
function validMetadata(row){
 if(typeof row.type!=='string'||!(typeof row.folder==='string'&&row.folder||row.id==='Workspace'&&row.folder===null))return false;
  if(Object.hasOwn(row,'permissions')&&!plain(row.permissions)&&!Array.isArray(row.permissions))return false;
  if(Object.hasOwn(row,'visibility')&&typeof row.visibility!=='string')return false;
  for(const key of ['private','hidden','accessible','canView'])if(Object.hasOwn(row,key)&&typeof row[key]!=='boolean')return false;
  if(plain(row.permissions)&&Object.hasOwn(row.permissions,'canView')&&typeof row.permissions.canView!=='boolean')return false;
 return true;
}
function visibleQuery(index,id){
 const record=index.get(id);if(!record||record.type!=='Query'||record.deletedAt||!validMetadata(record))return false;
 const visited=new Set();let current=record;
 while(current){
  if(!validMetadata(current)||visited.has(current.id)||blocked(current))return false;
  visited.add(current.id);
  if(current.id==='Workspace'&&current.type==='Folder')return true;
  current=index.get(current.folder);
  if(!current||current.deletedAt||current.type!=='Folder')return false;
 }
 return false;
}
function candidateId(value){
 if(typeof value==='string'&&value)return value;
 if(plain(value)&&typeof value.id==='string'&&value.id)return value.id;
 if(plain(value)&&typeof value.resourceId==='string'&&value.resourceId)return value.resourceId;
 return null;
}
function listIds(value){
 if(value===undefined)return [];
 if(!Array.isArray(value))return null;
 const ids=[];for(const row of value){const id=candidateId(row);if(!id)return null;ids.push(id);}return ids;
}
function updatedQueries(index){
 const values=[];
 for(const row of index.values())if(row.type==='Query'){
  if(visibleQuery(index,row.id))values.push(row);
 }
 return values.sort((left,right)=>{
  const leftAt=typeof left.updatedAt==='string'&&Number.isFinite(Date.parse(left.updatedAt))?Date.parse(left.updatedAt):0;
  const rightAt=typeof right.updatedAt==='string'&&Number.isFinite(Date.parse(right.updatedAt))?Date.parse(right.updatedAt):0;
  return rightAt-leftAt;
 }).map(row=>row.id);
}

// Selection only; this adapter never reads SQL content, creates an authoring
// session, or mutates user preferences.
export const sqlEditorEntry={
 select({id,activeId}={}){
  if(store.error())return result(null,'unavailable');
  const data=store.get(),index=resourceIndex(data);if(!index)return result(null,'unavailable');
  if(id!==undefined){if(typeof id!=='string'||!id||!visibleQuery(index,id))return result(null,'unavailable');return result(id,'ready');}
  if(activeId!==undefined&&typeof activeId!=='string')return result(null,'unavailable');
  const preferences=data.preferences;if(preferences!==undefined&&!plain(preferences))return result(null,'unavailable');
  const tabs=listIds(preferences?.authoringTabs),recents=listIds(data.recents),byUpdated=updatedQueries(index);if(!tabs||!recents)return result(null,'unavailable');
  const candidates=[activeId,preferences?.sqlEditorActiveId,...tabs.slice().reverse(),...recents,...byUpdated];
  if(preferences?.sqlEditorActiveId!==undefined&&typeof preferences.sqlEditorActiveId!=='string')return result(null,'unavailable');
  for(const candidate of candidates)if(typeof candidate==='string'&&visibleQuery(index,candidate))return result(candidate,'ready');
  return result(null,'empty');
 }
};
