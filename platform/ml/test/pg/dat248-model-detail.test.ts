// DAT-248 (MLX-11): Details of the registered model. Description of the version (Edit description on the version page) and change of owner
// (Change owner), by the same rules of access of the model: without writing is 404, nonexistent version some, new owner needs to be a workspace person.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {grantMembership} from '@datacube/identity';
import {digest} from '@datacube/contracts-ts';
import {buildWorld,A,WS,human,ctx,refusalOf} from '../../../catalog/test/pg/world.ts';
import {Denied,unwrap} from '@datacube/catalog';
import {createRegisteredModelsService} from '../../src/index.ts';

test('Model detail: version description and owner change',async()=>{
 const w=await buildWorld();try{
  const admin=human('admin',A,['admins']),ana=human('ana'),bob=human('bob'),ml=createRegisteredModelsService({catalog:w.catalog,policy:{versionKey:w.policyKey},cursorKey:w.cursorKey});
  for(const kind of ['catalog','schema'])await w.rule(A,{policyId:'admin-'+kind,subject:{kind:'group',id:'admins'},resource:{kind},operations:['create','read','write','delete','use_catalog','use_schema','create_schema']});
  await w.run(A,async s=>{unwrap(await w.catalog.createCatalog(s,admin,{name:'lab'},'catalog',ctx));unwrap(await w.catalog.createSchema(s,admin,'lab',{name:'ml'},'schema-ml',ctx));});
  await w.rule(A,{policyId:'ana-catalog',subject:{kind:'human',id:'ana'},resource:{kind:'catalog',id:'lab'},operations:['use_catalog']});
  await w.rule(A,{policyId:'ana-schema',subject:{kind:'human',id:'ana'},resource:{kind:'schema',id:'lab.ml'},operations:['read','write','execute','use_schema']});
  await w.run(A,async s=>{for(const [id,groups] of [['ana',[]],['bob',[]]] as const)await grantMembership(s,{actor:admin.principal,requestId:'member-'+id},{workspaceId:WS,subjectId:id,subjectKind:'human',groups:[...groups]});});
  const model=await w.run(A,async s=>unwrap(await ml.create(s,ana,{registry:'catalog',name:'lab.ml.vazao'},'create',ctx)));
  const portable={format:'datacube-portable-model-v1',link:'linear',features:['t'],coefficients:[2],intercept:1};
  const version=await w.run(A,async s=>unwrap(await ml.registerVersion(s,ana,model.ref.id,{portable},1,'version',ctx)));
  assert.equal(version.state,'registered');
  const command=(who:typeof ana,body:never,revision:number,key:string)=>w.run(A,s=>ml.command(s,who,model.ref.id,body,revision,key,ctx));
  // Description of the version: record, appear in the version and list of versions; nonexistent version and non-write receive 404.
  assert.equal(unwrap(await command(ana,{op:'versionDescription',version:1,description:'Treinada com a série de 2025'} as never,2,'desc')).revision,3);
  assert.equal((await w.run(A,async s=>unwrap(await ml.version(s,ana,model.ref.id,1,ctx)))).description,'Treinada com a série de 2025');
  assert.equal((await w.run(A,async s=>unwrap(await ml.get(s,ana,model.ref.id,ctx)))).versions[0]?.description,'Treinada com a série de 2025');
  assert.ok(await command(ana,{op:'versionDescription',version:9,description:'x'} as never,3,'no-version') instanceof Denied);
  assert.ok(await command(bob,{op:'versionDescription',version:1,description:'x'} as never,3,'bob-desc') instanceof Denied);
  assert.equal((await refusalOf(command(ana,{op:'versionDescription',version:1,description:'y'} as never,2,'stale-desc'))).status,409);
  // Owner exchange: person who does not exist in workspace is refused; owner transfers; those who are no longer owner or manager does not switch back.
  assert.equal((await refusalOf(command(ana,{op:'owner',ownerSubjectId:'fantasma'} as never,3,'ghost-owner'))).status,400);
  assert.equal(unwrap(await command(ana,{op:'owner',ownerSubjectId:'bob'} as never,3,'owner')).ownerSubjectId,'bob');
  assert.equal((await w.run(A,async s=>unwrap(await ml.get(s,ana,model.ref.id,ctx)))).model.ownerSubjectId,'bob');
  assert.ok(await command(ana,{op:'owner',ownerSubjectId:'ana'} as never,4,'owner-back') instanceof Denied);
  // Audit: command and, in the owner exchange, who it was and who it became (ids). Payload digest only matches the expected content.
  const audited=async(payload:Record<string,unknown>)=>(await w.run(A,s=>s.query("SELECT 1 FROM fundacao.audit WHERE tenant_id=$1 AND operation='ml.model.command' AND resource_id=$2 AND payload_digest=$3",[A,model.ref.id,digest(payload)]))).rowCount;
  const ownerInput={op:'owner',ownerSubjectId:'bob'},descInput={op:'versionDescription',version:1,description:'Treinada com a série de 2025'};
  assert.equal(await audited({digest:digest({ws:WS,id:model.ref.id,input:ownerInput,expected:3}),op:'set_owner',before:{id:'ana'},after:{id:'bob'}}),1);
  assert.equal(await audited({digest:digest({ws:WS,id:model.ref.id,input:descInput,expected:2}),op:'set_version_description',version:1}),1);
 }finally{await w.close();}
});
