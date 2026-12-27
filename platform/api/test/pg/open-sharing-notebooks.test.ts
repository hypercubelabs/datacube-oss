// Privacy and authorization between actual PostgreSQL workspaces disposable; no identity is used in the installation.
import test from 'node:test';
import assert from 'node:assert/strict';
import {dat100World,A,B,WS} from './dat100-world.ts';
import {ensureWorkspaceHome,lockWorkspace,unwrap} from '@datacube/catalog';
import {createNotebooksService} from '@datacube/notebooks';
import {createRunsService} from '@datacube/runs';
import {createQueriesService} from '@datacube/queries';
import {grantMembership,revokeMembership} from '@datacube/identity';
import {publishPolicy} from '@datacube/policy';
import {adminContext} from '@datacube/runs/testing';
import {identityOf} from '../../../runs/test/pg/world.ts';

const previous=process.env.DATACUBE_DEFAULT_WORKSPACE;
process.env.DATACUBE_DEFAULT_WORKSPACE=WS;
test.after(()=>{if(previous===undefined)delete process.env.DATACUBE_DEFAULT_WORKSPACE;else process.env.DATACUBE_DEFAULT_WORKSPACE=previous;});
const cells=[{id:'one',kind:'code',language:'python',source:'print("shared code v1")'}];
async function fixture(){
 const w=await dat100World();
 const created=await w.call('POST','/v1/notebooks',{name:'Analysis',parentId:w.home,language:'python',cells});assert.equal(created.statusCode,201,created.body);
 const notebook=created.json();
 const sh=await w.call('POST','/v1/open-sharing/shares',{name:'analysis_share',description:''},'admin');assert.equal(sh.statusCode,201,sh.body);const share=sh.json().id as string;
 await w.app.withTenant(A,async s=>{
  await s.query('UPDATE dados.open_shares SET owner_subject_id=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND share_id=$3',[A,WS,share,'ana']);
 });
 await w.db.admin.query(`UPDATE transformacao.notebook_versions SET document=jsonb_set(document,'{outputs}',$4::jsonb) WHERE tenant_id=$1 AND workspace_id=$2 AND notebook_id=$3`,
  [A,WS,notebook.ref.id,JSON.stringify([{cellId:'one',run:{tenantId:A,workspaceId:WS,kind:'run',id:'private-run',version:'v1'},attemptId:'private-attempt',kind:'text',text:'PRIVATE_OUTPUT_NOT_SHARED',truncated:false}])]);
 const recipientResponse=await w.call('POST','/v1/open-sharing/recipients',{name:'analytics',description:'',workspaceId:'ws-2',subjectId:'bob',subjectKind:'human'},'admin');assert.equal(recipientResponse.statusCode,201,recipientResponse.body);
 const recipient=recipientResponse.json().id as string,root='/v1/open-sharing/shares/'+share+'/notebooks';
 const add={notebookId:notebook.ref.id,version:'v1',alias:'analysis-v1'};
 const attached=await w.call('POST',root,add,'ana',{'if-match':'"1"','idempotency-key':'capture-v1'});assert.equal(attached.statusCode,201,attached.body);
 const delivery='/v1/open-sharing/shares/'+share+'/delivery',body={state:'active',assets:[],recipientIds:[recipient]};
 const activated=await w.call('PUT',delivery,body,'ana',{'if-match':'"2"'});assert.equal(activated.statusCode,200,activated.body);
 const url='/v1/open-sharing/received/'+WS+'/'+share+'/notebooks/analysis-v1';
 const preview=()=>w.call('GET',url,undefined,'bob',{},A,'ws-2');
 let parentId='';
 await w.app.withTenant(A,async s=>{
  const i=identityOf(A,'bob',{workspaceId:'ws-2'});
  await ensureWorkspaceHome(s,'ws-2',{subjectId:'bob',email:'bob@example.invalid'},{principal:i.principal,requestId:'bob-home'});
  parentId=(await s.query<{asset_id:string}>("SELECT asset_id FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id='ws-2' AND workspace_role='home' AND owner_subject_id='bob'",[A])).rows[0]!.asset_id;
 });
 const clone=(name='Independent copy',key='clone-v1')=>w.call('POST',url+'/clones',{name,parentId},'bob',{'idempotency-key':key},A,'ws-2');
 const allowCreate=()=>w.app.withTenant(A,s=>publishPolicy(s,adminContext(A,'ws-2'),{policyId:'bob-create-notebook',workspaceId:'ws-2',subject:{kind:'human',id:'bob'},resource:{kind:'notebook',id:parentId},operations:['create']}));
 return {w,notebook,share,recipient,root,add,delivery,body,url,preview,clone,allowCreate,parentId};
}

test('Notebook Share: unexited snapshot, fixed version, isolation, native CAN CREATE, CAS/recibo and independent clone',async()=>{
 const f=await fixture(),{w}=f;
 try{
  const original=await w.call('GET','/v1/notebooks/'+f.notebook.ref.id);assert.equal(original.statusCode,200,original.body);assert.ok(original.body.includes('PRIVATE_OUTPUT_NOT_SHARED'));
  let r=await f.preview();assert.equal(r.statusCode,200,r.body);assert.deepEqual(r.json().cells,cells);assert.deepEqual(Object.keys(r.json()).sort(),['alias','cells','contentDigest','language','version']);assert.ok(!r.body.includes('PRIVATE_OUTPUT_NOT_SHARED'));assert.ok(!r.body.includes('private-run'));
  r=await w.call('GET','/v1/open-sharing/notebooks/received',undefined,'bob',{},A,'ws-2');assert.equal(r.statusCode,200,r.body);assert.equal(r.json().items.length,1);
  assert.equal(r.json().items[0].alias,'analysis-v1');
  assert.equal(r.json().items[0].share.ownerSubjectId,'ana');assert.equal(r.json().items[0].share.name,'analysis_share');
  assert.equal((await w.call('GET',f.url,undefined,'bob',{},B,'ws-2')).statusCode,403,'tenant without membership does not access share');
  assert.equal((await w.call('GET',f.url,undefined,'ana',{},A,'ws-2')).statusCode,404,'is not intended for use');
  assert.equal((await w.call('GET','/v1/notebooks/'+f.notebook.ref.id,undefined,'bob',{},A,'ws-2')).statusCode,404,'the normal editor does not read the publisher\'s workspace');
  assert.equal((await f.clone()).statusCode,403,'receiving code does not grant creation in destination');
  await f.allowCreate();r=await f.clone();assert.equal(r.statusCode,201,r.body);const cloned=r.json();assert.equal(cloned.ref.workspaceId,'ws-2');assert.deepEqual(cloned.cells,cells);assert.ok(!r.body.includes('PRIVATE_OUTPUT_NOT_SHARED'));assert.ok(!('runtime' in cloned));
  assert.equal((await w.call('POST',f.url+'/clones',{name:'Wrong workspace',parentId:w.home},'bob',{},A,'ws-2')).statusCode,403,'publisher folder does not grant creation in consumer workspace');
  r=await f.clone();assert.equal(r.statusCode,201,r.body);assert.equal(r.json().ref.id,cloned.ref.id,'replay does not duplicate notebook');
  assert.equal((await f.clone('Different name')).statusCode,409,'equal key with different conflict payload');
  assert.equal((await w.call('POST',f.url+'/clones',{name:'x',parentId:f.parentId,includeOutputs:true},'bob',{},A,'ws-2')).statusCode,400);
  r=await w.call('PUT','/v1/notebooks/'+f.notebook.ref.id,{cells:[{...cells[0],source:'print("v2")'}]},'ana',{'if-match':String(original.headers.etag)});assert.equal(r.statusCode,200,r.body);
  r=await f.preview();assert.equal(r.statusCode,200,r.body);assert.equal(r.json().version,'v1');assert.deepEqual(r.json().cells,cells,'save source does not change shared snapshot');
  r=await w.call('POST',f.root,f.add,'ana',{'if-match':'"1"','idempotency-key':'capture-v1'});assert.equal(r.statusCode,201,r.body);assert.equal(r.json().revision,3);
  assert.equal((await w.call('POST',f.root,f.add,'ana',{'if-match':'"3"'})).statusCode,409,'aliases of the version is unchangeable');
  assert.equal((await w.call('POST',f.root,{...f.add,alias:'stale'},'ana',{'if-match':'"1"'})).statusCode,409);
  for(const tenant of [A,B])await w.app.withTenant(tenant,async s=>{
   const captured=await s.query('SELECT * FROM transformacao.open_notebook_snapshots'),members=await s.query('SELECT * FROM dados.open_share_notebooks');
   assert.equal(captured.rows.length,tenant===A?1:0);assert.equal(members.rows.length,tenant===A?1:0);
  });
  await assert.rejects(w.app.withTenant(A,s=>s.query('UPDATE transformacao.open_notebook_snapshots SET document=document')),e=>(e as {code:string}).code==='42501','snapshot não tem UPDATE pela aplicação');
  r=await w.call('PUT',f.delivery,{state:'suspended',assets:[],recipientIds:[]},'ana',{'if-match':'"3"'});assert.equal(r.statusCode,200,r.body);
  assert.equal((await f.preview()).statusCode,404);assert.equal((await f.clone('After revoke','after-revoke')).statusCode,404);
  r=await w.call('GET','/v1/notebooks/'+cloned.ref.id,undefined,'bob',{},A,'ws-2');assert.equal(r.statusCode,200,r.body);
  r=await w.call('PUT','/v1/notebooks/'+cloned.ref.id,{cells:[{...cells[0],source:'print("my copy")'}]},'bob',{'if-match':String(r.headers.etag)},A,'ws-2');assert.equal(r.statusCode,200,r.body);
 }finally{await w.close();}
});

test('Notebook Share: membership and source reading are live; removal and expiration do not return content by replay',async()=>{
 const f=await fixture(),{w}=f;
 try{
  await f.allowCreate();const copy=await f.clone();assert.equal(copy.statusCode,201,copy.body);const id=copy.json().ref.id as string;
  await w.app.withTenant(A,s=>revokeMembership(s,adminContext(A,WS),{workspaceId:WS,subjectId:'bob'}));
  assert.equal((await f.preview()).statusCode,404);assert.equal((await f.clone()).statusCode,404,'replay reviles recipient');
  await w.app.withTenant(A,s=>grantMembership(s,adminContext(A,WS),{workspaceId:WS,subjectId:'bob',subjectKind:'human',groups:[]}));
  assert.equal((await f.preview()).statusCode,200);
  await w.app.withTenant(A,async s=>{
   const rules=(await s.query<{policy_id:string;resource_kind:string;resource_id:string|null;operations:string[];allowed_columns:string[]}>("SELECT * FROM fundacao.effective_policies WHERE tenant_id=$1 AND workspace_id=$2 AND subject_kind='human' AND subject_id='ana' AND 'read'=ANY(operations)",[A,WS])).rows;
   for(const rule of rules)await publishPolicy(s,adminContext(A,WS),{policyId:rule.policy_id,workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind:rule.resource_kind,...(rule.resource_id?{id:rule.resource_id}:{})},operations:rule.operations,allowedColumns:rule.allowed_columns,expiresAt:new Date(0)});
  });
  assert.equal((await w.call('GET','/v1/notebooks/'+f.notebook.ref.id)).statusCode,404,'the origin lost reading also in the native service');
  assert.equal((await f.preview()).statusCode,404,'lost native reading of the publisher');assert.equal((await f.clone()).statusCode,404);
  assert.equal((await w.call('GET','/v1/open-sharing/notebooks/received',undefined,'bob',{},A,'ws-2')).json().items.length,0);
  assert.equal((await w.call('GET','/v1/notebooks/'+id,undefined,'bob',{},A,'ws-2')).statusCode,200,'clone independente preservado');
  const removed=await w.call('DELETE',f.root+'/analysis-v1',undefined,'ana',{'if-match':'"3"','idempotency-key':'remove-v1'});assert.equal(removed.statusCode,200,removed.body);
  assert.equal((await f.preview()).statusCode,404);
  assert.equal((await w.call('DELETE',f.root+'/analysis-v1',undefined,'ana',{'if-match':'"3"','idempotency-key':'remove-v1'})).statusCode,200);
 }finally{await w.close();}
});

test('Notebook Share: clone and native creation competitors use the same order of locks',async()=>{
 const f=await fixture(),{w}=f;
 let treeHeld!:()=>void,continueNative!:()=>void;
 const treeReady=new Promise<void>(resolve=>{treeHeld=resolve;}),proceed=new Promise<void>(resolve=>{continueNative=resolve;});
 let native:Promise<unknown>|undefined,cloning:ReturnType<typeof f.clone>|undefined;
 try{
  await f.allowCreate();
  const runs=createRunsService({policy:w.policy}),queries=createQueriesService({runs,catalog:w.catalog,policy:w.policy});
  const notebooks=createNotebooksService({runs,queries,catalog:w.catalog,policy:w.policy,cursorKey:Buffer.alloc(32,1)});
  native=w.app.withTenant(A,async s=>{
   await s.query("SET LOCAL statement_timeout='10s'");await lockWorkspace(s,'ws-2');treeHeld();await proceed;
   return unwrap(await notebooks.create(s,identityOf(A,'bob',{workspaceId:'ws-2'}),{name:'Native concurrent',parentId:f.parentId,language:'python',cells},'native-concurrent',{requestId:'native-concurrent'}));
  });
  await treeReady;cloning=f.clone('Clone concurrent','clone-concurrent');
  let waiting=false;
  for(let n=0;n<200&&!waiting;n++){
   const locks=await w.db.admin.query<{n:number}>(`SELECT count(*)::int AS n FROM pg_locks WHERE locktype='advisory' AND NOT granted
    AND classid=((hashtextextended($1,0)>>32)&4294967295)::oid AND objid=(hashtextextended($1,0)&4294967295)::oid`,['workspace-tree\n'+A+'\nws-2']);
   waiting=locks.rows[0]!.n>0;if(!waiting)await new Promise(resolve=>setTimeout(resolve,25));
  }
  assert.ok(waiting,'clone is waiting for the tree retained by native creation');continueNative();
  const [created,cloned]=await Promise.all([native,cloning]);assert.ok(created);assert.equal(cloned.statusCode,201,cloned.body);
 }finally{continueNative();await Promise.allSettled([native,cloning]);await w.close();}
});

test('Notebook Share by protocol: only the assigned Open recipient reads static copy; another Open, opt-out and revocation cut',async()=>{
 const origin='https://sharing.example.invalid',w=await dat100World({sqlGateway:{origin}});
 try{
  const setting=async(body:object)=>{const current=await w.call('GET','/v1/metastore',undefined,'admin');const r=await w.call('PATCH','/v1/metastore',body,'admin',{'if-match':current.headers.etag as string});assert.equal(r.statusCode,200,r.body);};
  const openRecipient=async(name:string)=>{const r=await w.call('POST','/v1/open-sharing/recipients/open',{name,description:''},'admin');assert.equal(r.statusCode,201,r.body);return r.json();};
  const activate=async(id:string)=>{const a=await w.call('GET','/v1/open-sharing/recipients/'+id+'/activation',undefined,'admin');assert.equal(a.statusCode,200,a.body);const u=new URL(a.json().activationLink);const d=await w.api.inject({method:'POST',url:u.pathname+u.search,payload:{}});assert.equal(d.statusCode,200,d.body);return JSON.parse(d.body).bearerToken as string;};
  await setting({externalSharingEnabled:true,recipientTokenLifetimeSeconds:3600});
  const created=await w.call('POST','/v1/notebooks',{name:'Protocol analysis',parentId:w.home,language:'python',cells});assert.equal(created.statusCode,201,created.body);const notebook=created.json();
  await w.db.admin.query(`UPDATE transformacao.notebook_versions SET document=jsonb_set(document,'{outputs}',$4::jsonb) WHERE tenant_id=$1 AND workspace_id=$2 AND notebook_id=$3`,
   [A,WS,notebook.ref.id,JSON.stringify([{cellId:'one',run:{tenantId:A,workspaceId:WS,kind:'run',id:'private-run',version:'v1'},attemptId:'private-attempt',kind:'text',text:'PRIVATE_OUTPUT_NOT_SHARED',truncated:false}])]);
  const sh=await w.call('POST','/v1/open-sharing/shares',{name:'proto_share',description:''},'admin');assert.equal(sh.statusCode,201,sh.body);const share=sh.json().id as string;
  await w.app.withTenant(A,s=>s.query('UPDATE dados.open_shares SET owner_subject_id=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND share_id=$3',[A,WS,share,'ana']));
  const assigned=await openRecipient('assigned'),outsider=await openRecipient('outsider');
  const pat=await activate(assigned.id),otherPat=await activate(outsider.id);
  let r=await w.call('POST','/v1/open-sharing/shares/'+share+'/notebooks',{notebookId:notebook.ref.id,version:'v1',alias:'analysis-v1'},'ana',{'if-match':'"1"','idempotency-key':'proto-capture'});assert.equal(r.statusCode,201,r.body);
  r=await w.call('PUT','/v1/open-sharing/shares/'+share+'/delivery',{state:'active',assets:[],recipientIds:[assigned.id]},'ana',{'if-match':'"2"'});assert.equal(r.statusCode,200,r.body);
  const call=(url:string,secret=pat)=>w.api.inject({method:'GET',url,headers:{authorization:'Bearer '+secret}});
  const base='/v1/open-sharing/protocol/'+WS+'/shares/proto_share/notebooks';
  r=await call(base);assert.equal(r.statusCode,200,r.body);assert.deepEqual(r.json().items.map((x:any)=>[x.name,x.share,x.version]),[['analysis-v1','proto_share','v1']]);assert.ok(!r.body.includes(notebook.ref.id),'original document id does not exit by protocol');
  r=await call(base+'/analysis-v1');assert.equal(r.statusCode,200,r.body);assert.deepEqual(r.json().cells,cells);assert.deepEqual(Object.keys(r.json()).sort(),['alias','cells','contentDigest','language','version']);assert.ok(!r.body.includes('PRIVATE_OUTPUT_NOT_SHARED'));assert.equal(r.headers['cache-control'],'no-store');
  assert.equal((await call(base+'/missing')).statusCode,404);
  assert.equal((await call(base,otherPat)).statusCode,404,'Open not assigned to share does not see list');assert.equal((await call(base+'/analysis-v1',otherPat)).statusCode,404);
  assert.equal((await w.api.inject({method:'GET',url:base})).statusCode,401);
  assert.equal((await w.call('GET',base,undefined,'admin')).statusCode,403,'human session is not protocol credential');
  assert.equal((await w.call('GET',base+'/analysis-v1',undefined,'bob',{},A,'ws-2')).statusCode,403);
  await setting({externalSharingEnabled:false});assert.equal((await call(base+'/analysis-v1')).statusCode,404,'opt-out cuts reading');await setting({externalSharingEnabled:true});
  assert.equal((await call(base+'/analysis-v1')).statusCode,200);
  r=await w.call('PUT','/v1/open-sharing/shares/'+share+'/delivery',{state:'active',assets:[],recipientIds:[]},'ana',{'if-match':'"3"'});assert.equal(r.statusCode,200,r.body);
  assert.equal((await call(base)).statusCode,404,'no assignment there is no notebook');
  r=await w.call('PUT','/v1/open-sharing/shares/'+share+'/delivery',{state:'active',assets:[],recipientIds:[assigned.id]},'ana',{'if-match':'"4"'});assert.equal(r.statusCode,200,r.body);
  assert.equal((await call(base+'/analysis-v1')).statusCode,200);
  r=await w.call('POST','/v1/open-sharing/recipients/'+assigned.id+'/revoke',{},'admin',{'if-match':'"1"'});assert.equal(r.statusCode,200,r.body);
  assert.equal((await call(base+'/analysis-v1')).statusCode,401,'Repealed recipient loses credentials');
  const audit=await w.app.withTenant(A,s=>s.query<{decision:string}>("SELECT decision FROM fundacao.audit WHERE tenant_id=$1 AND operation LIKE 'open-sharing.share.notebooks.protocol%'",[A]));assert.ok(audit.rows.some(x=>x.decision==='allowed'),'protocol readings stay on track');
 }finally{await w.close();}
});
