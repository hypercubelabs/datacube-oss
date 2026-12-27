import {phrase} from '../core/i18n.js';
import {store,OWNER} from '../core/store.js';
import {WORKSPACE_ROOTS} from './workspace-structure.js';
const plain=value=>!!value&&typeof value==='object'&&!Array.isArray(value)&&Object.getPrototypeOf(value)===Object.prototype;
const rootIds=new Set(WORKSPACE_ROOTS.map(row=>row.id));
const fail=()=>{throw Error(phrase('This visual preparation is unavailable.'));};
function flags(value){
 if(!plain(value))fail();for(const key of ['private','hidden','accessible','canView','canEdit','canRun','readOnly','readonly','protected'])if(Object.hasOwn(value,key)&&typeof value[key]!=='boolean')fail();
 if(value.state!==undefined&&typeof value.state!=='string'||value.visibility!==undefined&&typeof value.visibility!=='string')fail();
 if(value.permissions!==undefined&&!plain(value.permissions)&&!Array.isArray(value.permissions))fail();const permissions=plain(value.permissions)?value.permissions:{};for(const key of ['canView','canEdit','canRun'])if(Object.hasOwn(permissions,key)&&typeof permissions[key]!=='boolean')fail();
 const visibility=String(value.visibility||'').trim().toLowerCase(),state=String(value.state||'').trim().toLowerCase();
 return {hidden:value.private===true||value.hidden===true||value.accessible===false||value.canView===false||permissions.canView===false||['private','hidden','restricted'].includes(visibility),locked:value.readOnly===true||value.readonly===true||value.protected===true||value.canEdit===false||permissions.canEdit===false||state==='read-only',canRun:value.canRun!==false&&permissions.canRun!==false};
}
export function visualPrepAccess(data,id,{write=false,folder=false,allowDeleted=false,run=false}={}){
 if(store.error()||!plain(data)||!Array.isArray(data.resources)||typeof id!=='string'||!id)fail();
 const map=new Map();for(const row of data.resources){if(!plain(row)||typeof row.id!=='string'||!row.id||map.has(row.id))fail();map.set(row.id,row);}for(const row of WORKSPACE_ROOTS)if(!map.has(row.id))map.set(row.id,row);
 const row=map.get(id),root=flags(data),prefs=flags(data.preferences??{});if(!row||row.type!==(folder?'Folder':'Visual data prep')||root.hidden||prefs.hidden)fail();
 let current=row,locked=root.locked||prefs.locked,canRun=root.canRun&&prefs.canRun,seen=new Set();
 while(current){
  if(seen.has(current.id)||(current.deletedAt&&!(allowDeleted&&current===row))||typeof current.type!=='string')fail();seen.add(current.id);const state=flags(current);
  const virtual=rootIds.has(current.id)&&current.system===true;if(state.hidden||!virtual&&(current.local===false||current.owner!==undefined&&current.owner!==OWNER||current.creator!==undefined&&current.creator!==OWNER||current.createdBy!==undefined&&current.createdBy!==OWNER))fail();
  const protectedOnly=virtual&&current.protected===true&&current.readOnly!==true&&current.readonly!==true&&current.canEdit!==false&&current.permissions?.canEdit!==false&&String(current.state||'').trim().toLowerCase()!=='read-only';
  locked||=state.locked&&!protectedOnly;canRun&&=state.canRun;if(current.id==='Workspace')break;if(typeof current.folder!=='string'||!current.folder)fail();current=map.get(current.folder);if(!current||current.type!=='Folder')fail();
 }
 const managed=folder||row.owner===OWNER&&row.local===true&&plain(row.visualPrepLocal)&&row.visualPrepLocal.version===1&&Number.isSafeInteger(row.visualPrepLocal.revision)&&row.visualPrepLocal.revision>=1;
 if((write||run)&&(!managed||locked))fail();if(run&&(!canRun||locked))fail();return {row,map,canEdit:managed&&!locked,canRun:managed&&canRun&&!locked};
}
