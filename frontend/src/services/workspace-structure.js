import {OWNER} from '../core/store.js';

// Navigation aliases only: existing resources keep their IDs and folder values.
export const WORKSPACE_ROOTS = [
  {id:'Workspace',name:'Workspace',folder:null,system:true},
  {id:'workspace-users',name:'Users',folder:'Workspace',system:true,order:0},
  {id:'workspace-repos',name:'Repos',folder:'Workspace',system:true,order:1},
  {id:'workspace-shared',name:'Shared',folder:'Workspace',system:true,order:2},
  {id:'Home',name:OWNER,folder:'workspace-users',system:true},
].map(item=>({...item,type:'Folder',owner:item.id==='Home'?OWNER:'Unknown',protected:true,createdAt:null,updatedAt:null}));

export const isWorkspaceRoot=id=>WORKSPACE_ROOTS.some(item=>item.id===id);
export function workspaceAncestors(id,resolve){
  const result=[],seen=new Set([id]);let item=resolve(id);
  while(item?.folder&&!seen.has(item.folder)){seen.add(item.folder);item=resolve(item.folder);if(item)result.unshift(item);}
  return result;
}
export function workspacePath(id,resolve,{notebookExtension=false}={}){
  const item=resolve(id);if(!item)return '';
  if(id==='Workspace')return '/';
  const parts=[...workspaceAncestors(id,resolve),item].filter(value=>value.id!=='Workspace').map(value=>value.name);
  if(notebookExtension&&item.type==='Notebook'&&!parts.at(-1).endsWith('.ipynb'))parts[parts.length-1]+='.ipynb';
  return '/'+parts.join('/');
}
export function isSharedDirectlyWith(item,user=OWNER,now=Date.now()){
  const recipients=Array.isArray(item.sharedDirectTo)?item.sharedDirectTo:[item.sharedDirectTo];
  const sharedAt=Date.parse(item.sharedAt);
  return recipients.includes(user)&&Number.isFinite(sharedAt)&&sharedAt<=now&&now-sharedAt<=90*86400000;
}
