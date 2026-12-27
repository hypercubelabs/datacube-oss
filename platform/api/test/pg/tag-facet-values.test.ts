import test from 'node:test';
import assert from 'node:assert/strict';
import {digest} from '@datacube/contracts-ts';
import {unwrap} from '@datacube/catalog';
import {publishPolicy} from '@datacube/policy';
import {identityOf} from '@datacube/runs/pg-world';
import {adminContext} from '@datacube/runs/testing';
import {dat100World,A,B,WS} from './dat100-world.ts';

test('self-complete values: find value101 and filter coluna/tenant/defini governed',async()=>{
 const prior=process.env.DATACUBE_DEFAULT_WORKSPACE;process.env.DATACUBE_DEFAULT_WORKSPACE=WS;
 const w=await dat100World();
 try{
  assert.equal((await w.call('POST','/v1/catalogs',{name:'facet'})).statusCode,201);
  assert.equal((await w.call('POST','/v1/catalogs/facet/schemas',{name:'data'})).statusCode,201);
  const created=await w.call('POST','/v1/assets',{kind:'dataset',name:'Tag facet proof',parent:null,classification:'internal'});assert.equal(created.statusCode,201,created.body);
  const id=created.json().ref.id,columns=Array.from({length:101},(_,n)=>({name:'c'+String(n).padStart(3,'0'),type:'integer' as const,nullable:false}));
  const who=identityOf(A,'ana',{groups:[]});
  unwrap(await w.app.withTenant(A,s=>w.catalog.commitSnapshot(s,who,{commit:{dataset:{tenantId:A,workspaceId:WS,kind:'dataset',id,version:'r1'},expectedSnapshotId:null,newSnapshotId:'facet-values',metadataDigest:digest('meta'),runId:'facet-import',attemptId:'a1',fencingToken:1,idempotencyKey:'facet-import',validatedOutputDigest:digest('output')},schema:{schemaVersion:'v1',columns},format:'iceberg',physicalBinding:{tenantId:A,workspaceId:WS,kind:'iceberg-binding',id:'facet-binding',version:'1'}},{requestId:'facet'})));
  await w.app.withTenant(A,s=>w.catalog.registerTable(s,WS,{catalog:'facet',schema:'data',table:'proof',datasetId:id,createdBy:'ana',now:new Date()}));
  // Metadata of 101 real columns in the disposable database; evaluator and port of Catalog are not replaced.
  await w.db.admin.query(`INSERT INTO fundacao.object_metadata(tenant_id,workspace_id,resource_kind,resource_id,section,value,revision,updated_by)
   SELECT $1,$2,'column',$3||'#c'||lpad(n::text,3,'0'),'tags',jsonb_build_object('tags',jsonb_build_array(jsonb_build_object('key','facet_key','value',CASE WHEN n=100 THEN 'v100%_late,finance' ELSE 'v'||lpad(n::text,3,'0') END))),1,'ana' FROM generate_series(0,100) n`,[A,WS,id]);
  await w.db.admin.query(`UPDATE fundacao.object_metadata SET value=jsonb_build_object('tags',(value->'tags')||'[ {"key":"facet_key_neighbor","value":"neighborOnly"},{"key":"facet_key_novalue"} ]'::jsonb) WHERE tenant_id=$1 AND workspace_id=$2 AND resource_kind='column' AND resource_id=$3`,[A,WS,id+'#c000']);
  await w.app.withTenant(A,s=>publishPolicy(s,adminContext(A,WS),{workspaceId:WS,policyId:'facet-bob-column',subject:{kind:'human',id:'bob'},resource:{kind:'dataset',id},operations:['read'],allowedColumns:['c000']}));
  const get=(q:string,sub='ana',tenant=A)=>w.call('GET','/v1/tags/keys?'+q,undefined,sub,{},tenant);
  let response=await get('prefix=facet_key');assert.equal(response.statusCode,200,response.body);
  assert.equal(response.json().items.find((item:{key:string})=>item.key==='facet_key').values.length,100);
  assert.ok(response.json().items.some((item:{key:string;values:string[]})=>item.key==='facet_key_novalue'&&item.values.length===0));
  response=await get('prefix=facet_key&valuePrefix='+encodeURIComponent('v100%_'));assert.equal(response.statusCode,200,response.body);
  assert.deepEqual(response.json().items,[{key:'facet_key',values:['v100%_late,finance']}]);
  assert.deepEqual((await get('prefix=facet_key&valuePrefix=neighbor')).json().items,[{key:'facet_key_neighbor',values:['neighborOnly']}],'key and value in the same element');
  assert.deepEqual((await get('prefix=facet_key&valuePrefix=%25')).json().items,[],'literal prefix, no wildcard');
  assert.deepEqual((await get('prefix=facet_key&valuePrefix=V100')).json().items,[],'capital sensitive');
  assert.ok(!(await get('prefix=facet_key&valuePrefix=')).json().items.some((item:{key:string})=>item.key==='facet_key_novalue'));
  assert.equal((await w.call('GET','/v1/tags/column/'+encodeURIComponent(id+'#c000'),undefined,'bob')).statusCode,200);
  assert.deepEqual((await get('prefix=facet_key&valuePrefix=v000','bob')).json().items,[{key:'facet_key',values:['v000']}]);
  assert.deepEqual((await get('prefix=facet_key&valuePrefix=v100','bob')).json().items,[],'column refused does not offer the only value');
  assert.deepEqual((await get('prefix=facet_key&valuePrefix=v100','ana',B)).json().items,[]);
  const audit=await w.db.admin.query("SELECT count(*)::int AS n FROM fundacao.audit WHERE tenant_id=$1 AND subject_id='bob' AND operation='metadata.access' AND decision='denied'",[A]);assert.ok(audit.rows[0].n>0);
  const governed=await w.call('POST','/v1/governed-tags',{key:'facet_governed',allowedValues:['a_early','z_late']},'admin');assert.equal(governed.statusCode,201,governed.body);
  assert.deepEqual((await get('prefix=facet_governed&valuePrefix=z_','admin')).json().items,[{key:'facet_governed',values:['z_late']}]);
  assert.deepEqual((await get('prefix=facet_governed&valuePrefix=none','admin')).json().items,[]);
  for(const q of ['prefix=%00','valuePrefix=%00','valuePrefix='+encodeURIComponent('x'.repeat(257))])assert.equal((await get(q)).statusCode,400,q);
 }finally{await w.close();if(prior===undefined)delete process.env.DATACUBE_DEFAULT_WORKSPACE;else process.env.DATACUBE_DEFAULT_WORKSPACE=prior;}
});
