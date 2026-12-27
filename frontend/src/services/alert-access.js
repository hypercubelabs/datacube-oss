import {phrase} from '../core/i18n.js';
import {store,OWNER} from '../core/store.js';
import {resources} from './resources.js';
export const alertPlain=v=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.getPrototypeOf(v)===Object.prototype;
export const ALERT_TYPES=['Alert','Legacy Alert'];
export function alertFlags(v){
 if(!alertPlain(v))throw Error(phrase('Alert access has an unsupported format.'));
 for(const k of ['private','hidden','accessible','canView','readOnly','readonly','canEdit','canRun','protected'])if(Object.hasOwn(v,k)&&typeof v[k]!=='boolean')throw Error(phrase('Alert access has an unsupported format.'));
 if(v.permissions!==undefined&&!alertPlain(v.permissions)&&!Array.isArray(v.permissions))throw Error(phrase('Alert permissions have an unsupported format.'));
 if(alertPlain(v.permissions))for(const k of ['canView','canEdit','canRun'])if(Object.hasOwn(v.permissions,k)&&typeof v.permissions[k]!=='boolean')throw Error(phrase('Alert permissions have an unsupported format.'));
 if(v.visibility!==undefined&&typeof v.visibility!=='string')throw Error(phrase('Alert visibility has an unsupported format.'));
 return {hidden:v.private===true||v.hidden===true||v.accessible===false||v.canView===false||v.permissions?.canView===false||['private','hidden','restricted'].includes(v.visibility?.trim().toLowerCase()),locked:v.readOnly===true||v.readonly===true||v.canEdit===false||v.permissions?.canEdit===false,runDenied:v.canRun===false||v.permissions?.canRun===false};
}
export function alertIndex(data){
 if(store.error()||!alertPlain(data)||!Array.isArray(data.resources))throw Error(phrase('Local alert data could not be read. Existing data was preserved.'));
 const map=new Map();for(const row of data.resources){if(!alertPlain(row)||typeof row.id!=='string'||!row.id||map.has(row.id))throw Error(phrase('Alert identity is ambiguous.'));map.set(row.id,row);}
 for(const row of resources.folders())if(!map.has(row.id))map.set(row.id,row);return map;
}
export function alertAccess(data,id,{write=false,folder=false}={}){
 const map=alertIndex(data),row=map.get(id),root=alertFlags(data),prefs=alertFlags(data.preferences??{});
 if(!row||!(folder?row.type==='Folder':ALERT_TYPES.includes(row.type))||root.hidden||prefs.hidden)throw Error(phrase('This alert is unavailable.'));
 let current=row,locked=root.locked||prefs.locked,runDenied=root.runDenied||prefs.runDenied;const seen=new Set();
 while(current){if(seen.has(current.id)||current.deletedAt||!((typeof current.folder==='string'&&current.folder)||current.id==='Workspace'&&current.type==='Folder'&&current.folder===null))throw Error(phrase('This alert is unavailable.'));seen.add(current.id);const f=alertFlags(current);if(f.hidden)throw Error(phrase('This alert is unavailable.'));locked||=f.locked||(!folder&&current===row&&current.protected===true);runDenied||=f.runDenied;if(current.id==='Workspace')break;current=map.get(current.folder);if(!current||current.type!=='Folder')throw Error(phrase('This alert is unavailable.'));}
 const canEdit=!locked&&(folder||row.owner===OWNER||row.canEdit===true||row.permissions?.canEdit===true);
 if(write&&!canEdit)throw Error(phrase('This alert is read-only.'));return {row,map,root,prefs,canEdit,canRun:canEdit&&!runDenied};
}
