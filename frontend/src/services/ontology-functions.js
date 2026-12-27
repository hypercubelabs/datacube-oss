// DAT-125: API status only, without localStorage, Git or prototype data.
import {phrase} from '../core/i18n.js';
import {request, mutate, change, segment} from '../real/api.js';
const path=id=>`/v1/ontology-functions/${segment(id)}`;
const etag=revision=>`"${revision}"`;
export const functionApi={
 list:signal=>request('/v1/ontology-functions',{signal}).then(r=>r.body),
 get:(id,signal)=>request(path(id),{signal}).then(r=>r.body),
 versions:(id,signal)=>request(path(id)+'/versions',{signal}).then(r=>r.body.items),
 insights:(id,signal)=>request(path(id)+'/insights',{signal}).then(r=>r.body),
 draft:(id,signal)=>request(path(id)+'/draft',{signal}).then(r=>r.body),
 create:body=>mutate('/v1/ontology-functions',body).then(r=>r.body),
 save:(id,draft,revision)=>change(path(id)+'/draft',{method:'PUT',body:draft,etag:etag(revision)}).then(r=>r.body),
 publish:(id,draft,version,revision)=>mutate(path(id)+'/versions',{version,...draft},{etag:etag(revision)}).then(r=>r.body),
 execute:(id,draft,args,revision)=>change(path(id)+'/executions',{body:{mode:'test',draft,arguments:args},etag:etag(revision)}).then(r=>r.body),
 execution:(id,signal)=>request('/v1/ontology-function-executions/'+segment(id),{signal}).then(r=>r.body),
 lifecycle:(id,status,revision)=>change(path(id),{method:'PATCH',body:{status},etag:etag(revision)}).then(r=>r.body),
 runtimes:signal=>request('/v1/runtimes',{signal}).then(r=>r.body.items),
};
export const functionsState={status:'idle',items:[],summaries:{},q:'',id:null,fn:null,versions:[],insights:null,draft:null,draftRevision:null,canEdit:false,dirty:false,conflicted:false,busy:false,error:'',preview:null,args:{},objects:{},runtimes:[]};
export const freshFunctionDraft=(language,apiName,runtime)=>({runtime,entrypoint:apiName,source:language==='python'?`def ${apiName}():\n    return 0\n`:`export function ${apiName}(): number {\n  return 0;\n}\n`,parameters:[],output:{type:'integer'},configuration:{timeoutSeconds:30,memoryMiB:256}});
export const functionHref=(id,tab='overview')=>`#/ontology?view=function&f=${encodeURIComponent(id)}&tab=${tab}`;
export const functionTypeLabel=t=>t?.objectType?`${t.objectType}${t.type==='objectList'?'[]':''}`:t?.type==='list'?`${t.itemType}[]`:t?.type||'—';
export function markFunctionDirty(){functionsState.dirty=true;const s=document.querySelector('[data-function-save-status]');if(s)s.textContent=phrase('Unsaved changes');}
