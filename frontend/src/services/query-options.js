import {phrase} from '../core/i18n.js';
import {store} from '../core/store.js';
import {sqlEditorEntry} from './sql-editor-entry.js';
import {editorPreferences} from './editor-preferences.js';

const optionKeys=['runAllStatements','limit1000','lineNumbers','parametersPanel','topNavigation'];
const deniedWrite=value=>{for(const key of ['readOnly','readonly','canEdit'])if(Object.hasOwn(value,key)&&typeof value[key]!=='boolean')throw new Error(phrase('Unsupported local edit permissions.'));if(value.permissions?.canEdit!==undefined&&typeof value.permissions.canEdit!=='boolean')throw new Error(phrase('Unsupported local edit permissions.'));return value.readOnly===true||value.readonly===true||value.canEdit===false||value.permissions?.canEdit===false;};
const plain=value=>!!value&&typeof value==='object'&&!Array.isArray(value);
function query(data,id){
 if(store.error())throw new Error(phrase('Local data could not be read. Existing data was preserved.'));
 if(!Array.isArray(data.resources))throw new Error(phrase('Query metadata has an unsupported format.'));
 const rows=data.resources.filter(row=>row?.id===id);
 if(rows.length!==1||rows[0].type!=='Query'||sqlEditorEntry.select({id}).status!=='ready')throw new Error(phrase('This query is unavailable.'));
 const row=rows[0];
 if(row.queryOptions!==undefined&&!plain(row.queryOptions))throw new Error(phrase('Query options have an unsupported format.'));
 for(const key of optionKeys)if(row.queryOptions?.[key]!==undefined&&typeof row.queryOptions[key]!=='boolean')throw new Error(phrase('Query options have an unsupported format.'));
 return row;
}
function values(row){return {runAllStatements:row.queryOptions?.runAllStatements??true,limit1000:row.queryOptions?.limit1000??editorPreferences.get().defaultLimit1000,lineNumbers:row.queryOptions?.lineNumbers??true,parametersPanel:row.queryOptions?.parametersPanel??true,topNavigation:row.queryOptions?.topNavigation??true};}
export const queryOptions={
 get(id){return values(query(store.get(),id));},
 set(id,key,value){
  if(!optionKeys.includes(key)||typeof value!=='boolean')throw new Error(phrase('Choose a valid query option.'));
  let saved;store.update(data=>{
   const row=query(data,id),index=new Map(data.resources.map(r=>[r.id,r]));let current=row;const seen=new Set();
   if(deniedWrite(data)||deniedWrite(data.preferences||{}))throw new Error(phrase('Local preferences are read-only.'));
   while(current&&!seen.has(current.id)){seen.add(current.id);if(deniedWrite(current)||current===row&&current.protected===true)throw new Error(phrase('This query is read-only.'));current=index.get(current.folder);}
   row.queryOptions={...row.queryOptions,[key]:value};saved=values(row);
  });
  return structuredClone(saved);
 }
};
