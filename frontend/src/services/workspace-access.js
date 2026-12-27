import {store} from '../core/store.js';
import {sharedReadContext} from './shared-read.js';
import {isWorkspaceRoot} from './workspace-structure.js';

const plain=value=>!!value&&typeof value==='object'&&!Array.isArray(value);
function flags(value){
 if(!plain(value))throw Error('Workspace access metadata is unavailable.');
 for(const key of ['readOnly','readonly','canEdit','canRun'])if(Object.hasOwn(value,key)&&typeof value[key]!=='boolean')throw Error('Workspace access metadata has an unsupported format.');
 if(plain(value.permissions))for(const key of ['canEdit','canRun'])if(Object.hasOwn(value.permissions,key)&&typeof value.permissions[key]!=='boolean')throw Error('Workspace permissions have an unsupported format.');
 return {canEdit:!(value.readOnly===true||value.readonly===true||value.canEdit===false||value.permissions?.canEdit===false),canRun:value.canRun!==false&&value.permissions?.canRun!==false};
}
export function workspacePreferencesEditable(data){try{return !store.error()&&flags(data).canEdit&&flags(data.preferences??{}).canEdit&&!!sharedReadContext(data);}catch{return false;}}
export function workspaceAccess(data,id,{write=false,run=false,allowDeleted=false,types}={}){
 if(store.error())throw Error('Local workspace data is unavailable. Existing data was preserved.');
 const audit=allowDeleted&&Array.isArray(data.resources)?{...data,resources:data.resources.map(row=>row&&!isWorkspaceRoot(row.id)?{...row,deletedAt:null}:row)}:data;
 const context=sharedReadContext(audit),row=context?.workspace(id);
 if(typeof id!=='string'||!id||!row||types&&!types.includes(row.type))throw Error('This resource is unavailable. Existing data was preserved.');
 const root=flags(data),preferences=flags(data.preferences??{});let canEdit=root.canEdit&&preferences.canEdit,canRun=root.canRun&&preferences.canRun,current=row;
 while(current){const access=flags(current);canEdit&&=access.canEdit;canRun&&=access.canRun;current=current.folder?context.workspace(current.folder):null;}
 if(row.type==='Query'&&row.protected===true)canEdit=false;
 if(write&&!canEdit)throw Error('This resource is read-only.');if(run&&(!canRun||!canEdit))throw Error('This resource cannot run locally.');
 return {row:allowDeleted?data.resources.find(value=>value.id===id)||row:row,canEdit,canRun:canRun&&canEdit};
}
