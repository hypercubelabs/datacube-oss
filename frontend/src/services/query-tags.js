import {phrase} from '../core/i18n.js';
import {store} from '../core/store.js';
import {sqlEditorEntry} from './sql-editor-entry.js';
import {resources} from './resources.js';

const plain=value=>!!value&&typeof value==='object'&&!Array.isArray(value);
const copy=value=>structuredClone(value);
const revision=tags=>JSON.stringify(tags);
function permissions(value){
 if(!plain(value))throw new Error(phrase('Query metadata has an unsupported format.'));
 for(const key of ['private','hidden','accessible','canView','readOnly','readonly','canEdit','protected'])if(Object.hasOwn(value,key)&&typeof value[key]!=='boolean')throw new Error(phrase('Query metadata has an unsupported format.'));
 if(value.permissions!==undefined&&!plain(value.permissions)&&!Array.isArray(value.permissions))throw new Error(phrase('Query metadata has an unsupported format.'));
 if(plain(value.permissions))for(const key of ['canView','canEdit'])if(Object.hasOwn(value.permissions,key)&&typeof value.permissions[key]!=='boolean')throw new Error(phrase('Query metadata has an unsupported format.'));
 if(value.visibility!==undefined&&typeof value.visibility!=='string')throw new Error(phrase('Query metadata has an unsupported format.'));
 const hidden=value.private===true||value.hidden===true||value.accessible===false||value.canView===false||value.permissions?.canView===false||['private','hidden','restricted'].includes(value.visibility?.trim().toLowerCase());
 const readOnly=value.readOnly===true||value.readonly===true||value.canEdit===false||value.permissions?.canEdit===false;
 return {hidden,readOnly};
}
function index(data){
 if(!Array.isArray(data.resources))throw new Error(phrase('Query metadata has an unsupported format.'));
 const rows=new Map();for(const row of data.resources){if(!plain(row)||typeof row.id!=='string'||!row.id||rows.has(row.id))throw new Error(phrase('Query identity is ambiguous.'));rows.set(row.id,row);}
 for(const row of resources.folders())if(!rows.has(row.id))rows.set(row.id,row);
 return rows;
}
function tags(value){
 if(value===undefined)return [];
 if(!Array.isArray(value)||value.some(tag=>typeof tag!=='string'))throw new Error(phrase('Query tags have an unsupported format.'));
 return value;
}
function tagDraft(value){
 if(!Array.isArray(value)||value.length>50)throw new Error(phrase('Tags are invalid or duplicated.'));
 const result=value.map(tag=>typeof tag==='string'?tag.trim():'');
 if(result.some(tag=>!tag||tag.length>128||/[\u0000-\u001f\u007f]/u.test(tag))||new Set(result.map(tag=>tag.toLocaleLowerCase())).size!==result.length)throw new Error(phrase('Tags are invalid or duplicated.'));
 return result;
}
function query(data,id,{write=false}={}){
 if(store.error())throw new Error(phrase('Local data could not be read. Existing data was preserved.'));
 const rows=index(data),row=rows.get(id);if(typeof id!=='string'||!id||!row||row.type!=='Query'||row.deletedAt||sqlEditorEntry.select({id}).status!=='ready')throw new Error(phrase('This query is unavailable.'));
 const root=permissions(data),prefs=permissions(data.preferences===undefined?{}:data.preferences),seen=new Set();let current=row,rowReadOnly=false;
 while(current){
  if(seen.has(current.id))throw new Error(phrase('Query metadata has an unsupported format.'));
  seen.add(current.id);const access=permissions(current);
  if(access.hidden)throw new Error(phrase('This query is unavailable.'));
  if(access.readOnly||current===row&&current.protected===true)rowReadOnly=true;
  if(current.id==='Workspace')break;
  current=rows.get(current.folder);if(!current||current.deletedAt||current.type!=='Folder')throw new Error(phrase('This query is unavailable.'));
 }
 if(root.hidden||prefs.hidden)throw new Error(phrase('This query is unavailable.'));
 const canEdit=!root.readOnly&&!prefs.readOnly&&!rowReadOnly;
 if(write&&!canEdit){if(root.readOnly||prefs.readOnly)throw new Error(phrase('Local preferences are read-only.'));throw new Error(phrase('This query is read-only.'));}
 return {row,canEdit};
}
function project({row,canEdit}){const value=tags(row.tags);return {tags:copy(value),revision:revision(value),canEdit};}

/** Local tags only. The 50-tag and 128-character limits are local adaptations. */
export const queryTags={
 get(id){return copy(project(query(store.get(),id)));},
 set(id,value,{revision:expectedRevision}={}){
  let saved;store.update(data=>{const target=query(data,id,{write:true}),current=tags(target.row.tags),currentRevision=revision(current);if(expectedRevision!==undefined&&(typeof expectedRevision!=='string'||expectedRevision!==currentRevision))throw new Error(phrase('This query tags list changed in another tab. Cancel and reopen it before saving.'));target.row.tags=tagDraft(value);saved=project(target);});return copy(saved);
 }
};
