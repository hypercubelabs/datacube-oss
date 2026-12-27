import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createSearchService } from '@datacube/search';
import { createAppsService } from '@datacube/apps';
import { unwrap } from '../../src/index.ts';
import { searchRevalidators } from '../../../api/src/search-revalidators.ts';
import { buildWorld, A, WS, ctx, human } from './world.ts';
import type { World } from './world.ts';

let w: World;
before(async()=>{
 w=await buildWorld();
 await w.rule(A,{policyId:'admins-query',subject:{kind:'group',id:'admins'},resource:{kind:'query'},operations:['create','read']});
 await w.rule(A,{policyId:'admins-app',subject:{kind:'group',id:'admins'},resource:{kind:'app'},operations:['create','read']});
 await w.rule(A,{policyId:'ana-query',subject:{kind:'human',id:'ana'},resource:{kind:'query'},operations:['read']});
 await w.rule(A,{policyId:'ana-app',subject:{kind:'human',id:'ana'},resource:{kind:'app'},operations:['read']});
});
after(async()=>w.close());

test('real revalidator rehydrates dashboard, writes folder and does not leak item without ACL',async()=>{
 const folder=await w.asset(A,'folder','Financeiro');
 const query=await w.asset(A,'query','Painel de vendas',folder.ref);
 const unsupported=async():Promise<never>=>{throw new Error('not used on empty dashboard');};
 const apps=createAppsService({catalog:w.catalog,queries:{get:unsupported,run:unsupported},ontology:{queryObjects:unsupported,countObjects:unsupported},policy:{versionKey:w.policyKey},now:()=>w.clock.current});
 const admin=human('admin',A,['admins']);
 const dashboard=unwrap(await w.run(A,s=>apps.create(s,admin,{kind:'dashboard',title:'Painel financeiro',widgets:[]},'dashboard-real',ctx,{parentId:folder.ref.id})));
 const operational=unwrap(await w.run(A,s=>apps.create(s,admin,{kind:'operational',title:'Painel operacional',widgets:[{id:'w',title:'não usado',kind:'object_list',query:{type:{tenantId:A,workspaceId:WS,kind:'object-type',id:'x',version:'current'},filters:[],select:['id'],orderBy:[{property:'id',direction:'asc'}],cursor:null,limit:1}}]},'operational-real',ctx,{parentId:folder.ref.id})));
 const search=createSearchService({cursorKey:w.cursorKey,policyVersionKey:w.policyKey,revalidate:searchRevalidators(w.catalog,undefined as never,w.policyKey)});
 const ana=human('ana');
 const page=await w.run(A,s=>search.query(s,ana,{q:'Painel',types:['dashboard']},ctx));
 assert.deepEqual(page.items.map(item=>[item.resource.id,item.kind,item.name]),[[dashboard.application.ref.id,'dashboard','Painel financeiro']]);
 assert.ok(!page.items.some(item=>item.resource.id===operational.application.ref.id));
 // Quiver analysis returns as 'analysis' (opens in Quiver) and Workshop module as 'app' (opens in Workshop), not all as 'app' anymore.
 const analysis=unwrap(await w.run(A,s=>apps.create(s,admin,{kind:'analysis',title:'Estudo trimestral',widgets:[],cards:[]},'analysis-real',ctx,{parentId:folder.ref.id})));
 const studies=await w.run(A,s=>search.query(s,ana,{q:'Estudo'},ctx));
 assert.deepEqual(studies.items.map(item=>[item.resource.id,item.kind]),[[analysis.application.ref.id,'analysis']]);
 const queryPage=await w.run(A,s=>search.query(s,ana,{q:'vendas'},ctx));
 assert.equal(queryPage.items[0]?.resource.id,query.ref.id);
 assert.equal(queryPage.items[0]?.path,null);
 const none=await w.run(A,s=>search.query(s,human('nobody'),{q:'Painel'},ctx));
 assert.deepEqual(none.items,[]);
});
