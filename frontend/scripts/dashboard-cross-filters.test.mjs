import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {crossFilterValues,selectionFromResult,toggledSelection,validCrossSelections} from '../src/services/dashboard-cross-filters.js';
const typed=value=>({type:'string',value});
const query={tenantId:'t',workspaceId:'ws',kind:'query',id:'q',version:'1'};
const source=id=>({id,kind:'table',query,mapping:{columns:['region']},crossFilter:{column:'region',filter:'selected_region'}});
const doc={filters:[{column:'selected_region',type:'string',default:typed('default')}],pages:[{id:'p',widgets:[source('a'),source('b'),{id:'target',kind:'line',query}]},{id:'other',widgets:[]}]};
const data={columns:['region'],types:['string'],typedRows:[[typed('BR')]],expiresAt:'2099-01-01T00:00:00Z'};
test('typed selection replaces only the bind of destinations and clean restores manual value',()=>{
 const manual={selected_region:typed('manual')},a=selectionFromResult(doc,'p','a',0,data);let selections=toggledSelection([],a);
 assert.deepEqual(crossFilterValues(doc,'p',doc.pages[0].widgets[0],manual,selections),manual);
 assert.equal(crossFilterValues(doc,'p',{id:'target'},manual,selections).selected_region.value,'BR');
 const b=selectionFromResult(doc,'p','b',0,{...data,typedRows:[[typed('AR')]]});selections=toggledSelection(selections,b);
 assert.equal(crossFilterValues(doc,'p',source('b'),manual,selections).selected_region.value,'manual');
 assert.equal(crossFilterValues(doc,'p',source('a'),manual,selections).selected_region.value,'AR');
 assert.deepEqual(crossFilterValues(doc,'p',{id:'target'},manual,toggledSelection(selections,b)),manual);
 assert.equal(validCrossSelections(doc,'other',selections).length,0);
 assert.equal(validCrossSelections({...doc,pages:[{id:'p',widgets:[{...source('b'),query:{...query,version:'2'}}]}]},'p',selections).length,0);
});
test('selection preserves exact value and null refusal, type, column and expired result',()=>{
 assert.equal(selectionFromResult(doc,'p','a',0,{...data,typedRows:[[typed("<script>'x")]]}).value.value,"<script>'x");
 for(const bad of [{...data,typedRows:[[{type:'null',value:null}]]},{...data,types:['integer']},{...data,columns:['secret']},{...data,expiresAt:'2020-01-01'},{...data,expiresAt:'invalid'}])assert.throws(()=>selectionFromResult(doc,'p','a',0,bad));
});
test('revalidation of receipt discards selection of another page and removes denied data',async()=>{
 const sourceText=await readFile(new URL('../src/actions/dashboards.js',import.meta.url),'utf8'),start=sourceText.indexOf('async dashboardsCrossSelect(el,event)'),end=sourceText.indexOf('dashboardsCrossClear(el)',start);
 // The handler classifies the failure by the widgetFailure of the module (#367): the clipping takes the real helper together.
 const failureStart=sourceText.indexOf('const widgetFailure='),failureEnd=sourceText.indexOf('function widgetFilters(',failureStart);assert.ok(failureStart>=0&&failureEnd>failureStart);
 let resolve,started,denied=false;const ready=new Promise(r=>started=r),gate=new Promise(r=>resolve=r),w=source('a'),state={status:'ready',data:{...data,runId:'r',readVersion:'draft'},filterSignature:'{}'},d={id:'d',etag:'1',documentDigest:'digest',doc,mode:'draft'},u={queryColumns:{},columnRequests:{},selected:d,activePage:'p',widgetData:{a:state},crossSeq:0,rev:0,crossSelections:[]};let reloads=0;
 const context=vm.createContext({dashboardsState:()=>u,queryColumnKey:()=> 'q',findWidget:()=>w,page:()=>doc.pages.find(p=>p.id===u.activePage),selectionFromResult,toggledSelection,validCrossSelections,sessionInfo:{get:()=>({subjectId:'u'})},current:()=>true,toast(){},cx:{},describe:e=>e.message,runFailureText:()=>'',queryRemoved:()=>false,t:k=>k,reloadCrossTargets:()=>reloads++,dashboardsApi:{refreshWidgetData:async()=>{started();await gate;if(denied)throw Object.assign(Error('denied'),{status:403});return state.data;},open:async()=>({etag:'1',value:{documentDigest:'digest'}})}});
 vm.runInContext(sourceText.slice(failureStart,failureEnd)+'var handler={'+sourceText.slice(start,end)+'};',context);const pending=context.handler.dashboardsCrossSelect({dataset:{id:'a',row:'0'}});await ready;u.activePage='other';resolve();await pending;assert.equal(u.crossSelections.length,0);assert.equal(reloads,0);
 u.activePage='p';denied=true;u.crossSelections=[selectionFromResult(doc,'p','a',0,data)];await context.handler.dashboardsCrossSelect({dataset:{id:'a',row:'0'}});assert.equal(u.crossSelections.length,0);assert.equal(u.widgetData.a.status,'denied');assert.equal(u.widgetData.a.error,'denied');assert.ok(!JSON.stringify(u.widgetData).includes('typedRows'));
});

test('autosave altering digest invalidates all receipts; old save does not change another draft',async()=>{
 const sourceText=await readFile(new URL('../src/actions/dashboards.js',import.meta.url),'utf8'),start=sourceText.indexOf('async function saveDraft()'),end=sourceText.indexOf('function edit(',start);let resolve,loads=0;
 const d={id:'d',mode:'draft',etag:'1',application:{documentDigest:'old'},doc:{title:'D'}},u={selected:d,rev:1,dirty:true,saving:false,pending:new Set(),crossSeq:0,dataEpoch:0,crossSelections:[{source:'a'}],widgetData:{a:{data:{private:'old-result'}}}};
 const context=vm.createContext({structuredClone,queueMicrotask,dashboardsState:()=>u,validDoc:()=>null,sessionInfo:{get:()=>({subjectId:'u'})},current:()=>true,render(){},describe:e=>e.message,loadPageWidgets:()=>loads++,dashboardsApi:{saveDraft:async()=>await new Promise(r=>resolve=r)}});vm.runInContext(sourceText.slice(start,end),context);
 const saving=context.saveDraft();resolve({etag:'2',value:{application:{documentDigest:'new'},documentDigest:'new-layout'}});await saving;assert.equal(loads,1);assert.equal(Object.keys(u.widgetData).length,0);assert.equal(u.crossSelections.length,0);
 u.dirty=true;const late=context.saveDraft();const other={id:'other',mode:'draft',doc:{}};u.selected=other;u.dirty=true;u.saving=false;resolve({etag:'3',value:{application:{documentDigest:'newer'}}});await late;assert.equal(u.dirty,true);assert.equal(u.selected,other);assert.equal(u.saving,false);
});
