import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {unwrap} from '@datacube/catalog';
import {Refusal} from '@datacube/contracts-ts';
import {createPermissionsService,operationsFor,PermissionDenied,publishPolicy,hostedAppCatalogResourcePolicyId} from '@datacube/policy';
import {grantMembership} from '@datacube/identity';
import {adminContext} from '@datacube/runs/testing';
import {S3Client} from '@datacube/storage';
import {createVolumesService,volumePermissionTarget} from '@datacube/volumes';
import {hostedAppsFor} from '../../../api/src/hosted-apps/service.ts';
import {A,B,WS,buildWorld,identityOf} from '../../../queries/test/pg/world.ts';
import {FakeAws} from '../../../storage/test/support/fake-aws.ts';
import {createAppResourceRequests} from '../../../../workers/dispatcher/src/app-resources.ts';
import {createHostedAppResources} from '../../src/hosted-resources.ts';

const hash=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
test('UC Volume in Apps Revalidates READ/USE and file revision between blocks',{timeout:45000},async t=>{
 const w=await buildWorld(),aws=new FakeAws();
 let domain:ReturnType<typeof createHostedAppResources>|undefined,queue:ReturnType<typeof createAppResourceRequests>|undefined;
 t.after(async()=>{queue?.close();try{await domain?.close();}finally{await aws.stop();await w.close();}});
 aws.addStatic('fixture-hosted-volume','synthetic-volume-fixture');await aws.start();
 const s3=new S3Client({endpoint:aws.url,bucket:aws.bucket,credentials:{accessKeyId:'fixture-hosted-volume',secretAccessKey:'synthetic-volume-fixture'}});
 const owner=identityOf(A,'ana'),admin=adminContext(A,WS),policy={versionKey:w.policyKey},ctx={requestId:'app-volume-fixture'};
 const volumes=createVolumesService({policy,s3,catalog:w.catalog});
 domain=createHostedAppResources({db:w.app,systemUrl:w.runs.testDb.systemUrl,runs:w.runs.runs,queries:w.queries,catalog:w.catalog,volumeAccess:volumes});
 const info={runtimes:[{id:'node',runtime:'node' as const,packages:{}}],memoryBytes:268435456,nanoCpus:1e9,maxRunning:1,running:0,resources:true,volumeResources:true};
 const withApp=<T>(run:(service:ReturnType<typeof hostedAppsFor>)=>Promise<T>,cap=true)=>w.app.withTenant(A,s=>run(hostedAppsFor({session:s,identity:owner,security:{policy}},ctx.requestId,{...info,volumeResources:cap})));
 const made=await w.app.withTenant(A,async s=>{
  await w.catalog.ensureDefaultNamespaces(s,WS,{principal:owner.principal,...ctx});
  for(const [kind,id] of [['catalog','workspace'],['schema','workspace.default']] as const)await publishPolicy(s,admin,{policyId:'app-volume-manage-'+kind,workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind,id},operations:operationsFor(kind,'manage')});
  await publishPolicy(s,admin,{policyId:'create-app-volume',workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind:'hosted_app',id:WS},operations:['create']});
  return unwrap(await volumes.create(s,owner,'workspace','default',{name:'app_volume'}, {...ctx,key:'own-volume'}));
 });
 const volumeId=made.ref.id;
 async function upload(path:string,bytes:Buffer,key:string){
  const current=unwrap(await w.app.withTenant(A,s=>volumes.get(s,owner,volumeId,ctx)));
  const pending=unwrap(await w.app.withTenant(A,s=>volumes.createUpload(s,owner,volumeId,{path,sizeBytes:bytes.length,contentType:'application/octet-stream'},{...ctx,key:key+'-init',revision:current.revision})));
  const part=unwrap(await w.app.withTenant(A,s=>volumes.putPart(s,owner,volumeId,pending.ref.id,1,bytes,{...ctx,key:key+'-part',revision:pending.revision})));
  return unwrap(await w.app.withTenant(A,s=>volumes.complete(s,owner,volumeId,pending.ref.id,{parts:[{partNumber:1,sha256:hash(bytes)}]},{...ctx,key:key+'-finish',revision:part.revision})));
 }
 const file=randomBytes(88000);
 await upload('payload.bin',file,'initial-file');
 await upload('other.bin',Buffer.from('other'),'other-file');
 const binding={alias:'volume',kind:'uc_volume' as const,volumeId,permission:'read' as const};
 const app=await withApp(service=>service.create({name:'volume-runtime'},'create-volume-app'));
 await assert.rejects(withApp(service=>service.replaceResources(app.name,{items:[binding]},app.revision,'no-volume-port'),false),
  (error:unknown)=>error instanceof Refusal&&error.status===503);
 const bound=await withApp(service=>service.replaceResources(app.name,{items:[binding]},app.revision,'volume-bound'));
 assert.deepEqual(bound.items,[binding]);assert.deepEqual(bound.volumes,[{alias:'volume',catalog:'workspace',schema:'default',volume:'app_volume'}]);
 const deployed=await withApp(service=>service.command(app.name,'deploy',bound.revision,'volume-deploy',{files:[
  {path:'app.js',content:Buffer.from('console.log("fixture")').toString('base64')},
  {path:'app.yaml',content:Buffer.from('command: [node, app.js]\nenv:\n  - name: VOLUME\n    valueFrom: volume\n').toString('base64')},
 ]}));
 const target={tenant:A,workspace:WS,app:app.id,deployment:deployed.pendingDeployment!.id,generation:deployed.revision};
 assert.equal(await domain.validate(target),true);
 assert.deepEqual({...((await domain.environment(target,{VOLUME:'volume'})).values)},{VOLUME:'/Volumes/workspace/default/app_volume'});
 const acl=(await w.app.withTenant(A,s=>s.query(`SELECT resource_kind,operations FROM fundacao.effective_policies
   WHERE subject_id=$1 AND policy_id LIKE 'hosted-resource-%' ORDER BY resource_kind`,[app.servicePrincipal.id]))).rows;
 assert.deepEqual(acl,[{resource_kind:'catalog',operations:['use_catalog']},{resource_kind:'schema',operations:['use_schema']},{resource_kind:'volume',operations:['read']}]);
 const abort=new AbortController(),port=domain.volume!;
 for(const wrong of [{...target,tenant:B},{...target,workspace:'foreign'},{...target,generation:0},{...target,deployment:app.id}])assert.equal(await port.authorize(wrong,'volume',abort.signal),false);
 queue=createAppResourceRequests({...domain,volume:port});
 let counter=0;
 const replies=new Map<number,(reply:any)=>void>();
 const channel=queue.attach(target,(id,bytes)=>{
  assert.ok(bytes.length<=65536);
  const resolve=replies.get(id);assert.ok(resolve);replies.delete(id);resolve(JSON.parse(bytes.toString('utf8')));
 },()=>true);
 function rpc(body:object){
  const id=++counter;
  return new Promise<any>(resolve=>{replies.set(id,resolve);channel.request(id,Buffer.from(JSON.stringify({resource:'volume',...body})));});
 }
 const page=await rpc({operation:'volume.list',path:'',limit:1});
 assert.equal(page.ok,true);assert.equal(page.value.items[0].path,'other.bin');assert.ok(page.value.nextCursor);
 const next=await rpc({operation:'volume.list',path:'',limit:1,cursor:page.value.nextCursor});
 assert.equal(next.value.items[0].path,'payload.bin');assert.equal(next.value.nextCursor,null);
 assert.deepEqual(await rpc({operation:'volume.open',path:'../payload.bin'}),{ok:false,code:'invalid_request'});
 assert.deepEqual(await rpc({operation:'volume.open',path:'payload.bin',url:'http://example.invalid'}),{ok:false,code:'invalid_request'});
 const before=aws.requests.filter(req=>req.method==='GET').length;
 const opened=await rpc({operation:'volume.open',path:'payload.bin'});
 assert.equal(opened.ok,true);assert.equal(opened.value.sizeBytes,file.length);assert.equal(opened.value.sha256,hash(file));
 const handle=opened.value.handle,chunks:Buffer[]=[];
 for(let offset:number|null=0;offset!==null;){
  const part=await rpc({operation:'volume.read',handle,offset});
  assert.equal(part.ok,true);chunks.push(Buffer.from(part.value.bytes,'base64'));offset=part.value.nextOffset;
 }
 assert.deepEqual(Buffer.concat(chunks),file);
 assert.equal(aws.requests.filter(req=>req.method==='GET').length-before,1,'fragments do not reread S3');
 await upload('payload.bin',file,'same-digest-new-revision');
 assert.equal(await domain.validate(target),true,'change file does not drop App');
 assert.deepEqual(await rpc({operation:'volume.read',handle,offset:0}),{ok:false,code:'forbidden'});
 const fresh=(await rpc({operation:'volume.open',path:'payload.bin'})).value;
 const readRule={policyId:hostedAppCatalogResourcePolicyId(WS,app.id,'volume','volume',volumeId,'READ VOLUME'),workspaceId:WS,subject:{kind:'service' as const,id:app.servicePrincipal.id},resource:{kind:'volume',id:volumeId},operations:['read']};
 const useRule={...readRule,policyId:hostedAppCatalogResourcePolicyId(WS,app.id,'volume','schema','workspace.default','USE SCHEMA'),resource:{kind:'schema',id:'workspace.default'},operations:['use_schema']};
 await w.app.withTenant(A,s=>publishPolicy(s,admin,{...useRule,expiresAt:new Date(0)}));
 assert.equal(await domain.validate(target),false);
 assert.deepEqual(await rpc({operation:'volume.read',handle:fresh.handle,offset:32768}),{ok:false,code:'forbidden'});
 await w.app.withTenant(A,s=>publishPolicy(s,admin,useRule));
 const current=unwrap(await w.app.withTenant(A,s=>volumes.get(s,owner,volumeId,ctx)));
 await w.app.withTenant(A,async s=>{
  await publishPolicy(s,admin,{...readRule,policyId:'manual-volume-read'});
  unwrap(await volumes.update(s,owner,volumeId,{name:'renamed_volume'},{...ctx,key:'rename-volume',revision:current.revision}));
 });
 assert.equal(await domain.validate(target),false,'rename requires new bond');
 await withApp(service=>service.replaceResources(app.name,{items:[]},deployed.revision,'volume-unbind'),false);
 const active=(await w.app.withTenant(A,s=>s.query("SELECT policy_id FROM fundacao.effective_policies WHERE subject_id=$1 AND resource_kind IN ('volume','catalog','schema') AND (expires_at IS NULL OR expires_at>clock_timestamp())",[app.servicePrincipal.id]))).rows;
 assert.deepEqual(active,[{policy_id:'manual-volume-read'}]);

 const reader=identityOf(A,'carol',{groups:['users']});
 const withReader=<T>(run:(service:ReturnType<typeof hostedAppsFor>)=>Promise<T>)=>w.app.withTenant(A,s=>run(hostedAppsFor({session:s,identity:reader,security:{policy}},ctx.requestId,{...info,volumeWriteResources:true})));
 const users={kind:'group' as const,id:'users'};
 await w.app.withTenant(A,async s=>{
  await grantMembership(s,admin,{workspaceId:WS,subjectId:'carol',subjectKind:'human',groups:['users']});
  await publishPolicy(s,admin,{policyId:'public-app-create',workspaceId:WS,subject:{kind:'human',id:'carol'},resource:{kind:'hosted_app',id:WS},operations:['create']});
  for(const [kind,id,operation] of [['catalog','workspace','use_catalog'],['schema','workspace.default','use_schema']] as const)await publishPolicy(s,admin,{policyId:'volume-public-'+kind,workspaceId:WS,subject:users,resource:{kind,id},operations:[operation]});
 });
 const publicApp=await withReader(service=>service.create({name:'public-volume-app'},'create-public-volume-app'));
 const publicRead={policyId:'volume-public-read',workspaceId:WS,subject:users,resource:{kind:'volume',id:volumeId},operations:['read']};
 const bindPublic=(key:string)=>withReader(service=>service.replaceResources(publicApp.name,{items:[binding]},publicApp.revision,key));
 const forbidden=(error:unknown)=>error instanceof Refusal&&error.status===403;
 await w.app.withTenant(A,s=>publishPolicy(s,admin,{...publicRead,purpose:'interactive'}));
 await assert.rejects(bindPublic('purpose-scoped-read'),forbidden);
 await w.app.withTenant(A,s=>publishPolicy(s,admin,{...publicRead,expiresAt:new Date(Date.now()+60_000)}));
 await assert.rejects(bindPublic('expiring-read'),forbidden);
 const restrict=(groups:string[])=>w.app.withTenant(A,s=>s.query(`INSERT INTO fundacao.workspace_settings(tenant_id,workspace_id,name,default_timezone,query_limits,options)
   VALUES($1,$2,'Test','UTC','{}',$3) ON CONFLICT(tenant_id,workspace_id) DO UPDATE SET options=EXCLUDED.options`,[A,WS,JSON.stringify({restrictSharingGroups:groups})]));
 await w.app.withTenant(A,s=>publishPolicy(s,admin,publicRead));
 await restrict(['users']);await assert.rejects(bindPublic('restricted-group-read'),forbidden);
 await restrict([]);
 const permissions=createPermissionsService(policy,{target:(s,ws,_kind,id)=>volumePermissionTarget(s,ws,id)});
 const direct=await w.app.withTenant(A,s=>permissions.put(s,reader,'volume',volumeId,{changes:[
  {principal:{kind:'service',id:publicApp.servicePrincipal.id},level:'READ VOLUME'},
 ]},'"old"','public-put',ctx));
 assert.ok(direct instanceof PermissionDenied);assert.equal(direct.status,403);
 const publicBinding=await bindPublic('public-volume-read');
 assert.deepEqual(publicBinding.items,[binding]);
 await assert.rejects(withReader(service=>service.replaceResources(publicApp.name,{items:[{...binding,permission:'read_write'}]},
  publicBinding.revision,'public-volume-cannot-write')),forbidden);
 assert.deepEqual((await withReader(service=>service.resources(publicApp.name))).items,[binding]);
});
