import test from 'node:test';
import assert from 'node:assert/strict';
import {createObjectMetadataService,publishPolicy} from '@datacube/policy';
import {adminContext} from '@datacube/runs/testing';
import {buildWorld,A,B,WS,ctx,identityOf,ordersSchema} from '../../../queries/test/pg/world.ts';
import {discoverOverview} from '../../src/discover.ts';
import {catalogMetadataTarget} from '../../src/metadata-target.ts';
import type {ResourceRef} from '@datacube/contracts-ts';
test('Discover only adds authorized metadata and accompanies real tags/descris without examples',async()=>{
 const w=await buildWorld();try{
  const who=identityOf(A,'ana'),other=identityOf(A,'outsider',{groups:['outsiders']});
  const visible=await w.dataset(A,'visible',ordersSchema),secret=await w.dataset(A,'secret',ordersSchema);
  await w.allow(A,[{id:visible.id,columns:['id','region','amount']}]);
  await w.app.withTenant(A,async s=>{
   for(const group of ['analysts','outsiders'])for(const kind of ['catalog','schema'])await publishPolicy(s,adminContext(A,WS),{workspaceId:WS,policyId:`discover-${group}-${kind}`,subject:{kind:'group',id:group},resource:{kind},operations:['read']});
   await w.catalog.ensureDefaultNamespaces(s,WS,{principal:who.principal,requestId:ctx.requestId});
   for(const [table,datasetId] of [['visible',visible.id],['secret',secret.id]])await w.catalog.registerTable(s,WS,{catalog:'workspace',schema:'default',table:table!,datasetId:datasetId!,createdBy:'ana',now:new Date(),ownershipActor:who.principal,requestId:ctx.requestId});
  });
  await w.runs.testDb.admin.query("UPDATE dados.table_names SET tags=$1::text[],description=$2 WHERE tenant_id=$3 AND workspace_id=$4 AND table_name=$5",[['domain:Finance'],'Real catalog description',A,WS,'visible']);
  await w.runs.testDb.admin.query("UPDATE dados.table_names SET tags=$1::text[],description=$2 WHERE tenant_id=$3 AND workspace_id=$4 AND table_name=$5",[['domain:Secret area'],'private-sentinel',A,WS,'secret']);
  // DAT-248 (GOV-03): The domains are the domains of Manage Discover; the asset enters by the governed tag (key) or by the domain tag with the name.
  await w.runs.testDb.admin.query("INSERT INTO dados.discover_domains(tenant_id,workspace_id,domain_id,name,tag_key,created_by,updated_by) VALUES($1,$2,'dom-fin','Finance','Finance','ana','ana'),($1,$2,'dom-ops','Operations','Operations','ana','ana')",[A,WS]);
  const metadata=createObjectMetadataService({versionKey:w.policyKey},catalogMetadataTarget);
  const read=(identity=who,tenant=A)=>w.app.withTenant(tenant,s=>discoverOverview(w.catalog,s,identity,ctx,async(resource:ResourceRef,legacy:string[])=>(await metadata.get<{tags:Array<{key:string;value?:string}>}>(s,identity,'tags','dataset',resource.id,{tags:legacy.map(key=>({key}))},ctx,resource.workspaceId)).tags));
  const result=await read();assert.equal(result.assets.length,1);assert.equal(result.assets[0]!.name,'visible');assert.equal(result.assets[0]!.description,'Real catalog description');assert.deepEqual(result.domains.map(d=>[d.name,d.assetCount,d.source]),[['Finance',1,'domain'],['Operations',0,'domain']]);assert.deepEqual(result.assets[0]!.domains,['dom-fin']);assert.ok(!JSON.stringify(result).includes('Secret area'));assert.ok(!JSON.stringify(result).includes('private-sentinel'));
  const outside=await read(other);assert.deepEqual(outside.assets,[]);assert.deepEqual(outside.domains.map(d=>d.assetCount),[0,0]);assert.deepEqual(await read(identityOf(B,'ana'),B),{assets:[],domains:[]});assert.deepEqual(await read(identityOf(A,'ana',{workspaceId:'another-workspace'})),{assets:[],domains:[]});
  await w.runs.testDb.admin.query('UPDATE dados.table_names SET tags=$1::text[] WHERE tenant_id=$2 AND workspace_id=$3 AND table_name=$4',[[],A,WS,'visible']);
  const refreshed=await read();assert.deepEqual(refreshed.domains.map(d=>d.assetCount),[0,0],'no tag the asset does not enter any domain');assert.deepEqual(refreshed.assets[0]!.domains,[]);
  await w.runs.testDb.admin.query("UPDATE fundacao.object_metadata SET value=$1::jsonb,revision=revision+1 WHERE tenant_id=$2 AND workspace_id=$3 AND resource_kind='dataset' AND resource_id=$4 AND section='tags'",[JSON.stringify({tags:[{key:'domain',value:'Operations'}]}),A,WS,visible.id]);
  assert.deepEqual((await read()).domains.map(d=>[d.name,d.assetCount]),[['Finance',0],['Operations',1]],'domain comes from canonical value, not the projection of keys');
  await w.runs.testDb.admin.query("UPDATE fundacao.object_metadata SET value=$1::jsonb,revision=revision+1 WHERE tenant_id=$2 AND workspace_id=$3 AND resource_kind='dataset' AND resource_id=$4 AND section='tags'",[JSON.stringify({tags:[{key:'Finance'}]}),A,WS,visible.id]);
  assert.deepEqual((await read()).domains.map(d=>[d.name,d.assetCount]),[['Finance',1],['Operations',0]],'the domain\'s governed tag also puts the asset in it');
 }finally{await w.close();}
});
