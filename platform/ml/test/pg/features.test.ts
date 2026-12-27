import test from 'node:test';
import assert from 'node:assert/strict';
import {buildWorld,A,B,WS,human,ctx,refusalOf} from '../../../catalog/test/pg/world.ts';
import {ensureWorkspaceHome,Denied,unwrap} from '@datacube/catalog';
import {isValid} from '@datacube/contracts-ts';
import {createFeaturesService} from '../../src/features.ts';
test('Features: exata/colunas font, private service, CAS/replay and generation change does not follow name',async()=>{
 const w=await buildWorld();try{
  const admin=human('admin',A,['admins']),ana=human('ana'),bob=human('bob'),svc=createFeaturesService({catalog:w.catalog,policy:{versionKey:w.policyKey},cursorKey:w.cursorKey});
  for(const sub of ['ana','bob'])await w.run(A,s=>ensureWorkspaceHome(s,WS,{subjectId:sub,email:sub+'@example.invalid'},{principal:human(sub).principal,requestId:'home'}));
  const ds=await w.asset(A,'dataset','Example source'),name={catalog:'workspace',schema:'default',table:'humidity'};await w.commit(A,ds.ref.id,{expected:null,next:'snapshot1'});
  await w.run(A,async s=>{await w.catalog.ensureDefaultNamespaces(s,WS,{principal:admin.principal,requestId:'namespace'});await w.catalog.registerTable(s,WS,{...name,datasetId:ds.ref.id,createdBy:'admin',now:w.clock.current});});
  const grant=async(cols:string[],expires=false)=>w.rule(A,{policyId:'ana-source',subject:{kind:'human',id:'ana'},resource:{kind:'dataset',id:ds.ref.id},operations:['read'],allowedColumns:cols,...(expires?{expiresAt:new Date(0)}:{})});await grant(['id','region','amount','secret']);
  for(const [kind,id,op] of [['catalog','workspace','use_catalog'],['schema','workspace.default','use_schema']])await w.rule(A,{policyId:'use-'+kind,subject:{kind:'human',id:'ana'},resource:{kind:kind!,id:id!},operations:[op!]});
  const src=await w.run(A,async s=>unwrap(await svc.resolve(s,ana,{table:name},ctx)));assert.ok(isValid('FeatureSource',src));
  const config={kind:'view' as const,source:{tableId:src.tableId,dataset:src.dataset,snapshot:src.snapshot},entities:['id'],features:[{name:'humidity',column:'amount'}]};
  const def=await w.run(A,async s=>unwrap(await svc.create(s,ana,{name:'Humidity',config},'view',ctx)));assert.ok(isValid('FeatureDefinition',def));assert.equal(def.state,'registered');
  assert.equal((await w.run(A,async s=>unwrap(await svc.create(s,ana,{name:'Humidity',config},'view',ctx)))).ref.id,def.ref.id);
  assert.equal((await refusalOf(w.run(A,s=>svc.create(s,ana,{name:'forged',config:{...config,source:{...config.source,dataset:{...src.dataset,tenantId:B}}}},'bad-scope',ctx)))).status,404);
  const body={name:'Humidity service',config:{kind:'service',members:[{definitionId:def.ref.id,revision:1,columns:['humidity']}]}};
  const service=await w.run(A,async s=>unwrap(await svc.create(s,ana,body,'service',ctx)));assert.ok(isValid('FeatureDefinition',service));assert.equal((await w.run(A,async s=>unwrap(await svc.consumers(s,ana,def.ref.id,{},ctx)))).items.length,1);
  assert.ok(await w.run(A,s=>svc.get(s,bob,def.ref.id,ctx)) instanceof Denied);assert.ok(await w.run(B,s=>svc.get(s,human('ana',B),def.ref.id,ctx)) instanceof Denied);assert.ok(await w.run(A,s=>svc.get(s,{...ana,principal:{...ana.principal,workspaceId:'other'}},def.ref.id,ctx)) instanceof Denied);assert.equal((await w.run(B,s=>s.query('SELECT * FROM tess.feature_definitions'))).rowCount,0);
  assert.equal((await refusalOf(w.run(A,s=>svc.command(s,ana,def.ref.id,{op:'replace',config:{kind:'service',members:[{definitionId:def.ref.id,revision:1,columns:['humidity']}]}},1,'cycle',ctx)))).status,400);
  await w.run(A,async s=>unwrap(await svc.command(s,ana,def.ref.id,{op:'update',description:'Updated'},1,'metadata',ctx)));assert.equal((await w.run(A,async s=>unwrap(await svc.get(s,ana,service.ref.id,ctx)))).state,'stale');
  assert.equal((await w.run(A,async s=>unwrap(await svc.command(s,ana,def.ref.id,{op:'update',description:'Updated'},1,'metadata',ctx)))).revision,2);
  assert.equal((await refusalOf(w.run(A,s=>svc.command(s,ana,def.ref.id,{op:'update',description:'Changed'},1,'metadata',ctx)))).status,409);
  // The service leader leaves no placeholder or consumer count.
  await w.run(A,s=>s.query("INSERT INTO fundacao.deletion_ledger(tenant_id,workspace_id,resource_kind,resource_id,reason) VALUES($1,$2,'feature-definition',$3,'administrative')",[A,WS,service.ref.id]));assert.equal((await w.run(A,async s=>unwrap(await svc.consumers(s,ana,def.ref.id,{},ctx)))).items.length,0);
  await grant(['id']);assert.ok(await w.run(A,s=>svc.get(s,ana,def.ref.id,ctx)) instanceof Denied);assert.equal((await w.run(A,s=>svc.list(s,ana,{},ctx))).items.length,0);assert.ok(await w.run(A,s=>svc.create(s,ana,{name:'Humidity',config},'view',ctx)) instanceof Denied);
  await grant(['id','region','amount','secret']);await w.commit(A,ds.ref.id,{expected:'snapshot1',next:'snapshot2'});assert.equal((await w.run(A,async s=>unwrap(await svc.get(s,ana,def.ref.id,ctx)))).state,'stale');
  await w.run(A,async s=>unwrap(await svc.command(s,ana,def.ref.id,{op:'trash'},2,'trash',ctx)));assert.ok(await w.run(A,s=>svc.get(s,ana,def.ref.id,ctx)) instanceof Denied);await w.run(A,async s=>unwrap(await svc.command(s,ana,def.ref.id,{op:'restore'},3,'restore',ctx)));
  const replacement=await w.asset(A,'dataset','New generation');await w.commit(A,replacement.ref.id,{expected:null,next:'new-generation'});await w.run(A,s=>w.catalog.moveTable(s,WS,ds.ref.id,replacement.ref.id,{actor:admin.principal,requestId:'replace-source'}));
  await w.rule(A,{policyId:'read-new',subject:{kind:'human',id:'ana'},resource:{kind:'dataset',id:replacement.ref.id},operations:['read'],allowedColumns:['id','amount']});assert.ok(await w.run(A,s=>svc.get(s,ana,def.ref.id,ctx)) instanceof Denied);assert.equal((await w.run(A,s=>svc.list(s,ana,{},ctx))).items.length,0);
 }finally{await w.close();}
});
// DAT-248 (MLX-07): Sort by Popularity orders by using the source table (injected use port, same source of search); draw follows Relevance;
// without port, 503; value out of list, 400. The cursor guard the order requested.
test('Features: Popularity by the source table, Relevance in the draw',async()=>{
 const w=await buildWorld();try{
  const admin=human('admin',A,['admins']),ana=human('ana');let usage=new Map<string,number>();
  const svc=createFeaturesService({catalog:w.catalog,policy:{versionKey:w.policyKey},cursorKey:w.cursorKey,popularity:async()=>usage}),plain=createFeaturesService({catalog:w.catalog,policy:{versionKey:w.policyKey},cursorKey:w.cursorKey});
  await w.run(A,s=>ensureWorkspaceHome(s,WS,{subjectId:'ana',email:'ana@example.invalid'},{principal:ana.principal,requestId:'home'}));
  await w.run(A,s=>w.catalog.ensureDefaultNamespaces(s,WS,{principal:admin.principal,requestId:'namespace'}));
  for(const [kind,id,op] of [['catalog','workspace','use_catalog'],['schema','workspace.default','use_schema']])await w.rule(A,{policyId:'use-'+kind,subject:{kind:'human',id:'ana'},resource:{kind:kind!,id:id!},operations:[op!]});
  const made:Record<string,{dataset:string;id:string}>={};
  for(const table of ['quiet','busy']){
   const ds=await w.asset(A,'dataset',table+' source');await w.commit(A,ds.ref.id,{expected:null,next:table+'-1'});
   await w.run(A,s=>w.catalog.registerTable(s,WS,{catalog:'workspace',schema:'default',table,datasetId:ds.ref.id,createdBy:'admin',now:w.clock.current}));
   await w.rule(A,{policyId:'ana-'+table,subject:{kind:'human',id:'ana'},resource:{kind:'dataset',id:ds.ref.id},operations:['read'],allowedColumns:['id','amount']});
   const src=await w.run(A,async s=>unwrap(await svc.resolve(s,ana,{table:{catalog:'workspace',schema:'default',table}},ctx)));
   const def=await w.run(A,async s=>unwrap(await svc.create(s,ana,{name:table,config:{kind:'table',source:{tableId:src.tableId,dataset:src.dataset,snapshot:src.snapshot},entities:['id'],features:[{name:'amount',column:'amount'}]}},'create-'+table,ctx)));
   made[table]={dataset:ds.ref.id,id:def.ref.id};
  }
  const names=async(q:object,service=svc)=>(await w.run(A,s=>service.list(s,ana,q,ctx))).items.map(d=>d.name);
  // Relevance: the last one changed (the two are from the year).
  assert.deepEqual(await names({kind:'table'}),['busy','quiet']);
  usage=new Map([[made.quiet!.dataset,7],[made.busy!.dataset,2]]);
  assert.deepEqual(await names({kind:'table',sort:'popularity'}),['quiet','busy'],'more queries in the source table first');
  usage=new Map();
  assert.deepEqual(await names({kind:'table',sort:'popularity'}),['busy','quiet'],'unused, tie follows Relevance');
  assert.equal((await refusalOf(w.run(A,s=>plain.list(s,ana,{kind:'table',sort:'popularity'},ctx)))).status,503);
  assert.equal((await refusalOf(w.run(A,s=>svc.list(s,ana,{kind:'table',sort:'oldest' as never},ctx)))).status,400);
  // The cursor of the page guard the order: to change the order with the same cursor is refused.
  usage=new Map([[made.quiet!.dataset,7]]);
  const first=await w.run(A,s=>svc.list(s,ana,{kind:'table',sort:'popularity',limit:1},ctx));assert.deepEqual(first.items.map(d=>d.name),['quiet']);assert.ok(first.nextCursor);
  assert.deepEqual((await w.run(A,s=>svc.list(s,ana,{kind:'table',sort:'popularity',limit:1,cursor:first.nextCursor!},ctx))).items.map(d=>d.name),['busy']);
  assert.equal((await refusalOf(w.run(A,s=>svc.list(s,ana,{kind:'table',sort:'relevance',limit:1,cursor:first.nextCursor!},ctx)))).status,400);
 }finally{await w.close();}
});
