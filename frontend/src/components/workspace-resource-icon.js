// Compatibility for existing Workspace consumers; tone rules belong to the shared component.
import {phrase} from '../core/i18n.js';
export {resourceIcon as workspaceResourceIcon} from './resource-icon.js';
// Icon of a real Workspace row: house for Home, people for Users, open folder for Workspace, document for Shared, grey Drafts.
const synthetic=(row,label)=>{
 if(row.virtual)return {id:row.virtual,type:row.virtual,name:label};
 if(row.role==='home')return {id:'x-home',type:'Home',name:label};
 if(row.role==='root')return {id:'Workspace',type:'Folder',name:'Workspace'};
 if(row.role==='users')return {id:'workspace-users',type:'Folder',name:phrase('Users')};
 if(row.role==='shared')return {id:'workspace-shared',type:'Folder',name:'Shared'};
 if(row.role==='repos')return {id:'workspace-repos',type:'Folder',name:'Repos'};
 if(row.type==='Folder'&&String(row.name).toLowerCase()==='drafts')return {id:'folder-drafts',type:'Folder',name:row.name};
 return {id:row.id,type:row.type,name:label};
};
import {resourceIcon as baseIcon} from './resource-icon.js';
export const workspaceRowIcon=(row,label,context='list')=>baseIcon(synthetic(row,label),context);
