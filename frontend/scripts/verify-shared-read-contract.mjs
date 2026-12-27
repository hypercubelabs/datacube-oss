import assert from 'node:assert/strict';
const sentinel='private-payload-sentinel';
let serialized=JSON.stringify({version:1,resources:[{id:'visible',name:'Visible notebook',type:'Notebook',folder:'folder-drafts',content:sentinel,opaque:{kept:true}},{id:'private-folder',name:'Private parent',type:'Folder',folder:'Home',private:true},{id:'hidden-child',name:sentinel,type:'File',folder:'private-folder'}],preferences:{theme:'dark',groups:{}},recents:['visible','hidden-child'].map(id=>({id,at:'2026-10-15T12:00:00Z'})),favorites:['visible','hidden-child'],extension:{kept:true}});
globalThis.localStorage={getItem:()=>serialized,setItem:(_,value)=>{serialized=value;}};
globalThis.window={addEventListener(){},dispatchEvent(){}};
const {store}=await import('../src/core/store.js');
const {homeService}=await import('../src/services/home.js');
const {searchService}=await import('../src/services/search.js');
const {recents}=await import('../src/services/recents.js');
const baseline=store.get();
async function projections(){return {home:await homeService.list('Suggested'),favorites:await homeService.list('Favorites'),search:await searchService.list({limit:10000}),recentSearch:await searchService.list({recent:true,limit:10000}),recents:recents.list()};}
const before=serialized,visible=await projections();
assert.ok(visible.home.some(row=>row.id==='visible'&&row.href==='#/editor?id=visible'));
assert.ok(visible.search.some(row=>row.id==='visible'));
assert.ok(visible.recents.some(row=>row.resource.id==='visible'));
assert.equal(JSON.stringify(visible).includes(sentinel),false);
assert.ok(visible.home.every(row=>!Object.hasOwn(row,'content')&&!Object.hasOwn(row,'opaque')));
assert.equal(recents.resolve('hidden-child'),null);assert.equal(recents.fullPath({id:'hidden-child'}),'');
await assert.rejects(recents.getMetadata('hidden-child'),/available/);
assert.equal(serialized,before);
// Each denial is inherited by all shared projections; reads never rewrite unknown data.
for(const mutate of [
 data=>data.private=true,
 data=>data.preferences.permissions={canView:false},
 data=>data.resources.push({id:'Home',type:'Folder',name:'Private home',folder:'workspace-users',visibility:' Restricted '}),
 data=>data.resources[0].private=true,
 data=>data.resources[0].canView='false',
 data=>data.resources[0].folder='missing',
 data=>data.resources.push({id:'folder-drafts',name:'Cycle',type:'Folder',folder:'folder-drafts'}),
 data=>data.resources.push({...data.resources[0]}),
 data=>data.resources.push({id:'Workspace',type:'Folder',name:'Bad root',folder:'Home'})
]){
 store.update(data=>{for(const key of Object.keys(data))delete data[key];Object.assign(data,structuredClone(baseline));mutate(data);});
 const bytes=serialized,result=await projections();
 for(const rows of Object.values(result))assert.ok(rows.every(row=>(row.resource?.id||row.id)!=='visible'));
 assert.equal(recents.resolve('visible'),null);assert.equal(serialized,bytes);
 assert.deepEqual(store.get().extension,{kept:true});assert.deepEqual(store.get().resources[0].opaque,{kept:true});
}
store.update(data=>{for(const key of Object.keys(data))delete data[key];Object.assign(data,structuredClone(baseline));});
// An ancestor revoked while an async metadata read is pending must redact the result.
const pending=recents.getMetadata('visible');store.update(data=>data.resources.push({id:'folder-drafts',type:'Folder',name:'Drafts',folder:'Home',private:true}));
await assert.rejects(pending,/available/);
const deniedBytes=serialized;assert.throws(()=>homeService.feedback('visible','Good'),/unavailable/);assert.equal(serialized,deniedBytes);
assert.throws(()=>homeService.open('visible'),/unavailable/);assert.equal(serialized,deniedBytes);
store.update(data=>Object.assign(data,structuredClone(baseline)));
assert.equal(homeService.open('visible'),'#/editor?id=visible');assert.ok(store.get().recents.some(row=>row.id==='visible'));assert.deepEqual(store.get().resources,baseline.resources);
// A Catalog stored below a private Workspace folder must hide its derived schemas/tables.
store.update(data=>{data.resources.push({id:'localcat',name:'Local catalog',type:'Catalog',folder:'private-folder'});data.tables=[{id:'localcat.main.table',name:'table',catalog:'localcat',schema:'main',columns:[]}];data.recents.push({id:'localcat.main.table',at:'2026-10-15T12:00:00Z'});});
const parentBytes=serialized,parentResult=await projections();assert.equal(recents.resolve('localcat.main.table'),null);assert.ok(parentResult.search.every(row=>!row.id.startsWith('localcat')));assert.equal(serialized,parentBytes);
for(const setup of [
 data=>{data.tables=[{id:'secretcat.secret_schema.table',name:'table',catalog:'secretcat',schema:'secret_schema',private:true,columns:[]}];},
 data=>{data.schemas=[{id:'schema1',name:'main',catalog:'secretcat',private:true}];data.tables=[{id:'secretcat.main.table',name:'table',catalog:'secretcat',schema:'schema1',columns:[]}];}
]){
 store.update(data=>{for(const key of Object.keys(data))delete data[key];Object.assign(data,structuredClone(baseline));setup(data);});
 const bytes=serialized,result=await projections();assert.ok(result.search.every(row=>!row.id.startsWith('secretcat')&&row.id!=='schema1'));assert.equal(serialized,bytes);
}
// Catalog parent denials also hide derived sample suggestions/search/history.
store.update(data=>{for(const key of Object.keys(data))delete data[key];Object.assign(data,structuredClone(baseline));data.catalogs=[{id:'emptycat',name:'emptycat',schemas:['main'],opaque:{kept:true}}];});
const legacySchemaBytes=serialized;assert.ok((await searchService.list({limit:10000})).some(row=>row.id==='emptycat.main'));assert.equal(recents.resolve('emptycat.main').type,'Schema');assert.equal(serialized,legacySchemaBytes);
store.update(data=>{data.catalogs=[{id:'samples',name:'samples',private:true}];data.recents.push({id:'samples.bakehouse.sales_suppliers',at:'2026-10-15T12:00:00Z'});});
const catalogBytes=serialized,catalogResult=await projections();assert.equal(recents.resolve('samples.bakehouse.sales_suppliers'),null);
assert.ok(catalogResult.home.every(row=>row.type!=='Table'));assert.ok(catalogResult.search.every(row=>row.id!=='samples.bakehouse.sales_suppliers'));assert.equal(serialized,catalogBytes);
const abort=new AbortController();abort.abort();await assert.rejects(homeService.list('Suggested',{signal:abort.signal}));await assert.rejects(searchService.list({signal:abort.signal}));await assert.rejects(recents.getMetadata('visible',{signal:abort.signal}));assert.equal(serialized,catalogBytes);
console.log('Shared discovery privacy/read-only contract passed.');
