import test from 'node:test';
import assert from 'node:assert/strict';
import {grantMembership,createIdentityService} from '@datacube/identity';
import {TestIdp} from '@datacube/identity/testing';
import {buildApp} from '../../../api/src/index.ts';
import {lockJoinWorkspace} from '../../src/projection.ts';
import { registerRowFilter } from '@datacube/catalog';
import { Denied,unwrap } from '../../src/index.ts';
import { fixtureTypes } from '../../src/fixture.ts';
import { A,B,WS,buildWorld,ctx,datasetIdsOf,human,modeler,principal,str,refusalOf } from './world.ts';

test('pinned interface: four types, pagination, filters and insulation',async()=>{
 const w=await buildWorld();
 try{
  await w.seedDatasets(A);await w.seedTypes(A);await w.project(A);
  await w.rule(A,{policyId:'modeler-interfaces',subject:{kind:'human',id:'modeler'},resource:{kind:'object-interface'},operations:['create']});
  const spec={id:'acervo',displayName:'Acervo',properties:[{column:{name:'code',type:'string',nullable:false},required:true}],links:[{name:'supplier',target:{tenantId:A,workspaceId:WS,kind:'object-type',id:'supplier',version:'v1'},cardinality:'one',required:false}],actions:[]};
  const created=unwrap(await w.run(A,s=>w.ontology.saveInterface(s,modeler(),spec,null,null,'interface-create',ctx)));
  assert.equal(created.ref.version,'v1');assert.deepEqual(unwrap(await w.run(A,s=>w.ontology.saveInterface(s,modeler(),spec,null,null,'interface-create',ctx))),created);
  assert.ok(await w.run(B,s=>w.ontology.getInterface(s,human('modeler',B,['modelers']),'acervo',ctx)) instanceof Denied);
  const requests=fixtureTypes({tenantId:A,workspaceId:WS},datasetIdsOf(A));
  for(const [id,key] of [['customer','customerId'],['supplier','supplierId'],['order','orderId'],['delivery','deliveryId']] as const){
   const request=requests[id];request.interfaceImplementations=[{interface:created.ref,properties:{code:key},links:id==='order'?{supplier:'supplierId'}:{},actions:{}}];
   unwrap(await w.run(A,s=>w.ontology.createTypeVersion(s,modeler(),id,request,1,`implement-${id}`,ctx)));
  }
  const q={interface:created.ref,filters:[{property:'code',operator:'contains',value:str('0')}],orderBy:[{property:'code',direction:'asc'}],limit:3};
  const first=unwrap(await w.run(A,s=>w.ontology.queryInterface(s,modeler(),'acervo',q,ctx)));assert.equal(first.items.length,3);assert.ok(first.nextCursor);
  const next=unwrap(await w.run(A,s=>w.ontology.queryInterface(s,modeler(),'acervo',{...q,cursor:first.nextCursor},ctx)));assert.equal(next.items.length,3);assert.notEqual(next.items[0]!.object.objectId,first.items[0]!.object.objectId);
  // Object Explorer counter: the total of the four types that meet the filter, equal on all pages; the order requested is in and between pages.
  const all=unwrap(await w.run(A,s=>w.ontology.queryInterface(s,modeler(),'acervo',{...q,limit:100},ctx)));
  assert.ok(all.items.length>6);assert.equal(all.matchedCount,all.items.length);assert.equal(first.matchedCount,all.items.length);assert.equal(next.matchedCount,all.items.length);
  const codes=all.items.map(v=>String((v.properties.code as {value:unknown}).value));assert.deepEqual(codes,[...codes].sort((a,b)=>a<b?-1:a>b?1:0));
  assert.deepEqual([...first.items,...next.items].map(v=>v.object.objectId),all.items.slice(0,6).map(v=>v.object.objectId));
  assert.ok(await w.run(A,s=>w.ontology.queryInterface(s,human('outside'),'acervo',q,ctx)) instanceof Denied);
  const links=unwrap(await w.run(A,s=>w.ontology.interfaceLinks(s,modeler(),'acervo','v1','order:PED-1001','supplier',{},ctx)));
  assert.equal(links.items.length,1);assert.equal(links.items[0]!.target.objectId,'supplier:S-01');
  assert.ok(await w.run(A,s=>w.ontology.interfaceLinks(s,human('outside'),'acervo','v1','order:PED-1001','supplier',{},ctx)) instanceof Denied);
  const malformed=structuredClone(requests.order);malformed.interfaceImplementations![0]!.properties={};
  await assert.rejects(w.run(A,s=>w.ontology.createTypeVersion(s,modeler(),'order',malformed,2,'missing-required',ctx)));
  await w.rule(A,{policyId:'limited-interface',subject:{kind:'human',id:'limited'},resource:{kind:'object-interface',id:'acervo'},operations:['read']});
  await w.rule(A,{policyId:'limited-order',subject:{kind:'human',id:'limited'},resource:{kind:'object-type',id:'order'},operations:['read'],allowedColumns:['orderId','status']});
  // The Interface Reference Supplier: the subject reads the type, but the filter hides all its instances.
  const filter=(await w.run(A,s=>registerRowFilter(s,{actor:principal('system-installer',A,'service'),requestId:'limited-supplier'},{column:'supplierId',operator:'in',values:[str('never-present')]}))).digest;
  await w.rule(A,{policyId:'limited-supplier',subject:{kind:'human',id:'limited'},resource:{kind:'object-type',id:'supplier'},operations:['read'],allowedColumns:['supplierId'],rowFilterDigest:filter});
  const limited=unwrap(await w.run(A,s=>w.ontology.queryInterface(s,human('limited'),'acervo',q,ctx)));assert.ok(limited.items.every(v=>v.object.typeId==='order'));
  // The total follows the policy: only the requests he reads, no vendor hidden by the line filter.
  const limitedAll=unwrap(await w.run(A,s=>w.ontology.queryInterface(s,human('limited'),'acervo',{...q,limit:100},ctx)));
  assert.ok(limitedAll.items.length>0);assert.ok(limitedAll.items.every(v=>v.object.typeId==='order'));assert.equal(limitedAll.matchedCount,limitedAll.items.length);assert.equal(limited.matchedCount,limitedAll.items.length);
 }finally{await w.close();}
});


test('interface: free text finds by key and text properties that the subject reads, without accent and without box',async()=>{
 const w=await buildWorld();
 try{
  await w.seedDatasets(A);await w.seedTypes(A);await w.project(A);
  await w.rule(A,{policyId:'modeler-interfaces',subject:{kind:'human',id:'modeler'},resource:{kind:'object-interface'},operations:['create']});
  const spec={id:'cadastro',displayName:'Cadastro',properties:[{column:{name:'code',type:'string',nullable:false},required:true},{column:{name:'label',type:'string',nullable:true},required:false}],links:[],actions:[]};
  const created=unwrap(await w.run(A,s=>w.ontology.saveInterface(s,modeler(),spec,null,null,'cadastro-create',ctx)));
  const requests=fixtureTypes({tenantId:A,workspaceId:WS},datasetIdsOf(A));
  for(const [id,key] of [['customer','customerId'],['supplier','supplierId']] as const){
   const request=requests[id];request.interfaceImplementations=[{interface:created.ref,properties:{code:key,label:'name'},links:{},actions:{}}];
   unwrap(await w.run(A,s=>w.ontology.createTypeVersion(s,modeler(),id,request,1,`cadastro-${id}`,ctx)));
  }
  const ids=async(who:ReturnType<typeof human>,q:string)=>unwrap(await w.run(A,s=>w.ontology.queryInterface(s,who,'cadastro',{interface:created.ref,q,limit:50},ctx))).items.map(v=>v.object.objectId);
  assert.deepEqual(await ids(modeler(),'cliente alfa'),['customer:C-001']);
  assert.deepEqual(await ids(modeler(),'FORNECÉDOR'),['supplier:S-01','supplier:S-02']);
  assert.deepEqual(await ids(modeler(),'s-02'),['supplier:S-02']);
  assert.equal((await ids(modeler(),'   ')).length,6,'space only does not filter');
  assert.deepEqual(await ids(modeler(),'nada disso'),[]);
  // Those who do not read Customer name do not find the customer by name, only by key; the Supplier, who reads in one piece, continues to find.
  await w.rule(A,{policyId:'restrito-interface',subject:{kind:'human',id:'restrito'},resource:{kind:'object-interface',id:'cadastro'},operations:['read']});
  await w.rule(A,{policyId:'restrito-customer',subject:{kind:'human',id:'restrito'},resource:{kind:'object-type',id:'customer'},operations:['read'],allowedColumns:['customerId']});
  await w.rule(A,{policyId:'restrito-supplier',subject:{kind:'human',id:'restrito'},resource:{kind:'object-type',id:'supplier'},operations:['read'],allowedColumns:['supplierId','name']});
  assert.deepEqual(await ids(human('restrito'),'alfa'),[]);
  assert.deepEqual(await ids(human('restrito'),'C-001'),['customer:C-001']);
  assert.deepEqual(await ids(human('restrito'),'fornecedor um'),['supplier:S-01']);
  // The cursor is stuck to the text: one search does not continue another.
  const first=unwrap(await w.run(A,s=>w.ontology.queryInterface(s,modeler(),'cadastro',{interface:created.ref,q:'c',limit:1},ctx)));assert.ok(first.nextCursor);
  assert.equal(first.matchedCount,unwrap(await w.run(A,s=>w.ontology.queryInterface(s,modeler(),'cadastro',{interface:created.ref,q:'c',limit:50},ctx))).items.length);
  assert.equal(unwrap(await w.run(A,s=>w.ontology.queryInterface(s,modeler(),'cadastro',{interface:created.ref,q:'FORNECÉDOR',limit:50},ctx))).matchedCount,2);
  assert.equal(unwrap(await w.run(A,s=>w.ontology.queryInterface(s,modeler(),'cadastro',{interface:created.ref,q:'nada disso',limit:50},ctx))).matchedCount,0);
  await assert.rejects(w.run(A,s=>w.ontology.queryInterface(s,modeler(),'cadastro',{interface:created.ref,q:'f',limit:1,cursor:first.nextCursor},ctx)));
 }finally{await w.close();}
});

test('interface lifecycle: current owner/admin, CAS, preserved versions, RLS and HTTP contract',async()=>{
 const w=await buildWorld(),idp=await TestIdp.start(),policy={versionKey:w.policyKey};
 const api=buildApp({context:{readiness:[],db:w.app,security:{identity:createIdentityService({config:idp.config()}),catalog:w.catalog,ontology:w.ontology,search:w.search,policy}}});
 try{
  await w.rule(A,{policyId:'interface-create',subject:{kind:'human',id:'modeler'},resource:{kind:'object-interface'},operations:['create']});
  const spec={id:'disposable',displayName:'Disposable',properties:[],links:[],actions:[]},o=w.ontology,me=modeler();
  const made=unwrap(await w.run(A,s=>o.saveInterface(s,me,spec,null,null,'create',ctx))),id=made.id;
  for(const who of ['writer','admin'])await w.rule(A,{policyId:'interface-'+who,subject:{kind:'human',id:who},resource:{kind:'object-interface',id},operations:['read','write']});
  await w.run(A,async s=>{for(const subjectId of ['modeler','writer','admin'])await grantMembership(s,{actor:me.principal,requestId:ctx.requestId},{workspaceId:WS,subjectId,subjectKind:'human',groups:subjectId==='admin'?['admin']:[]});});
  async function call(path:string,body?:unknown,who='modeler',headers:Record<string,string>={}){const token=await idp.token({sub:who,tenant:A,workspace:WS,scope:'datacube.read'});return api.inject({method:body?'POST':'GET',url:path,headers:{authorization:`Bearer ${token}`,...(body?{'content-type':'application/json'}:{}),...headers},...(body?{payload:JSON.stringify(body)}:{})});}
  const body={archived:true,expectedRevision:1,expectedLifecycleRevision:1},url='/v1/object-interfaces/'+id+'/lifecycle',headers={'if-match':'"1"','idempotency-key':'archive'};
  assert.equal((await call(url,body,'modeler',{'if-match':'"1"'})).statusCode,400);
  assert.equal((await call(url,body,'writer',headers)).statusCode,403);
  const gone=await call(url,body,'modeler',headers);assert.equal(gone.statusCode,201,gone.body);assert.equal(gone.json().archived,true);assert.equal(gone.json().revision,1);assert.equal(gone.json().lifecycleRevision,2);
  assert.equal((await call('/v1/object-interfaces/'+id+'?version=v1')).statusCode,404);
  assert.equal((await call('/v1/object-interfaces')).json().items.length,0);
  assert.equal((await call('/v1/object-interfaces?archived=true',undefined,'writer')).json().items.length,0);
  assert.equal((await call('/v1/object-interfaces?archived=true')).json().items.length,1);
  assert.ok(await w.run(B,s=>o.getInterface(s,human('modeler',B),id,ctx)) instanceof Denied);
  assert.ok(await w.run(A,s=>o.saveInterface(s,me,spec,null,null,'recreate',ctx)) instanceof Denied);
  assert.ok(await w.run(A,s=>o.saveInterface(s,me,spec,1,id,'version-archived',ctx)) instanceof Denied);
  const restore={archived:false,expectedRevision:1,expectedLifecycleRevision:2};
  const back=await call(url,restore,'admin',{'if-match':'"1"','idempotency-key':'restore'});assert.equal(back.statusCode,201,back.body);assert.equal(back.json().revision,1);assert.equal(back.json().lifecycleRevision,3);
  await w.run(A,s=>grantMembership(s,{actor:me.principal,requestId:ctx.requestId},{workspaceId:WS,subjectId:'admin',subjectKind:'human',groups:[]}));
  assert.equal((await call(url,restore,'admin',{'if-match':'"1"','idempotency-key':'restore'})).statusCode,403);
  assert.equal((await call(url,body,'modeler',headers)).statusCode,409);
  const read=unwrap(await w.run(A,s=>o.getInterface(s,me,id,ctx)));assert.deepEqual(read.properties,made.properties);
  assert.equal((await w.run(A,s=>s.query('SELECT count(*)::int AS n FROM ontologia.object_interface_versions WHERE interface_id=$1',[id]))).rows[0]!.n,1);
  assert.equal((await w.run(B,s=>s.query('SELECT count(*)::int AS n FROM ontologia.object_interface_lifecycle'))).rows[0]!.n,0);
  assert.ok((await w.run(A,s=>s.query("SELECT 1 FROM fundacao.audit WHERE operation='ontology.interface.archived'"))).rows.length);
 }finally{await api.close();await idp.stop();await w.close();}
});

test('archived interface: dependents, old versions, self-link, branch and concurrent admission',async()=>{
 const w=await buildWorld();try{
  await w.seedDatasets(A);await w.seedTypes(A);
  const o=w.ontology,me=modeler();
  await w.rule(A,{policyId:'interfaces-create',subject:{kind:'group',id:'modelers'},resource:{kind:'object-interface'},operations:['create']});
  await w.rule(A,{policyId:'branches-create',subject:{kind:'group',id:'modelers'},resource:{kind:'ontology-branch'},operations:['create']});
  const make=async(id:string,links:any[]=[])=>unwrap(await w.run(A,s=>o.saveInterface(s,me,{id,displayName:id,properties:[],links,actions:[]},null,null,'create-'+id,ctx)));
  const life=(item:any,archived:boolean,key:string)=>w.run(A,s=>o.setInterfaceArchived(s,me,item.id,{archived,expectedRevision:item.revision,expectedLifecycleRevision:item.lifecycleRevision},key,ctx));
  const a=await make('target'),link={name:'target',target:a.ref,cardinality:'one',required:false};
  const b=await make('referrer',[link]);
  const b2=unwrap(await w.run(A,s=>o.saveInterface(s,me,{id:b.id,displayName:b.displayName,properties:[],links:[],actions:[]},1,b.id,'b2',ctx)));
  assert.equal((await refusalOf(life(a,true,'blocked-old-version'))).status,409);
  const bgone=unwrap(await life(b2,true,'b-gone')),agone=unwrap(await life(a,true,'a-gone'));
  assert.ok(await life(bgone,false,'blocked-restore') instanceof Denied);
  const aback=unwrap(await life(agone,false,'a-back'));assert.equal(aback.archived,false);
  assert.equal(unwrap(await life(bgone,false,'b-back')).archived,false);
  const self=await make('self');
  const self2=unwrap(await w.run(A,s=>o.saveInterface(s,me,{id:'self',displayName:'self',properties:[],links:[{...link,target:self.ref}],actions:[]},1,'self','self2',ctx)));
  const sgone=unwrap(await life(self2,true,'self-gone'));assert.equal(unwrap(await life(sgone,false,'self-back')).archived,false);
  const branched=await make('branched'),branch=unwrap(await w.run(A,s=>o.createBranch(s,me,{name:'Old interface draft'},ctx)));
  unwrap(await w.run(A,s=>o.putBranchResource(s,me,branch.ref.id,'interface','branched',{id:'branched',displayName:'Edited',properties:[],links:[],actions:[]},ctx)));
  await w.rule(A,{policyId:'review-branch',subject:{kind:'human',id:'reviewer'},resource:{kind:'ontology-branch',id:branch.ref.id},operations:['read','approve']});
  unwrap(await w.run(A,s=>o.openBranchProposal(s,me,branch.ref.id,{title:'Edit interface'},ctx)));
  assert.equal(unwrap(await w.run(A,s=>o.reviewBranch(s,human('reviewer'),branch.ref.id,{decision:'approve'},ctx))).state,'approved');
  unwrap(await life(branched,true,'branch-archive'));
  const snapshot=async()=>({branch:(await w.run(A,s=>s.query('SELECT revision,state FROM ontologia.ontology_branches WHERE branch_id=$1',[branch.ref.id]))).rows,changes:(await w.run(A,s=>s.query('SELECT draft,base_version FROM ontologia.ontology_branch_changes WHERE branch_id=$1',[branch.ref.id]))).rows});
  const original=await snapshot();
  unwrap(await w.run(A,s=>o.getBranch(s,me,branch.ref.id,ctx)));unwrap(await w.run(A,s=>o.branchDiff(s,me,branch.ref.id,ctx)));
  await refusalOf(w.run(A,s=>o.mergeBranch(s,me,branch.ref.id,ctx)));
  assert.ok(await w.run(A,s=>o.putBranchResource(s,me,branch.ref.id,'interface','branched',{id:'branched',displayName:'again',properties:[],links:[],actions:[]},ctx)) instanceof Denied);
  assert.deepEqual(await snapshot(),original,'refusal does not alter draft or review/approved state');
  assert.ok(await w.run(A,s=>o.getInterface(s,me,'branched',ctx)) instanceof Denied);
  assert.equal((await w.run(A,s=>s.query("SELECT count(*)::int AS n FROM ontologia.object_interface_versions WHERE interface_id='branched'"))).rows[0]!.n,1);
  unwrap(await w.run(A,s=>o.rebaseBranch(s,me,branch.ref.id,{resolutions:[{resourceKind:'interface',resourceId:'branched',choice:'keep-branch'}]},ctx)));
  assert.deepEqual((await snapshot()).changes,original.changes,'rebase does not resurrect archived interface');
  const implemented=await make('implemented'),types=fixtureTypes({tenantId:A,workspaceId:WS},datasetIdsOf(A));
  types.supplier.interfaceImplementations=[{interface:implemented.ref,properties:{},links:{},actions:{}}];
  unwrap(await w.run(A,s=>o.createTypeVersion(s,me,'supplier',types.supplier,1,'implemented',ctx)));
  assert.equal((await refusalOf(life(implemented,true,'used-by-type'))).status,409);
  // Archive wins the lock of workspace; a new implementation awaits and reviled.
  const race=await make('race');let release!:()=>void,ready!:()=>void,attempted!:()=>void;
  const hold=new Promise<void>(r=>release=r),locked=new Promise<void>(r=>ready=r),attempt=new Promise<void>(r=>attempted=r);
  const deleting=w.run(A,async s=>{await lockJoinWorkspace(s,WS);ready();await hold;return unwrap(await o.setInterfaceArchived(s,me,'race',{archived:true,expectedRevision:1,expectedLifecycleRevision:1},'race-gone',ctx));});await locked;
  const request=fixtureTypes({tenantId:A,workspaceId:WS},datasetIdsOf(A)).customer;request.interfaceImplementations=[{interface:race.ref,properties:{},links:{},actions:{}}];
  const creating=w.run(A,s=>o.createTypeVersion({...s,query:(text,values)=>{if(text.includes('pg_advisory_xact_lock'))attempted();return s.query(text,values);}},me,'customer',request,1,'race-implementation',ctx));await attempt;release();await deleting;assert.ok(await creating instanceof Denied);
  assert.ok(await w.run(A,s=>o.getInterface(s,me,'race',ctx)) instanceof Denied);
 }finally{await w.close();}
});

test('search interface: create name index, archive strip, restore returns and those who do not read interfaces do not see',async()=>{
 const w=await buildWorld();try{
  const o=w.ontology,me=modeler();
  await w.rule(A,{policyId:'interfaces-create',subject:{kind:'group',id:'modelers'},resource:{kind:'object-interface'},operations:['create']});
  const made=unwrap(await w.run(A,s=>o.saveInterface(s,me,{id:'item_acervo',displayName:'Item do acervo',description:'Peça catalogada',properties:[],links:[],actions:[]},null,null,'create-item',ctx)));
  const find=(who=me)=>w.run(A,s=>w.search.query(s,who,{q:'acervo'},ctx)).then(page=>page.items.filter(item=>item.kind==='object-interface').map(item=>[item.resource.id,item.title]));
  assert.deepEqual(await find(),[['item_acervo','Item do acervo']]);
  assert.deepEqual(await find(human('ninguem')),[]);
  const gone=unwrap(await w.run(A,s=>o.setInterfaceArchived(s,me,'item_acervo',{archived:true,expectedRevision:made.revision,expectedLifecycleRevision:made.lifecycleRevision},'archive-item',ctx)));
  assert.deepEqual(await find(),[]);
  unwrap(await w.run(A,s=>o.setInterfaceArchived(s,me,'item_acervo',{archived:false,expectedRevision:gone.revision,expectedLifecycleRevision:gone.lifecycleRevision},'restore-item',ctx)));
  assert.deepEqual(await find(),[['item_acervo','Item do acervo']]);
 }finally{await w.close();}
});
