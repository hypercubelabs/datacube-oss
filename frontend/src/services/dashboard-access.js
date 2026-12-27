import {phrase} from '../core/i18n.js';
import {store,OWNER} from '../core/store.js';
import {resources} from './resources.js';

export const dashboardPlain=value=>!!value&&typeof value==='object'&&!Array.isArray(value)&&Object.getPrototypeOf(value)===Object.prototype;
const unavailable=()=>Error(phrase('This dashboard is unavailable.'));
export function dashboardFlags(value){
 if(!dashboardPlain(value))throw Error(phrase('Dashboard metadata has an unsupported format.'));
 for(const key of ['private','hidden','accessible','canView','readOnly','readonly','canEdit','protected'])if(Object.hasOwn(value,key)&&typeof value[key]!=='boolean')throw Error(phrase('Dashboard metadata has an unsupported format.'));
 if(value.permissions!==undefined&&!dashboardPlain(value.permissions)&&!Array.isArray(value.permissions))throw Error(phrase('Dashboard permissions have an unsupported format.'));
 if(dashboardPlain(value.permissions))for(const key of ['canView','canEdit'])if(Object.hasOwn(value.permissions,key)&&typeof value.permissions[key]!=='boolean')throw Error(phrase('Dashboard permissions have an unsupported format.'));
 if(value.visibility!==undefined&&typeof value.visibility!=='string')throw Error(phrase('Dashboard metadata has an unsupported format.'));
 return {hidden:value.private===true||value.hidden===true||value.accessible===false||value.canView===false||value.permissions?.canView===false||['private','hidden','restricted'].includes(value.visibility?.trim().toLowerCase()),readOnly:value.readOnly===true||value.readonly===true||value.canEdit===false||value.permissions?.canEdit===false};
}
export function dashboardIndex(data){
 if(store.error())throw Error(phrase('Local dashboard data could not be read. Existing data was preserved.'));
 if(!dashboardPlain(data)||!Array.isArray(data.resources))throw Error(phrase('Dashboard metadata has an unsupported format.'));
 const map=new Map();for(const row of data.resources){if(!dashboardPlain(row)||typeof row.id!=='string'||!row.id||map.has(row.id))throw Error(phrase('Dashboard identity is ambiguous.'));map.set(row.id,row);}
 // Missing virtual folders may be read; persisted flags and identities always win.
 for(const folder of resources.folders())if(!map.has(folder.id))map.set(folder.id,folder);
 return map;
}
function access(data,id,{write=false,folder=false}={}){
 const map=dashboardIndex(data),row=map.get(id),root=dashboardFlags(data),prefs=dashboardFlags(data.preferences===undefined?{}:data.preferences);
 if(typeof id!=='string'||!id||!row||row.type!==(folder?'Folder':'Dashboard')||root.hidden||prefs.hidden)throw unavailable();
 let current=row,locked=root.readOnly||prefs.readOnly;const seen=new Set();
 while(current){
  if(seen.has(current.id)||current.deletedAt||typeof current.type!=='string'||!(typeof current.folder==='string'&&current.folder||current.id==='Workspace'&&current.type==='Folder'&&current.folder===null))throw unavailable();
  seen.add(current.id);const state=dashboardFlags(current);if(state.hidden)throw unavailable();locked||=state.readOnly||(!folder&&current===row&&current.protected===true);
  if(current.id==='Workspace'){if(current.type!=='Folder')throw unavailable();break;}
  current=map.get(current.folder);if(!current||current.type!=='Folder')throw unavailable();
 }
 const explicit=row.owner===OWNER||row.canEdit===true||row.permissions?.canEdit===true,canEdit=!locked&&(folder||explicit);
 if(write&&!canEdit)throw Error(phrase('This dashboard is read-only.'));
 return {row,map,root,prefs,canEdit};
}
export const dashboardAccess=(data,id,options={})=>access(data,id,options);
export const dashboardFolderAccess=(data,id,options={})=>access(data,id,{...options,folder:true});
