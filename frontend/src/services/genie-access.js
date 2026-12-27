import {phrase} from '../core/i18n.js';
import {store,OWNER} from '../core/store.js';
import {resources} from './resources.js';

export const geniePlain=value=>!!value&&typeof value==='object'&&!Array.isArray(value)&&Object.getPrototypeOf(value)===Object.prototype;
export function genieFlags(value){
 if(!geniePlain(value))throw Error(phrase('Tess Agent metadata has an unsupported format.'));
 for(const key of ['private','hidden','accessible','canView','readOnly','readonly','canEdit','canRun','protected'])if(Object.hasOwn(value,key)&&typeof value[key]!=='boolean')throw Error(phrase('Tess Agent access has an unsupported format.'));
 if(value.permissions!==undefined&&!geniePlain(value.permissions)&&!Array.isArray(value.permissions))throw Error(phrase('Tess Agent permissions have an unsupported format.'));
 if(geniePlain(value.permissions))for(const key of ['canView','canEdit','canRun'])if(Object.hasOwn(value.permissions,key)&&typeof value.permissions[key]!=='boolean')throw Error(phrase('Tess Agent permissions have an unsupported format.'));
 if(value.visibility!==undefined&&typeof value.visibility!=='string')throw Error(phrase('Tess Agent visibility has an unsupported format.'));
 return {hidden:value.private===true||value.hidden===true||value.accessible===false||value.canView===false||value.permissions?.canView===false||['private','hidden','restricted'].includes(value.visibility?.trim().toLowerCase()),readOnly:value.readOnly===true||value.readonly===true||value.canEdit===false||value.permissions?.canEdit===false};
}
export function genieIndex(data){
 if(store.error()||!geniePlain(data)||!Array.isArray(data.resources))throw Error(phrase('Local Tess Agent data could not be read. Existing data was preserved.'));
 const map=new Map();for(const row of data.resources){if(!geniePlain(row)||typeof row.id!=='string'||!row.id||map.has(row.id))throw Error(phrase('Tess Agent identity is ambiguous.'));map.set(row.id,row);}
 for(const row of resources.folders())if(!map.has(row.id))map.set(row.id,row);return map;
}
export function genieAccess(data,id,{write=false,folder=false}={}){
 const map=genieIndex(data),row=map.get(id),root=genieFlags(data),prefs=genieFlags(data.preferences??{});
 if(!row||row.type!==(folder?'Folder':'Tess Agent')||root.hidden||prefs.hidden)throw Error(phrase('This Tess Agent is unavailable.'));
 const seen=new Set();let current=row,locked=root.readOnly||prefs.readOnly,runDenied=data.canRun===false||data.permissions?.canRun===false||data.preferences?.canRun===false||data.preferences?.permissions?.canRun===false;
 while(current){if(seen.has(current.id)||current.deletedAt||!((typeof current.folder==='string'&&current.folder)||current.id==='Workspace'&&current.folder===null&&current.type==='Folder'))throw Error(phrase('This Tess Agent is unavailable.'));seen.add(current.id);const f=genieFlags(current);if(f.hidden)throw Error(phrase('This Tess Agent is unavailable.'));locked||=f.readOnly||(!folder&&current===row&&current.protected===true);runDenied||=current.canRun===false||current.permissions?.canRun===false;if(current.id==='Workspace'){if(current.type!=='Folder')throw Error(phrase('This Tess Agent is unavailable.'));break;}current=map.get(current.folder);if(!current||current.type!=='Folder')throw Error(phrase('This Tess Agent is unavailable.'));}
 const canEdit=!locked&&(folder||row.owner===OWNER||row.canEdit===true||row.permissions?.canEdit===true);
 if(write&&!canEdit)throw Error(phrase('This Tess Agent is read-only.'));
 return {row,map,canEdit,canAsk:canEdit&&!runDenied,root,prefs};
}
