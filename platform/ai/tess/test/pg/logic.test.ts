import test from 'node:test';
import assert from 'node:assert/strict';
import type {ResolvedIdentity} from '@datacube/identity';
import type {WithScope} from '@datacube/ai-router';
import {isValid,Refusal,digest} from '@datacube/contracts-ts';
import type {ObjectRecord} from '@datacube/contracts-ts';
import {createLogicService} from '../../src/logic.ts';
import {A,B,WS1,buildWorld} from '../../../../api/test/pg/world.ts';

const ctx={requestId:'logic-domain'};
const identity=(subjectId='ana',tenantId=A):ResolvedIdentity=>({
  principal:{tenantId,workspaceId:WS1,subjectId,subjectKind:'human',groups:[],purpose:'interactive',
    sessionExpiresAt:new Date(Date.now()+3600000).toISOString()},
  delegate:null,token:{jti:null,sid:null,fingerprint:'f'.repeat(64),expiresAt:0},
});
const refuses=(status:number)=>(error:unknown)=>error instanceof Refusal&&error.status===status;

test('Logic: CAS, immutable publication, private owner, RLS and recibo/replay revalidated',async()=>{
  const w=await buildWorld();
  try{
    const ana=identity(),bob=identity('bob');
    const type={tenantId:A,workspaceId:WS1,kind:'object-type',id:'item',version:'v1'};
    const resource={tenantId:A,workspaceId:WS1,kind:'object',id:'item:one',version:'r1'};
    const object:ObjectRecord={object:{resource,typeId:'item',objectId:'item:one',revision:1,
      sourceSnapshot:{resource:{...resource,kind:'dataset',id:'fixture'},snapshotId:'fixture',digest:digest('fixture')}},
      properties:{description:{type:'string',value:'Autorizado'}},state:'fresh',policyVersion:'fixture'};
    let allowed=true,queries=0,hold=false;
    let signal!:()=>void,release!:()=>void;
    const started=new Promise<void>(resolve=>signal=resolve),gate=new Promise<void>(resolve=>release=resolve);
    const service=createLogicService({cursorKey:w.cursorKey,ontology:{
      async getTypeVersion(){return {ref:type,identifierProperty:'description',properties:[],interfaces:[],relations:[],
        policyVersion:digest('fixture'),projection:{source:object.object.sourceSnapshot,strategy:'materialized',watermark:null}};},
      async getObject(){if(!allowed)throw new Refusal(404,'not_found');return object;},
      async queryObjects(){queries++;if(hold){signal();await gate;}if(!allowed)throw new Refusal(404,'not_found');return {items:[object],
        page:{nextCursor:null,filterDigest:digest('fixture'),order:'objectId:asc',expiresAt:new Date(Date.now()+60000).toISOString(),limit:1,partial:false},policyVersion:'fixture'};},
    }});
    const auth:WithScope=fn=>w.app.withTenant(A,s=>fn({session:s,identity:ana}));
    const definition={name:'Privado',inputs:[],blocks:[],output:{blockId:null}};
    const create=()=>w.app.withTenant(A,s=>service.create(s,ana,definition,'logic-create',ctx));
    const created=await create();assert.equal((await create()).ref.id,created.ref.id);
    assert.ok(isValid('LogicFunction',created));
    await assert.rejects(w.app.withTenant(A,s=>service.get(s,bob,created.ref.id,ctx)),refuses(404));
    await assert.rejects(w.app.withTenant(B,s=>service.get(s,identity('ana',B),created.ref.id,ctx)),refuses(404));
    await assert.rejects(w.app.withTenant(A,s=>service.publish(s,ana,created.ref.id,1,'empty-publish',ctx)),refuses(400));
    const configured={...definition,blocks:[{id:'objects',kind:'object-query',objectType:type,select:['description'],filters:[],limit:1}],output:{blockId:'objects'}};
    const saved=await w.app.withTenant(A,s=>service.update(s,ana,created.ref.id,configured,1,'save',ctx));
    assert.equal(saved.revision,2);
    await assert.rejects(w.app.withTenant(A,s=>service.update(s,ana,created.ref.id,configured,1,'save-conflict',ctx)),refuses(409));
    const version=await w.app.withTenant(A,s=>service.publish(s,ana,created.ref.id,2,'publish',ctx));
    assert.ok(isValid('LogicVersion',version));
    assert.equal((await w.app.withTenant(A,s=>service.publish(s,ana,created.ref.id,2,'publish',ctx))).version,1);
    await assert.rejects(w.app.withTenant(A,s=>s.query('UPDATE tess.logic_versions SET definition=$1 WHERE tenant_id=$2',[{},A])));
    const run=await service.run(auth,created.ref.id,{expectedRevision:2,version:'v1',inputs:{}},'run',ctx);
    assert.equal(run.state,'succeeded');assert.ok(isValid('LogicRun',run));assert.ok(queries>0);
    assert.match(run.output!,/Autorizado/);
    assert.equal((await service.run(auth,created.ref.id,{expectedRevision:2,version:'v1',inputs:{}},'run',ctx)).ref.id,run.ref.id);
    assert.equal((await w.app.withTenant(A,s=>s.query('SELECT logic_run_id FROM tess.logic_runs WHERE tenant_id=$1 AND idempotency_key=$2',[A,'run']))).rowCount,1);
    hold=true;
    const pending=service.run(auth,created.ref.id,{expectedRevision:2,inputs:{}},'concurrent-run',ctx);
    await started;
    await assert.rejects(service.run(auth,created.ref.id,{expectedRevision:2,inputs:{}},'concurrent-run',ctx),refuses(409));
    const committed=await w.app.withTenant(A,s=>s.query<{logic_run_id:string}>('SELECT logic_run_id FROM tess.logic_runs WHERE tenant_id=$1 AND idempotency_key=$2 AND state=$3',[A,'concurrent-run','running']));
    assert.equal(committed.rows.length,1);release();assert.equal((await pending).state,'succeeded');hold=false;
    const expiredId=committed.rows[0]!.logic_run_id;
    await w.app.withTenant(A,s=>s.query("UPDATE tess.logic_runs SET state='running',created_at=clock_timestamp()-interval '121 seconds' WHERE tenant_id=$1 AND logic_run_id=$2",[A,expiredId]));
    const expired=await service.run(auth,created.ref.id,{expectedRevision:2,inputs:{}},'concurrent-run',ctx);
    assert.equal(expired.state,'interrupted');assert.equal(expired.output,null);
    await assert.rejects(service.run(auth,created.ref.id,{expectedRevision:2,inputs:{}},'run',ctx),refuses(409));
    const listing=await w.app.withTenant(A,s=>service.runs(s,ana,created.ref.id,{},ctx));
    assert.ok(isValid('LogicRunPage',listing));assert.equal('output' in listing.items[0]!,false);
    object.state='stale'; // The owner reports an unsuccessful projection, although values and revision remain equal.
    await assert.rejects(service.getRun(auth,run.ref.id,ctx),refuses(404));
    await assert.rejects(service.run(auth,created.ref.id,{expectedRevision:2,version:'v1',inputs:{}},'run',ctx),refuses(404));
    object.state='fresh';
    const originalSnapshot=object.object.sourceSnapshot;
    object.object.sourceSnapshot={...originalSnapshot,snapshotId:'new-snapshot',digest:digest('new-snapshot')};
    await assert.rejects(service.getRun(auth,run.ref.id,ctx),refuses(404));
    object.object.sourceSnapshot=originalSnapshot;
    allowed=false;
    await assert.rejects(service.getRun(auth,run.ref.id,ctx),refuses(404));
    await assert.rejects(service.run(auth,created.ref.id,{expectedRevision:2,version:'v1',inputs:{}},'run',ctx),refuses(404));
    assert.equal((await w.app.withTenant(A,s=>s.query('SELECT logic_run_id FROM tess.logic_runs WHERE tenant_id=$1',[A]))).rowCount,2);
    for(const table of ['logic_functions','logic_versions','logic_runs']){
      assert.equal((await w.app.withTenant(B,s=>s.query(`SELECT * FROM tess.${table}`))).rowCount,0);
      const flags=await w.testDb.admin.query('SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE oid=$1::regclass',[`tess.${table}`]);
      assert.deepEqual(flags.rows[0],{relrowsecurity:true,relforcerowsecurity:true});
    }
    assert.equal((await w.app.withTenant(A,s=>s.query('SELECT * FROM acoes.proposals WHERE tenant_id=$1',[A]))).rowCount,0);
  }finally{await w.close();}
});
