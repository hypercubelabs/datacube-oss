import {phrase} from '../src/core/i18n.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {LIFECYCLE_TEXT} from '../src/core/resource-lifecycle-strings.js';
import * as engine from '../src/services/visual-prep-engine.js';
const clone=structuredClone;
async function moduleAt(file,deps,globals={}){
 deps={'./dx-dialog.js':{openConfirm(){}},'../core/resource-lifecycle-strings.js':{LIFECYCLE_TEXT},'./resource-lifecycle-menu.js':{openResourceMenu(){}},'../services/activity-api.js':{activityApi:{record(){}}},'../services/people.js':{loadPeople:async()=>{}},'../services/catalog-api.js':{catalogApi:{}},'../services/visual-prep-sources.js':{importSourceFiles:async()=>[],sourcesDocument:()=>null},'../core/i18n.js':{phrase,t:k=>k},'../services/jobs-api.js':{jobsApi:{list:async()=>[]}},'../services/job-bodies.js':{scheduleText:()=>'',triggerText:()=>''},...deps};
 // The engine is pure: it is worth the real one, with the parts that each case changes.
 if(deps['../services/visual-prep-engine.js'])deps['../services/visual-prep-engine.js']={...engine,...deps['../services/visual-prep-engine.js']};
 // DAT-281: The list also reads the bookmarks (pagePath) and Export downloads the file (fetchFile).
 if(deps['../real/api.js'])deps['../real/api.js']={pagePath:(p,c,n)=>`${p}?limit=${n}`+(c?`&cursor=${c}`:''),fetchFile:async()=>({blob:null,filename:''}),...deps['../real/api.js']};
 const context=vm.createContext({structuredClone,console,AbortController,URLSearchParams,setTimeout,clearTimeout,...globals});
 const mod=new vm.SourceTextModule(await readFile(new URL(file,import.meta.url),'utf8'),{context});
 await mod.link(async name=>{assert.ok(deps[name],name);const values=deps[name],child=new vm.SyntheticModule(Object.keys(values),function(){for(const [k,v] of Object.entries(values))this.setExport(k,v);},{context});await child.link(()=>{});return child;});await mod.evaluate();return mod.namespace;
}
const graph={nodes:[{id:'source',type:'source',name:'Source',config:{sample:'local-sample'},position:{x:0,y:0}}],edges:[]};
test('missing output saves editable recipe but loss of access writes the data',async()=>{
 const S={ui:{route:'visual-data-prep',params:{id:'one'}}};let denied=false;
 const document={...graph,nodes:[...graph.nodes,{id:'out',type:'output',name:'Output',config:{destination:'workspace.default.removed'},position:{x:260,y:0}}]};
 const recipe={id:'one',name:'Recipe',revision:1,document,canEdit:true,canRun:true};
 const service={get:async()=>clone(recipe),getCurrent:()=>clone(recipe),readDraft:()=>({signature:'absent:0',value:null}),visit(){},run:async()=>{throw Object.assign(Error(denied?'Denied':'Choose a different output'),denied?{status:404}:{status:409,outputUnavailable:true});}};
 const api=await moduleAt('../src/actions/visual-data-prep.js',{'../core/store.js':{S,store:{get:()=>({preferences:{}})},uid:()=>1},'../services/visual-prep-api.js':{visualDataPrepApi:service},'../services/visual-prep-engine.js':{validateVisualDocument:v=>v,codeAlias:v=>v,codeColumns:()=>({columns:[]}),MULTI_INPUT:{}},'../shell/render.js':{render(){}},'../core/utils.js':{focus(){}},'../ui/toast.js':{toast(){}},'../core/visual-prep-strings.js':{VISUAL_PREP_TEXT:{}},'../services/profile-local.js':{profileLocal:{session:()=>({status:'active'})}}},{window:{addEventListener(){}},document:{addEventListener(){},querySelector:()=>null},location:{hash:''}});
 await api.loadVisualPrep({enter:true});await api.VPA.vpRun();const u=S.ui.visualPrep;
 assert.deepEqual(clone(u.document),document);assert.equal(u.outputUnavailable,true);assert.equal(u.busy,null);
 api.VPA.vpChooseOutput();assert.equal(u.selected,'out');assert.equal(u.nodeDraft.config.destination,'workspace.default.removed');
 denied=true;await api.VPA.vpRun();assert.equal(u.document,null);assert.equal(u.resource,null);
});
test('Stop waits for accepted submission, cancels this ID and does not submit another run; concurrent failure and conclusion are explicit',async()=>{
 let posts=0,cancels=0,mode='cancel',accept,controller=new AbortController();
 const text={cancelUnknown:'Cancellation not confirmed',runFailed:'Failed'};
 const api=await moduleAt('../src/services/visual-prep-api.js',{
  '../real/api.js':{segment:encodeURIComponent,request:async path=>({body:path.endsWith('/runs')?{items:[]}:{id:'one',revision:1,document:graph}}),change:async(_path,options)=>{
   posts++;assert.equal(options.signal,undefined,'Intake response should not be aborted before ID');
   await new Promise(resolve=>accept=resolve);if(mode==='unknown')throw Error('The result is unknown');return {body:{ref:{id:'only-run'},state:'queued'}};
  }},'../core/visual-prep-strings.js':{VISUAL_PREP_TEXT:text},
  './runs-api.js':{FINAL_STATES:['succeeded','canceled'],runsApi:{get:async id=>{assert.equal(id,'only-run');return {run:{ref:{id},state:mode==='finished'?'succeeded':'running'},etag:'"3"'};},cancel:async run=>{cancels++;if(mode==='denied')throw Error('denied');return {run:{...run,state:'canceled'}};}}},
  '../core/session-info.js':{sessionInfo:{get:()=>({})}},
 },{window:{addEventListener(){}},DOMException});
 for(const scenario of ['cancel','finished','denied','unknown']){
  mode=scenario;controller=new AbortController();const running=api.visualDataPrepApi.run('one',{expectedRevision:1,signal:controller.signal});
  controller.abort('user');accept();
  if(mode==='unknown')await assert.rejects(running,/result is unknown/);else if(mode==='denied')await assert.rejects(running,/Cancellation not confirmed/);
  else assert.equal((await running).run.state,mode==='finished'?'succeeded':'canceled');
 }
 assert.equal(posts,4,'a command submission, none generated by Stop');assert.equal(cancels,2,'run already completed does not get cancel');
});
test('Admission repeats only capacity with the same command, respect limit and cancel',async()=>{
 let calls=0,mode='recover',cancel;const commands=[];
 const capacity=()=>Object.assign(Error('busy'),{status:429,details:[{field:'compute.capacity'}]});
 const api=await moduleAt('../src/services/visual-prep-api.js',{
  '../real/api.js':{segment:encodeURIComponent,request:async path=>({body:path.endsWith('/runs')?{items:[]}:{id:'one',revision:1,document:graph}}),change:async(_path,command)=>{
   calls++;commands.push(JSON.stringify({body:command.body,etag:command.etag}));
   if(mode==='budget')throw Object.assign(Error('budget denied'),{status:429,details:[{field:'body.budget.cpuMillis'}]});
   if(mode==='cancel'){cancel.abort('user');throw capacity();}
   if(mode==='capacity'||calls<3)throw capacity();
   return {body:{ref:{id:'run'},state:'succeeded'}};
  }},'../core/visual-prep-strings.js':{VISUAL_PREP_TEXT:{capacity:'Compute is busy',stoppedBeforeRun:'Stopped before acceptance'}},
  './runs-api.js':{runsApi:{},FINAL_STATES:['succeeded']},'../core/session-info.js':{sessionInfo:{get:()=>({})}},
 },{window:{addEventListener(){}},DOMException,setTimeout:fn=>{queueMicrotask(fn);return 1;},clearTimeout(){}});
 await api.visualDataPrepApi.run('one',{expectedRevision:1});assert.equal(calls,3);assert.equal(new Set(commands).size,1);
 mode='budget';calls=0;await assert.rejects(api.visualDataPrepApi.run('one',{expectedRevision:1}),/budget denied/);assert.equal(calls,1);
 mode='capacity';calls=0;await assert.rejects(api.visualDataPrepApi.run('one',{expectedRevision:1}),/Compute is busy/);assert.equal(calls,15);
 mode='cancel';calls=0;cancel=new AbortController();await assert.rejects(api.visualDataPrepApi.run('one',{expectedRevision:1,signal:cancel.signal}),/Stopped before acceptance/);assert.equal(calls,1);
});
test('Save does not miss editing or adopts reply in another recipe; Stop does not release Save in flight',async()=>{
 const S={ui:{route:'visual-data-prep',params:{id:'one'}}};let currentId='one',release;
 const cache=new Map(['one','two'].map(id=>[id,{id,name:id,revision:1,document:clone(graph),canEdit:true,canRun:true}]));
 const service={get:async id=>{currentId=id;return clone(cache.get(id));},getCurrent:id=>clone(cache.get(id)),readDraft:()=>({signature:'absent:0',value:null}),persistDraft:()=>({signature:'absent:0'}),visit(){},save:async(id,{document})=>{await new Promise(r=>release=r);cache.set(id,{...cache.get(id),revision:2,document:clone(document)});}};
 const api=await moduleAt('../src/actions/visual-data-prep.js',{'../core/store.js':{S,store:{get:()=>({preferences:{}})},uid:()=>1},'../services/visual-prep-api.js':{visualDataPrepApi:service},'../services/visual-prep-engine.js':{validateVisualDocument:v=>v,codeAlias:v=>v,codeColumns:()=>({columns:[]}),MULTI_INPUT:{}},'../shell/render.js':{render(){}},'../core/utils.js':{focus(){}},'../ui/toast.js':{toast(){}},'../core/visual-prep-strings.js':{VISUAL_PREP_TEXT:{wait:'Wait'}},'../services/profile-local.js':{profileLocal:{session:()=>({status:'active'})}}},{window:{addEventListener(){}},document:{addEventListener(){},querySelector:()=>null},location:{hash:''}});
 await api.loadVisualPrep({enter:true});const u=S.ui.visualPrep;u.dirty=true;u.document.nodes[0].name='Saved edit';
 const saving=api.VPA.vpSave();assert.equal(u.busy,'save');api.VPA.vpStop();assert.equal(u.busy,'save');
 assert.throws(()=>api.VPA.vpAddNode({dataset:{value:'limit'}}));
 S.ui.params={id:'two'};await api.loadVisualPrep({enter:true});assert.equal(currentId,'two');release();await saving;
 assert.equal(u.id,'two');assert.equal(u.resource.id,'two');assert.equal(u.document.nodes[0].name,'Source');assert.equal(cache.get('one').document.nodes[0].name,'Saved edit');
});
test('Preview reads all authorized pages without local persistence and Save save saves later draft',async()=>{
 let resolveSave;const recipe={id:'one',name:'one',revision:1,document:graph,canEdit:true,canRun:true,owner:'ana'};
 const server={request:async()=>({body:recipe}),change:async(path)=>path.endsWith('/preview')?{body:{ref:{id:'r'},state:'succeeded'}}:await new Promise(r=>resolveSave=()=>r({body:{...recipe,revision:2}})),segment:encodeURIComponent};
 const api=await moduleAt('../src/services/visual-prep-api.js',{'../real/api.js':server,'../core/visual-prep-strings.js':{VISUAL_PREP_TEXT:{}},'./runs-api.js':{FINAL_STATES:['succeeded'],runsApi:{result:async(_id,cursor)=>{const offset=cursor?Number(cursor):0;return {schema:{columns:[{name:'n'}]},rows:Array.from({length:20},(_,i)=>[{type:'integer',value:String(offset+i)}]),nextCursor:offset<80?String(offset+20):null};}}},'../core/session-info.js':{sessionInfo:{get:()=>({subjectId:'ana'})}}},{window:{addEventListener(){}},crypto:{randomUUID:()=>String(Math.random())}});
 const service=api.visualDataPrepApi;await service.get('one').catch(()=>{});
 const preview=await service.preview('one',{document:graph});assert.equal(preview.nodes[0].rowCount,100);assert.equal(preview.nodes[0].rows.at(-1).n,'99');
 const first=service.persistDraft('one',{value:{document:graph},baseline:1,expectedDraft:'absent:0'});
 const saving=service.save('one',{expectedRevision:1,document:graph,expectedDraft:first.signature});
 const later=service.persistDraft('one',{value:{document:{nodes:[],edges:[]}},baseline:1,expectedDraft:first.signature});resolveSave();await saving;
 assert.equal(service.readDraft('one').signature,later.signature);
});


test('History archive/refresh preserves document, pending operator, undo and draft; old response is discarded',async()=>{
 const S={ui:{route:'visual-data-prep',params:{id:'one'}}};let confirm,release,loads=0;
 const receipt={runId:'run-one',at:'2026-11-01T00:00:00Z',status:'succeeded',revision:'v1',historyRevision:1,canArchive:true,archived:false};
 const recipe={id:'one',name:'Recipe',revision:2,document:clone(graph),canEdit:true,canRun:true,receipts:[receipt]};
 const service={get:async()=>{loads++;return clone(recipe);},getCurrent:()=>clone(recipe),readDraft:()=>({signature:'absent:0',value:null}),visit(){},historyLifecycle:async()=>{},history:async()=>({items:[],nextCursor:null}),cacheHistory(){}};
 const api=await moduleAt('../src/actions/visual-data-prep.js',{'./dx-dialog.js':{openConfirm:d=>confirm=d},'../core/store.js':{S,store:{get:()=>({preferences:{}})},uid:()=>1},'../services/visual-prep-api.js':{visualDataPrepApi:service},'../services/visual-prep-engine.js':{validateVisualDocument:v=>v,codeAlias:v=>v,codeColumns:()=>({columns:[]}),MULTI_INPUT:{}},'../shell/render.js':{render(){}},'../core/utils.js':{focus(){}},'../ui/toast.js':{toast(){}},'../core/visual-prep-strings.js':{VISUAL_PREP_TEXT:{historyDeleteText:id=>id,historyRestoreText:id=>id}},'../services/profile-local.js':{profileLocal:{session:()=>({status:'active'})}}},{window:{addEventListener(){}},document:{addEventListener(){},querySelector:()=>null},location:{hash:''}});
 await api.loadVisualPrep({enter:true});const u=S.ui.visualPrep;
 u.document.nodes[0].name='Unsaved';u.selected='source';u.nodeDraft={...clone(u.document.nodes[0]),name:'Pending operator'};u.nodeInput='source';u.nodeConfigDirty=true;u.dirty=true;u.undo=[clone(graph)];u.redo=[clone(graph)];u.draftSignature='in-memory-draft';u.previewResult={nodes:[]};
 const snapshot=()=>clone({document:u.document,nodeDraft:u.nodeDraft,selected:u.selected,nodeInput:u.nodeInput,nodeConfigDirty:u.nodeConfigDirty,dirty:u.dirty,undo:u.undo,redo:u.redo,draftSignature:u.draftSignature,previewResult:u.previewResult});const before=snapshot();
 api.VPA.vpHistoryRunLifecycle({dataset:{id:'run-one'}});assert.ok(confirm);await confirm.run();assert.deepEqual(snapshot(),before);assert.equal(loads,1);assert.equal(u.resource.receipts.length,0);
 service.history=async()=>{await new Promise(r=>release=r);return {items:[receipt],nextCursor:'old-page'};};
 const pending=api.VPA.vpHistoryRefresh();S.ui.route='home';release();await pending;assert.equal(u.resource.receipts.length,0);assert.deepEqual(snapshot(),before);
});
