// Integrity proof: Runs the actual action module, regardless of the renderer or
// application. The memory API applies If-Match and represents two tabs.
import {phrase} from '../src/core/i18n.js';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import * as bodies from '../src/services/declarative-pipelines.js';
const principal = {tenantId: 't', workspaceId: 'w', subjectId: 's'};
const source = {id:'proof', name:'proof', sql:'SELECT 1 AS example', columns:[{name:'example',type:'integer',nullable:false}],inputs:[]};
let server = {id:'pipeline-cas-proof',revision:1,definition:bodies.definitionBody({name:'Original',catalog:'workspace',schema:'default',sources:[source]},principal)};
const S = {ui:{route:'jobs-and-pipelines',params:{pipeline:server.id}}};
const calls=[];let accepted=0;
const api = {
 get:async()=>({pipeline:structuredClone(server),etag:`"${server.revision}"`}),
 updates:async()=>({items:[]}),events:async()=>({items:[]}),graph:async()=>({nodes:[]}),
 save:async(id,body,etag)=>{
  calls.push({id,etag});
  if(etag!==`"${server.revision}"`)throw Object.assign(Error('changed'),{status:409});
  accepted++;server={...server,revision:server.revision+1,definition:structuredClone(body)};
  return {pipeline:structuredClone(server),etag:`"${server.revision}"`};
 },
};
const noop=()=>{};
const stubs={
 '../real/api.js':{request:()=>{throw Error('unexpected request');}},
 '../ui/code-editor.js':{mountEditor:noop,disposeResourceEditors:noop},
 '../core/store.js':{S},'../services/url-state.js':{setUrlParams:noop},
 '../shell/render.js':{render:noop},'../core/utils.js':{focus:noop,focusKey:()=>''},
 '../ui/toast.js':{toast:noop},'../services/catalog-api.js':{catalogApi:{}},
 '../services/activity-api.js':{activityApi:{record:async()=>{},favoriteKeys:async()=>new Set()},favoriteKey:(kind,id)=>kind+':'+id},
 '../services/jobs-api.js':{jobsApi:{}},'../services/compute-pools-api.js':{computePools:{}},
 '../services/job-bodies.js':{scheduleText:noop,triggerText:noop},
 './object-permissions.js':{openObjectPermissions:noop},'../pages/pipeline.js':{runBlocked:()=>''},
 '../core/i18n.js':{phrase,t:key=>key},
 '../services/declarative-pipelines.js':{...bodies,declarativePipelines:api,definitionBody:draft=>bodies.definitionBody(draft,principal)},
};
const context=vm.createContext({AbortController,setTimeout,clearTimeout,document:{querySelector:()=>null,documentElement:{dataset:{}}},location:{hash:''}});
const actionUrl=new URL('../src/actions/pipeline.js',import.meta.url);
const module=new vm.SourceTextModule(readFileSync(actionUrl,'utf8'),{context,identifier:actionUrl.href});
await module.link(async specifier=>{
 const exports=stubs[specifier];if(!exports)throw Error('Unstubbed import: '+specifier);
 return new vm.SyntheticModule(Object.keys(exports),function(){for(const [key,value]of Object.entries(exports))this.setExport(key,value);},{context});
});
await module.evaluate();const actions=module.namespace;
await actions.loadPipeline();const u=actions.pipelineState();
if(u.status!=='ready')throw Error('Pipeline did not load: '+u.error);
const baseline=u.baseline;actions.PLI.plField({dataset:{field:'name'},value:'Local edit'});
if(process.argv[2]==='conflict')server={...server,revision:2,definition:{...server.definition,name:'Remote edit'}};
await actions.PL.plSave();
const out={serverName:server.definition.name,serverRevision:server.revision,accepted,calls,draftName:u.draft.name,savedName:u.saved.definition.name,etag:u.etag,dirty:u.dirty,busy:u.busy,error:u.error,baselineBefore:baseline,baselineAfter:u.baseline};
actions.cancelPipeline();process.stdout.write(JSON.stringify(out));
