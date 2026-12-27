import assert from 'node:assert/strict';

// Isolated storage only. No browser/session data or remote service is used.
const memory=new Map();let writes=0,network=0,quota=false;
globalThis.localStorage={getItem:k=>memory.get(k)??null,setItem(k,v){if(quota)throw Error('Quota exceeded');writes++;memory.set(k,String(v));}};
globalThis.window={addEventListener(){},dispatchEvent(){}};globalThis.CustomEvent=class{};globalThis.fetch=()=>{network++;throw Error('Network forbidden');};
const {store,STORAGE_KEY}=await import('../src/core/store.js'),{experiments:e}=await import('../src/services/experiments.js');
const base=store.get();base.unrelated={preserved:'legacy'};
const reset=()=>store.update(d=>{for(const k of Object.keys(d))delete d[k];Object.assign(d,structuredClone(base));});
const row=d=>d.resources.find(row=>row.type==='MLflow experiment'&&row.experimentLocal)||d.experimentsLocal.entries[0];
async function refusal(fn){const before=memory.get(STORAGE_KEY),count=writes;await assert.rejects(async()=>fn());assert.equal(memory.get(STORAGE_KEY),before);assert.equal(writes,count);}
const create=()=>e.create({name:'Contract experiment'}),save=(x,config)=>e.save(x.id,{expectedRevision:x.revision,config:config||e.getCurrent(x.id).config});

const coldWrites=writes;assert.deepEqual(e.snapshot().items,[]);assert.equal(writes,coldWrites);
let x=create(),r=await e.simulate(x.id,{expectedRevision:x.revision,runName:'Synthetic contract',seed:2,steps:3});
assert.equal(r.metrics.passed,6);assert.equal(r.metrics.fixtureScore,.5);assert.equal(r.evaluation.score,.5);assert.equal(r.trace.spans.length,3);assert(r.trace.spans.every(s=>s.durationMs===0));assert.equal(store.get().unrelated,undefined); // Cold create used untouched baseline.
reset();x=create();r=await e.simulate(x.id,{expectedRevision:1,seed:2,steps:3});
store.update(d=>{d.experimentsLocal.safeExtension={privateNote:'omit-me'};const v=row(d);v.safeExtension='omit-me';v.config.safeExtension='omit-me';v.config.tags=[{key:'local',value:'yes',safeExtension:'omit-me'}];v.runs[0].safeExtension='omit-me';v.runs[0].trace.spans[0].safeExtension='omit-me';v.runs[0].params.safeExtension='omit-me';v.runs[0].evaluation.safeExtension='omit-me';});
let v=e.getCurrent(x.id);assert(!JSON.stringify(v).includes('omit-me'));v.config.type='Machine learning';v.config.description='Two\nlines';save(v,v.config);v=e.getCurrent(x.id);assert.equal(v.runs[0].type,'Agents');assert.equal(v.config.description,'Two\nlines');assert.equal(row(store.get()).config.safeExtension,'omit-me');assert.equal(row(store.get()).config.tags[0].safeExtension,'omit-me');assert.equal(store.get().unrelated.preserved,'legacy');
v.runs[0].metrics.passed=100;assert.equal(e.getCurrent(x.id).runs[0].metrics.passed,6);

for(const level of ['root','preferences','namespace','record']){
 reset();x=create();store.update(d=>{const target=level==='root'?d:level==='preferences'?d.preferences:level==='namespace'?d.experimentsLocal:row(d);target.private=true;});
 if(level==='record')assert.equal(e.snapshot().items.length,0);else await refusal(()=>e.snapshot());await refusal(()=>e.getCurrent(x.id));await refusal(()=>e.rename(x.id,{expectedRevision:1,name:'Denied'}));
 reset();x=create();store.update(d=>{const target=level==='root'?d:level==='preferences'?d.preferences:level==='namespace'?d.experimentsLocal:row(d);target.readOnly=true;});
 assert.equal(e.getCurrent(x.id).canEdit,false);assert.equal(e.getCurrent(x.id).canRun,false);await refusal(()=>save(x));await refusal(()=>e.simulate(x.id,{expectedRevision:1}));
}
reset();x=create();store.update(d=>{row(d).canRun=false;});assert.equal(e.getCurrent(x.id).canEdit,true);await refusal(()=>e.simulate(x.id,{expectedRevision:1}));save(x);
for(const change of [d=>row(d).owner='Another identity',d=>d.experimentsLocal.owner='Another identity',d=>row(d).creator='Another identity',d=>row(d).local=false,d=>row(d).canView='true']){reset();x=create();store.update(change);await refusal(()=>e.getCurrent(x.id));}
reset();x=create();store.update(d=>{row(d).permissions=[{canView:false}];});assert.equal(e.getCurrent(x.id).canEdit,true);

reset();x=create();let pending=e.simulate(x.id,{expectedRevision:1,seed:1,steps:2});e.rename(x.id,{expectedRevision:1,name:'New revision'});await refusal(()=>pending);assert.equal(e.getCurrent(x.id).runs.length,0);
reset();x=create();pending=e.simulate(x.id,{expectedRevision:1});store.update(d=>{row(d).canRun=false;});await refusal(()=>pending);
reset();x=create();const controller=new AbortController();pending=e.simulate(x.id,{expectedRevision:1},{signal:controller.signal});controller.abort();await refusal(()=>pending);
reset();x=create();const input={expectedRevision:1,seed:2,steps:3};pending=e.simulate(x.id,input);input.seed=9;r=await pending;assert.equal(r.params.seed,2);

const corruptions=[
 d=>row(d).runs[0].metrics.fixtureScore=.9,
 d=>row(d).runs[0].evaluation.passed=0,
 d=>row(d).runs[0].trace.spans[0].durationMs=7,
 d=>row(d).runs[0].revision=1,
 d=>row(d).runs[0].params.seed=NaN,
 d=>row(d).runs[0].trace.id=row(d).runs[0].id,
 d=>row(d).runs[0].at='2099-01-01T00:00:00.000Z',
 d=>row(d).id='foreign-untyped-id'
];
for(const corrupt of corruptions){reset();x=create();await e.simulate(x.id,{expectedRevision:1});store.update(corrupt);await refusal(()=>e.getCurrent(x.id));await refusal(()=>e.rename(x.id,{expectedRevision:2,name:'Never saved'}));}
reset();x=create();store.update(d=>{row(d).private=true;row(d).config=null;row(d).runs=[{secret:'not readable'}];});assert.deepEqual(e.snapshot().items,[]);await refusal(()=>e.getCurrent(x.id));

reset();x=create();let getterCalls=0;const bad={type:'Agents',description:'',tags:[]};Object.defineProperty(bad,'type',{enumerable:true,get(){getterCalls++;return 'Agents';}});await refusal(()=>e.save(x.id,{expectedRevision:1,config:bad}));assert.equal(getterCalls,0);
await refusal(()=>e.create({name:'No credentials',apiKey:'secret'}));await refusal(()=>e.save(x.id,{expectedRevision:1,config:{type:'Agents',description:'',tags:new Array(1)}}));
const cyclic={type:'Agents',description:'',tags:[]};cyclic.tags.push(cyclic);await refusal(()=>e.save(x.id,{expectedRevision:1,config:cyclic}));
await refusal(()=>e.simulate(x.id,{expectedRevision:1,seed:Infinity,steps:1}));await refusal(()=>e.save(x.id,{expectedRevision:1,config:JSON.parse('{"type":"Agents","description":"","tags":[],"__proto__":{}}')}));

reset();x=create();e.remove(x.id,{expectedRevision:1});const replacement=e.create({name:'Contract experiment'});await refusal(()=>e.restore(x.id,{expectedRevision:2}));e.remove(replacement.id,{expectedRevision:1});e.restore(x.id,{expectedRevision:2});assert.equal(e.getCurrent(x.id).revision,3);
reset();x=create();r=await e.simulate(x.id,{expectedRevision:1});store.update(d=>{const q=row(d);q.runs=Array.from({length:50},(_,i)=>({...structuredClone(r),id:'run_'+crypto.randomUUID(),revision:i+2,trace:{...structuredClone(r.trace),id:'trace_'+crypto.randomUUID()},evaluation:{...structuredClone(r.evaluation),id:'evaluation_'+crypto.randomUUID()}}));q.revision=51;});assert.equal(e.getCurrent(x.id).runs.length,50);await refusal(()=>e.simulate(x.id,{expectedRevision:51}));
reset();x=create();store.update(d=>{const q=row(d);q.padding='';const bytes=new TextEncoder().encode(JSON.stringify(q)).length;q.padding='x'.repeat(e.reference().limits.recordBytes-bytes-50);});v=e.getCurrent(x.id);v.config.description='x'.repeat(4000);await refusal(()=>save(v,v.config));
reset();x=create();store.update(d=>{const n=d.experimentsLocal;n.padding='';const bytes=new TextEncoder().encode(JSON.stringify(n)).length;n.padding='x'.repeat(e.reference().limits.namespaceBytes-bytes-50);});await refusal(()=>e.create({name:'Exceeds namespace'}));
reset();x=create();const before=store.get();quota=true;assert.throws(()=>e.rename(x.id,{expectedRevision:1,name:'Quota failure'}));quota=false;assert.deepEqual(store.get(),before);
assert.equal(network,0);
console.log('Experiments critical contract passed: privacy/identity, DTO/extensions, causal fixed receipts, atomic limits/revisions/Trash, abort/revocation, quota and zero network.');
