import {phrase} from '../src/core/i18n.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import * as parameters from '../src/services/query-parameters.js';

async function moduleAt(path,deps){
 const context=vm.createContext({console,structuredClone,setTimeout,clearTimeout,AbortController,TextEncoder,crypto:globalThis.crypto});
 const mod=new vm.SourceTextModule(await readFile(new URL(path,import.meta.url),'utf8'),{context});
 await mod.link(async name=>{const values=deps[name]??(name.endsWith('core/i18n.js')?{phrase}:undefined);assert.ok(values,name);const child=new vm.SyntheticModule(Object.keys(values),function(){for(const[k,v]of Object.entries(values))this.setExport(k,v);},{context});await child.link(()=>{});return child;});
 await mod.evaluate();return mod.namespace;
}
const contextA={catalog:'proof_a',schema:'alpha'},contextB={catalog:'proof_b',schema:'beta'};
const copy=value=>JSON.parse(JSON.stringify(value));
async function fixture(mutate){
 let identity={tenantId:'t',workspaceId:'w',subjectId:'u'};
 let row={id:'q',name:'q',type:'Query',parameters:[],visualizations:[],remote:{queryId:'q',version:'1',etag:'"1"',context:contextA}};
 const resources={get:()=>copy(row),adoptRemote:next=>{row={...row,...copy(next)};}};
 const {editorRemote}=await moduleAt('../src/services/editor-remote.js',{
  '../core/session-info.js':{sessionInfo:{get:()=>identity,defaults:()=>({defaultCatalog:'workspace'})}},
  '../real/api.js':{request:async()=>{throw Error('unexpected read');},mutate,pagePath:x=>x,segment:x=>x},
  '../real/run-errors.js':{runFailureText:()=>''},'./resources.js':{resources},'./people.js':{loadPeople:async()=>{},personLabel:()=> 'u'},
  './workspace-api.js':{workspaceApi:{}},'../core/default-names.js':{defaultQueryName:()=>'New query',renameFirstFree:async()=>null},'./activity-api.js':{activityApi:{record:async()=>{}}},'./session-compute.js':{sessionCompute:{poolId:()=>null}},
  '../core/store.js':{uid:()=> 'p'},'./query-parameters.js':parameters,
 });
 return {resources,editorRemote,changeSession:()=>{identity={...identity,subjectId:'other'};}};
}

test('save SQL declaration saves version/context without running DDL; adoption restores server namespace',async()=>{
 const calls=[],sql='CREATE FUNCTION proof_b.beta.f(v STRING) RETURNS STRING RETURN v';
 const {resources,editorRemote}=await fixture(async(path,body)=>{calls.push({path,body:copy(body)});return {body:{ref:{id:'q',version:'2'},sql,context:contextB,visualizations:[]},etag:'"2"'};});
 editorRemote.setContext('q',contextB);
 const saved=await editorRemote.save('q',sql,{parameters:[],visualizations:[]});
 assert.equal(saved?.ref.version,'2');assert.equal(calls.length,1);assert.equal(calls[0].path,'/v1/queries/q/versions');assert.deepEqual(calls[0].body.context,contextB);assert.equal(resources.get().remote.contextDirty,false);
 editorRemote.setContext('q',contextA);
 editorRemote.adopt('q',{ref:{id:'q',version:'3'},sql,context:contextB},'"3"');
 assert.deepEqual(resources.get().remote.context,contextB);assert.equal(resources.get().remote.contextDirty,false);
 editorRemote.adopt('q',{ref:{id:'q',version:'4'},sql},'"4"');
 assert.deepEqual(resources.get().remote.context,{catalog:'workspace',schema:'default'},'Legada version uses read fallback without inheriting the current choice');
 let release,ready;const started=new Promise(r=>ready=r),gate=new Promise(r=>release=r);
 const other=await fixture(async()=>{ready();await gate;return {body:{ref:{id:'q',version:'2'},sql,context:contextB},etag:'"2"'};});
 const pending=other.editorRemote.save('q',sql,{parameters:[],visualizations:[]});await started;other.changeSession();release();
 await assert.rejects(pending,/session changed/);assert.equal(other.resources.get().remote.version,'1');assert.deepEqual(other.resources.get().remote.context,contextA);
});

test('restare adopts context with the text and refuses to delete editions during the answer, including A→B→A',async()=>{
 const {resources,editorRemote}=await fixture(async()=>{throw Error('unexpected save');});
 const session={id:'q',resource:{type:'Query',content:'SELECT 1'}},EU={versions:{items:[{key:'1',version:'1'}]}},patches=[];
 let release,ready;
 const authoring={get:()=>{session.resource.remote=resources.get().remote;return session;},patch:(_id,doc)=>patches.push(doc),cells:()=>[],save(){}};
 const restore=await moduleAt('../src/actions/versions.js',{
  '../services/query-parameters.js':parameters,'../core/store.js':{uid:()=> 'p'},'../core/editor-state.js':{EU},'../shell/render.js':{render(){},renderOverlay(){}},'../ui/toast.js':{toast(){}},
  '../services/authoring.js':{authoring},'../services/resources.js':{resources},'../services/collab-api.js':{collabApi:{restoreQuery:async()=>{ready();return new Promise(r=>release=r);}}},
  '../services/editor-remote.js':{editorRemote},'../services/notebooks-api.js':{notebooksApi:{},notebookRemote:{}},'../services/notebooks-bodies.js':{rowFrom(){}},'../services/people.js':{loadPeople:async()=>{},personLabel:()=> 'u'},'../ui/code-editor.js':{synchronizeResourceModels(){}},
 });
 const response={saved:{ref:{id:'q',version:'2'},sql:'SELECT 2',context:contextB},etag:'"2"'};
 authoring.get();let started=new Promise(r=>ready=r),pending=restore.restoreVersion(session,'1');await started;release(response);await pending;
 assert.deepEqual(resources.get().remote.context,contextB);assert.equal(patches.length,1);assert.equal(patches[0].content,'SELECT 2');
 editorRemote.setContext('q',contextA);authoring.get();started=new Promise(r=>ready=r);pending=restore.restoreVersion(session,'1');await started;
 editorRemote.setContext('q',contextB);editorRemote.setContext('q',contextA);release(response);
 await assert.rejects(pending,/query changed/);assert.deepEqual(resources.get().remote.context,contextA);assert.equal(resources.get().remote.contextDirty,true);assert.equal(patches.length,1);
});
