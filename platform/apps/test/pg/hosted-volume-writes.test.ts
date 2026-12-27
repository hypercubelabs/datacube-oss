import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {unwrap} from '@datacube/catalog';
import {Refusal} from '@datacube/contracts-ts';
import {grantMembership,revokeMembership} from '@datacube/identity';
import type {Database} from '@datacube/db';
import {hostedAppCatalogResourcePolicyId,operationsFor,publishPolicy} from '@datacube/policy';
import {adminContext} from '@datacube/runs/testing';
import {S3Client} from '@datacube/storage';
import {createVolumeCleanupReconciler,createVolumesService,maxPartBytes} from '@datacube/volumes';
import {hostedAppsFor} from '../../../api/src/hosted-apps/service.ts';
import {A,WS,buildWorld,identityOf} from '../../../queries/test/pg/world.ts';
import {FakeAws} from '../../../storage/test/support/fake-aws.ts';
import {createAppResourceRequests} from '../../../../workers/dispatcher/src/app-resources.ts';
import {createHostedAppResources} from '../../src/hosted-resources.ts';

test('Apps saves managed volume with parts, replay, downgrade and recovery after revocation',{timeout:60_000},async t=>{
  const w=await buildWorld(),aws=new FakeAws();
  const cleanups:Array<()=>Promise<unknown>|void>=[()=>w.close(),()=>aws.stop()];
  t.after(async()=>{for(const close of cleanups.reverse())await close();});
  aws.addStatic('app-volume-write','fixture-s3-key');await aws.start();
  const s3=new S3Client({endpoint:aws.url,bucket:aws.bucket,credentials:{accessKeyId:'app-volume-write',secretAccessKey:'fixture-s3-key'}});
  const put=s3.putObject.bind(s3);
  let afterPut:(()=>Promise<void>)|undefined;
  s3.putObject=async(...args)=>{
    const result=await put(...args);
    await afterPut?.();
    return result;
  };
  const owner=identityOf(A,'ana'),admin=adminContext(A,WS),policy={versionKey:w.policyKey},ctx={requestId:'volume-write-proof'};
  const volumes=createVolumesService({policy,s3,catalog:w.catalog});
  const options={db:w.app,systemUrl:w.runs.testDb.systemUrl,runs:w.runs.runs,queries:w.queries,catalog:w.catalog,
    volumeAccess:volumes,volumeWriteOwner:volumes};
  const domain=createHostedAppResources(options),foreign=createHostedAppResources(options);
  cleanups.push(()=>domain.close(),()=>foreign.close());
  const queue=createAppResourceRequests(domain);
  cleanups.push(()=>queue.close());
  const info={runtimes:[{id:'node',runtime:'node' as const,packages:{}}],memoryBytes:268435456,nanoCpus:1e9,
    maxRunning:1,running:0,resources:true,volumeResources:true,volumeWriteResources:true};
  const withApp=<T>(f:(service:ReturnType<typeof hostedAppsFor>)=>Promise<T>,write=true)=>
    w.app.withTenant(A,s=>f(hostedAppsFor({session:s,identity:owner,security:{policy}},ctx.requestId,{...info,volumeWriteResources:write})));
  const volume=await w.app.withTenant(A,async s=>{
    await w.catalog.ensureDefaultNamespaces(s,WS,{principal:owner.principal,...ctx});
    for(const [kind,id] of [['catalog','workspace'],['schema','workspace.default']] as const){
      await publishPolicy(s,admin,{policyId:'write-manage-'+kind,workspaceId:WS,subject:{kind:'human',id:'ana'},
        resource:{kind,id},operations:operationsFor(kind,'manage')});
    }
    await publishPolicy(s,admin,{policyId:'create-volume-writer',workspaceId:WS,subject:{kind:'human',id:'ana'},
      resource:{kind:'hosted_app',id:WS},operations:['create']});
    return unwrap(await volumes.create(s,owner,'workspace','default',{name:'app_volume_write'},{...ctx,key:'make-volume-write'}));
  });
  const resource={alias:'volume',kind:'uc_volume' as const,volumeId:volume.ref.id,permission:'read_write' as const};
  const app=await withApp(service=>service.create({name:'volume-writer'},'create-volume-writer'));
  const replace=(revision:number,permission:'read'|'read_write',key:string,write=true)=>
    withApp(service=>service.replaceResources(app.name,{items:[{...resource,permission}]},revision,key),write);
  await assert.rejects(replace(app.revision,'read_write','writer-cap-missing',false),(error:unknown)=>error instanceof Refusal&&error.status===503);
  const read=await replace(app.revision,'read','writer-initial-read');
  const deployed=await withApp(service=>service.command(app.name,'deploy',read.revision,'writer-deploy',{files:[
    {path:'app.js',content:Buffer.from('console.log("fixture")').toString('base64')},
    {path:'app.yaml',content:Buffer.from('command: [node, app.js]\n').toString('base64')},
  ]}));
  const target={tenant:A,workspace:WS,app:app.id,deployment:deployed.pendingDeployment!.id,generation:deployed.revision};
  const signal=new AbortController().signal;
  const writer=domain.volumeWrites!;
  await assert.rejects(writer.stat(target,'volume',signal),(error:unknown)=>error instanceof Refusal&&error.status===403);
  const bound=await replace(target.generation,'read_write','writer-upgrade');
  target.generation=bound.revision;
  assert.equal(await domain.validate(target),true);
  const grants=()=>w.app.withTenant(A,s=>s.query<{operations:string[]}>(`SELECT operations FROM fundacao.effective_policies
    WHERE subject_id=$1 AND resource_kind='volume' AND (expires_at IS NULL OR expires_at>clock_timestamp()) ORDER BY operations`,[app.servicePrincipal.id]));
  assert.deepEqual((await grants()).rows.map(r=>r.operations),[['read'],['write']]);
  const messages=new Map<number,(v:any)=>void>();
  let sequence=0;
  const channel=queue.attach(target,(id,bytes)=>{messages.get(id)!(JSON.parse(bytes.toString('utf8')));messages.delete(id);},()=>true);
  const rpc=(operation:string,fields:object={})=>new Promise<any>(resolve=>{
    const id=++sequence;messages.set(id,resolve);
    channel.request(id,Buffer.from(JSON.stringify({operation,resource:'volume',...fields})));
  });
  const file=randomBytes(maxPartBytes+29);
  const init={key:randomUUID(),path:'proof.bin',sizeBytes:file.length,revision:volume.revision};
  assert.deepEqual(await rpc('volume.stat'),{ok:true,value:{revision:volume.revision}});
  const opened=await rpc('volume.begin',init);
  assert.equal(opened.ok,true);
  const uploadId=opened.value.uploadId;
  assert.equal((await rpc('volume.begin',init)).value.uploadId,uploadId);
  assert.deepEqual(await rpc('volume.begin',{...init,path:'other.bin'}),{ok:false,code:'conflict'});
  await foreign.volumeWrites!.reconcile(true);
  for(let offset=0;offset<file.length;offset+=32768){
    const chunk=file.subarray(offset,offset+32768);
    const fields={uploadId,offset,bytes:chunk.toString('base64')};
    const answer={ok:true,value:{nextOffset:offset+chunk.length}};
    if(offset===32768){
      await w.app.withTenant(A,s=>s.query(`UPDATE aplicacoes.hosted_app_volume_uploads
        SET heartbeat_at=clock_timestamp()-interval '50 seconds' WHERE upload_id=$1`,[uploadId]));
      const now=Date.now(),clock=t.mock.method(Date,'now',()=>now+16_000);
      try{assert.deepEqual(await rpc('volume.chunk',fields),answer);}finally{clock.mock.restore();}
      const heartbeat=await w.app.withTenant(A,s=>s.query(`SELECT heartbeat_at>clock_timestamp()-interval '5 seconds' AS renewed
        FROM aplicacoes.hosted_app_volume_uploads WHERE upload_id=$1`,[uploadId]));
      assert.equal(heartbeat.rows[0]!.renewed,true,'slow forward renew lease before publishing a part');
    }else assert.deepEqual(await rpc('volume.chunk',fields),answer);
    if(offset===0||offset===maxPartBytes-32768)assert.deepEqual(await rpc('volume.chunk',fields),answer);
  }
  const complete=await rpc('volume.complete',{uploadId});
  assert.equal(complete.ok,true);
  assert.equal(complete.value.digest,'sha256:'+createHash('sha256').update(file).digest('hex'));
  await domain.reconcile();
  assert.deepEqual(await rpc('volume.complete',{uploadId}),complete);
  assert.equal(aws.keys().length,1,'parts removed after publication');
  const readFile=unwrap(await w.app.withTenant(A,s=>volumes.readFile(s,owner,volume.ref.id,'proof.bin',ctx)));
  assert.deepEqual(readFile.bytes,file);

  const mkdir={key:randomUUID(),path:'fixture',...(await rpc('volume.stat')).value};
  const directory=await rpc('volume.mkdir',mkdir);
  assert.equal(directory.value.kind,'directory');
  assert.deepEqual(await rpc('volume.mkdir',mkdir),directory);
  assert.deepEqual(await rpc('volume.mkdir',{...mkdir,key:randomUUID(),path:'../invalid'}),{ok:false,code:'invalid_request'});
  const fixture=Buffer.from('uploaded by the normal Volumes API');
  const fixturePath='fixture/ordinary.bin';
  const initial=await w.app.withTenant(A,async s=>{
    const current=unwrap(await volumes.get(s,owner,volume.ref.id,ctx));
    return unwrap(await volumes.createUpload(s,owner,volume.ref.id,{path:fixturePath,sizeBytes:fixture.length},
      {...ctx,key:'ordinary-init',revision:current.revision}));
  });
  const part=unwrap(await w.app.withTenant(A,s=>volumes.putPart(s,owner,volume.ref.id,initial.ref.id,1,fixture,
    {...ctx,key:'ordinary-part',revision:initial.revision})));
  await w.app.withTenant(A,s=>volumes.complete(s,owner,volume.ref.id,initial.ref.id,
    {parts:[{partNumber:1,sha256:createHash('sha256').update(fixture).digest('hex')}]},{...ctx,key:'ordinary-complete',revision:part.revision}));
  await w.app.withTenant(A,s=>volumes.drainCleanup(s,WS,volume.ref.id));
  const ordinaryKey=aws.keys().find(key=>key.includes(initial.ref.id))!;
  assert.ok(ordinaryKey.startsWith('datacube/volumes/'));
  const stale=(await rpc('volume.stat')).value;
  assert.deepEqual(await rpc('volume.delete',{key:randomUUID(),path:'fixture',...stale}),{ok:false,code:'conflict'});
  const remove={key:randomUUID(),path:fixturePath,...stale};
  assert.deepEqual(await rpc('volume.delete',remove),{ok:true,value:{deleted:true}});
  assert.deepEqual(await rpc('volume.delete',remove),{ok:true,value:{deleted:true}});
  assert.equal(aws.objects.has(ordinaryKey),true,'commit leaves the physical effect for the owner');
  assert.deepEqual(await rpc('volume.delete',{key:randomUUID(),path:'fixture',...stale}),{ok:false,code:'conflict'});
  assert.deepEqual(await rpc('volume.delete',{key:randomUUID(),path:'fixture',...(await rpc('volume.stat')).value}),
    {ok:true,value:{deleted:true}});
  let cleanGate=false,errors=0;
  const reconciler=createVolumeCleanupReconciler({db:w.app,owner:volumes,systemUrl:options.systemUrl,
    gate:{async check(){return {open:cleanGate};}},onError:()=>errors++});
  cleanups.push(()=>reconciler.close());
  await reconciler.tick(signal);
  assert.equal(aws.objects.has(ordinaryKey),true,'restare closes the cleaning');
  const deleteObject=s3.deleteObject.bind(s3);
  s3.deleteObject=async()=>{throw Error('storage temporarily unavailable');};
  cleanGate=true;
  try{await reconciler.tick(signal);}finally{s3.deleteObject=deleteObject;}
  assert.equal(errors,1);
  assert.equal(aws.objects.has(ordinaryKey),true);
  await reconciler.tick(signal);
  await reconciler.tick(signal);
  assert.equal(aws.objects.has(ordinaryKey),false);
  assert.equal(aws.keys().length,1,'cleaning preserves the other volume file');

  const managedWrite=hostedAppCatalogResourcePolicyId(WS,app.id,'volume','volume',volume.ref.id,'WRITE VOLUME');
  const writeRule={policyId:managedWrite,workspaceId:WS,subject:{kind:'service' as const,id:app.servicePrincipal.id},
    resource:{kind:'volume',id:volume.ref.id},operations:['write']};
  const group='app-volume-writers';
  const membership={workspaceId:WS,subjectId:app.servicePrincipal.id,subjectKind:'service' as const};
  await w.app.withTenant(A,async s=>{
    await grantMembership(s,admin,{...membership,groups:[group]});
    await publishPolicy(s,admin,{...writeRule,expiresAt:new Date(0)});
    await publishPolicy(s,admin,{...writeRule,policyId:'app-volume-group-write',subject:{kind:'group',id:group}});
  });
  let atLock!:()=>void,resume!:()=>void;
  const locked=new Promise<void>(resolve=>{atLock=resolve;});
  const proceed=new Promise<void>(resolve=>{resume=resolve;});
  const raceDb:Database={...w.app,withTenant(tenant,run,settings){
    return w.app.withTenant(tenant,s=>run({...s,async query(sql,args){
      if(sql.includes('fundacao.memberships')&&sql.includes('FOR SHARE')){atLock();await proceed;}
      return s.query(sql,args);
    }}),settings);
  }};
  const racing=createHostedAppResources({...options,db:raceDb});
  cleanups.push(()=>racing.close());
  const raceInput={key:randomUUID(),path:'group-revoked',...(await writer.stat(target,'volume',signal))};
  const refused=assert.rejects(racing.volumeWrites!.mutateEntry(target,'volume',raceInput,'mkdir',signal),
    (error:unknown)=>error instanceof Refusal&&error.status===403);
  await Promise.race([locked,refused.then(()=>{throw Error('membership lock not reached');})]);
  try{await w.app.withTenant(A,s=>grantMembership(s,admin,{...membership,groups:[]}));}finally{resume();}
  await refused;
  assert.equal((await w.app.withTenant(A,s=>s.query('SELECT 1 FROM dados.volume_entries WHERE path=$1',[raceInput.path]))).rows.length,0);
  await w.app.withTenant(A,s=>publishPolicy(s,admin,writeRule));

  const manualId='volume-writer-manual-write';
  await w.app.withTenant(A,s=>publishPolicy(s,admin,{policyId:manualId,workspaceId:WS,
    subject:{kind:'service',id:app.servicePrincipal.id},resource:{kind:'volume',id:volume.ref.id},operations:['write']}));
  const lowered=await replace(target.generation,'read','writer-downgrade',false);
  target.generation=lowered.revision;
  const expired=(await w.app.withTenant(A,s=>s.query<{policy_id:string;expired:boolean}>(`SELECT policy_id,COALESCE(expires_at<=clock_timestamp(),false) AS expired
    FROM fundacao.effective_policies WHERE policy_id IN ($1,$2) ORDER BY policy_id`,[managedWrite,manualId]))).rows;
  assert.deepEqual(expired,[{policy_id:managedWrite,expired:true},{policy_id:manualId,expired:false}]);
  await assert.rejects(writer.stat(target,'volume',signal),(error:unknown)=>error instanceof Refusal&&error.status===403);
  target.generation=(await replace(target.generation,'read_write','writer-upgrade-again')).revision;

  const current=await writer.stat(target,'volume',signal);
  const failed=await writer.begin(target,'volume',{key:randomUUID(),path:'interrupted.bin',sizeBytes:3,...current},signal);
  afterPut=async()=>{
    const intent=(await w.app.withTenant(A,s=>s.query(`SELECT attempt_part FROM aplicacoes.hosted_app_volume_uploads WHERE upload_id=$1 AND attempt_id IS NOT NULL`,[failed.uploadId]))).rows;
    assert.deepEqual(intent,[{attempt_part:1}],'the physical key had already confirmed intention before PUT');
    await w.app.withTenant(A,s=>revokeMembership(s,admin,{workspaceId:WS,subjectId:app.servicePrincipal.id}));
  };
  await assert.rejects(writer.part(target,'volume',failed.uploadId,1,Buffer.from('abc'),signal),(error:unknown)=>error instanceof Refusal&&error.status===403);
  afterPut=undefined;
  assert.equal(aws.keys().length,2);
  const lateKey=aws.keys().find(key=>key.includes(failed.uploadId))!;
  await foreign.reconcile();
  assert.equal(aws.keys().length,2,'attempt window prevents cleaning a PUT possibly in transit');
  await w.app.withTenant(A,s=>s.query(`UPDATE aplicacoes.hosted_app_volume_uploads
    SET attempt_until=clock_timestamp()-interval '1 second' WHERE upload_id=$1`,[failed.uploadId]));
  let failSqlGate=true;
  const isolated=createHostedAppResources({...options,gate:{async check(){
    if(failSqlGate){failSqlGate=false;throw Error('SQL reconcile fixture failure');}
    return {open:true};
  }}});
  cleanups.push(()=>isolated.close());
  await assert.rejects(isolated.reconcile(),AggregateError);
  assert.equal(aws.keys().length,1);
  aws.put(lateKey,'abc');
  await writer.sweep();
  assert.equal(aws.keys().length,1,'PUT that reappears after the first DELETE is cleaned in the scan');
  assert.equal((await w.app.withTenant(A,s=>s.query('SELECT 1 FROM aplicacoes.hosted_app_volume_uploads WHERE upload_id=$1',[failed.uploadId]))).rows.length,0);
  assert.equal((await w.app.withTenant(A,s=>s.query('SELECT 1 FROM dados.volume_entries WHERE path=$1',['interrupted.bin']))).rows.length,0);
});
