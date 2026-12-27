// Public procurement and privacy: external client does not receive hidden columns; revocation cuts previous URLs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {dat100World,A,B,WS} from './dat100-world.ts';
import {unwrap,ensureDefaultNamespaces,registerRowFilter} from '@datacube/catalog';
import {publishPolicy} from '@datacube/policy';
import {grantMembership} from '@datacube/identity';
import {adminContext} from '@datacube/runs/testing';
import {identityOf} from '../../../runs/test/pg/world.ts';
import {sharingParquet} from '../../../storage/src/sharing-parquet.ts';
import {decodeSnapshotParquet} from '../../../storage/src/snapshot-parquet.ts';
import {readSharingTicket} from '../../src/open-sharing-ticket.ts';
import {redactText} from '@datacube/telemetry';
import type {LogicalSchema,TypedValue} from '@datacube/contracts-ts';

const old=process.env.DATACUBE_DEFAULT_WORKSPACE;process.env.DATACUBE_DEFAULT_WORKSPACE=WS;
test.after(()=>{if(old===undefined)delete process.env.DATACUBE_DEFAULT_WORKSPACE;else process.env.DATACUBE_DEFAULT_WORKSPACE=old;});
test('OpenSharing Protocol: Real PAT, exact NDJSON/Parquet, filter conflict denies and revocation cuts emitted capacity',async()=>{
 const schema:LogicalSchema={schemaVersion:'v1',columns:[{name:'id',type:'integer',nullable:false},{name:'secret',type:'string',nullable:false},{name:'amount',type:'decimal',precision:38,scale:6,nullable:false}]};
 const input:TypedValue[][]=[[{type:'integer',value:'9007199254740993'},{type:'string',value:'TOP_PRIVATE'},{type:'decimal',value:'4503599627370506.515000'}],[{type:'integer',value:'2'},{type:'string',value:'OTHER_PRIVATE'},{type:'decimal',value:'-0.010000'}]];
 const physical=sharingParquet(schema.columns,input);let hook:(()=>Promise<void>)|undefined;
 const w=await dat100World({sqlGateway:{origin:'https://sharing.example.invalid'},sharingReader:{async *read(request){assert.equal(request.tenantId,A);assert.equal(request.workspaceId,'ws-2');if(hook){const fn=hook;hook=undefined;await fn();}for await(const e of decodeSnapshotParquet(physical,request.schema.columns))if(e.kind==='batch')yield e.batch;}}});
 try{
  const ana=identityOf(A,'ana',{workspaceId:WS}),ctx={requestId:'sharing-protocol-fixture'};
  const dataset=await w.app.withTenant(A,async s=>{
   await ensureDefaultNamespaces(s,WS,{principal:ana.principal,requestId:ctx.requestId});
   await grantMembership(s,adminContext(A,'ws-2'),{workspaceId:'ws-2',subjectId:'bob',subjectKind:'human',groups:['users']});
   const a=unwrap(await w.catalog.createAsset(s,ana,{parent:null,kind:'dataset',name:'orders_protocol',classification:'internal'},'protocol-asset',ctx));
   await publishPolicy(s,adminContext(A,WS),{policyId:'protocol-owner',workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind:'dataset',id:a.ref.id},operations:['read','write'],allowedColumns:schema.columns.map(c=>c.name)});
   unwrap(await w.catalog.commitSnapshot(s,ana,{commit:{dataset:a.ref,expectedSnapshotId:null,newSnapshotId:'snapshot-protocol',metadataDigest:'sha256:'+'1'.repeat(64),runId:'run-protocol',attemptId:'a1',fencingToken:1,idempotencyKey:'commit-protocol',validatedOutputDigest:'sha256:'+'2'.repeat(64)},schema,format:'iceberg',physicalBinding:{tenantId:A,workspaceId:WS,kind:'iceberg-binding',id:'binding-protocol',version:'v1'}},ctx));
   await w.catalog.registerTable(s,WS,{catalog:'workspace',schema:'default',table:'orders_protocol',datasetId:a.ref.id,createdBy:'ana',now:new Date(),ownershipActor:ana.principal});return a.ref.id;
  });
  let response=await w.call('POST','/v1/open-sharing/shares',{name:'protocol_share',description:''},'admin');assert.equal(response.statusCode,201,response.body);const share=response.json().id;
  await w.app.withTenant(A,s=>s.query('UPDATE dados.open_shares SET owner_subject_id=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND share_id=$3',[A,WS,share,'ana']));
  response=await w.call('POST','/v1/open-sharing/recipients',{name:'protocol_bob',description:'',workspaceId:'ws-2',subjectId:'bob',subjectKind:'human'},'admin');assert.equal(response.statusCode,201,response.body);const recipient=response.json().id;
  const delivery='/v1/open-sharing/shares/'+share+'/delivery',config={state:'active',assets:[{datasetId:dataset,columns:['id','amount']}],recipientIds:[recipient]};
  response=await w.call('PUT',delivery,config,'ana',{'if-match':'"1"'});assert.equal(response.statusCode,200,response.body);
  const issue=async()=>{const r=await w.call('POST','/v1/access-tokens',{name:'Sharing client',expiresAt:new Date(Date.now()+3600000).toISOString(),scopes:[{family:'dados',access:'read'}]},'bob',{},A,'ws-2');assert.equal(r.statusCode,201,r.body);return r.json();};
  const token=await issue();let serial=0;
  const call=(method:'GET'|'POST',url:string,payload?:object,auth=token.secret)=>w.api.inject({method,url,headers:{authorization:'Bearer '+auth,'x-request-id':'protocol-'+(++serial)},...(payload?{payload}:{})});
  const prefix='/v1/open-sharing/protocol/'+WS,path=prefix+'/shares/protocol_share/schemas/default/tables/orders_protocol';
  assert.equal((await w.api.inject({method:'GET',url:prefix+'/shares'})).statusCode,401);
  assert.equal((await w.call('GET',prefix+'/shares',undefined,'bob',{},A,'ws-2')).statusCode,403,'session is not PAT consumer');
  response=await call('GET',prefix+'/shares');assert.equal(response.statusCode,200,response.body);assert.deepEqual(response.json().items,[{name:'protocol_share',id:share}]);
  assert.equal((await call('GET','/v1/open-sharing/protocol/other/shares')).json().items.length,0);
  assert.equal((await w.call('GET',prefix+'/shares',undefined,'bob',{},B,'ws-2')).statusCode,403);
  response=await call('GET',prefix+'/shares?maxResults=0');assert.equal(response.statusCode,200);assert.deepEqual(response.json().items,[]);assert.ok(response.json().nextPageToken);
  response=await call('GET',path+'/version');assert.equal(response.statusCode,200,response.body);assert.equal(response.headers['delta-table-version'],'1');
  response=await call('GET',path+'/metadata');assert.equal(response.statusCode,200,response.body);const meta=response.body.trim().split('\n').map(line=>JSON.parse(line));assert.deepEqual(JSON.parse(meta[1].metaData.schemaString).fields.map((c:any)=>c.name),['id','amount']);
  const query=async()=>{const r=await call('POST',path+'/query',{});assert.equal(r.statusCode,200,r.body);return r.body.trim().split('\n').map(line=>JSON.parse(line)).find((l:any)=>l.file).file;};
  const file=await query(),url=new URL(file.url);assert.equal(url.origin,'https://sharing.example.invalid');assert.equal(url.pathname,prefix+'/files');
  response=await call('POST',path+'/query');assert.equal(response.statusCode,200,response.body);
  // DAT-301: a stop reading does not hold that of another credential; the same credentials does not open the second.
  const other=await issue();let open=()=>{},entered=()=>{};const held=new Promise<void>(r=>{open=r;}),inside=new Promise<void>(r=>{entered=r;});
  hook=async()=>{entered();await held;};const slow=call('POST',path+'/query',{});await inside;
  assert.equal((await call('POST',path+'/query',{})).statusCode,429,'a reading by credential');
  assert.equal((await call('POST',path+'/query',{},other.secret)).statusCode,200,'another credential keeps reading');
  open();assert.equal((await slow).statusCode,200);assert.equal((await call('POST',path+'/query',{})).statusCode,200,'a vaga volta');
  // DAT-300: with the anonymous IP quota exhausted, valid token follows; invalid attempt is refused.
  await w.db.admin.query("INSERT INTO fundacao.api_rate_limits(tenant_id,bucket,window_no,attempts) SELECT 'api-auth',b,floor(extract(epoch FROM clock_timestamp())/60)::bigint+d,601 FROM generate_series(0,63) b,(VALUES(0)) v(d) ON CONFLICT(tenant_id,bucket) DO UPDATE SET window_no=EXCLUDED.window_no,attempts=601");
  assert.equal((await call('GET',prefix+'/shares')).statusCode,200,'IP quota does not drop valid credentials');
  assert.equal((await call('GET',prefix+'/shares',undefined,'dcpat.invalido')).statusCode,429);
  await w.db.admin.query("DELETE FROM fundacao.api_rate_limits WHERE tenant_id='api-auth'");
  assert.equal((await call('POST',path+'/query',{sql:'SELECT secret FROM orders_protocol'})).statusCode,400);
  assert.equal((await call('POST',path+'/query',{timestamp:'2020-01-01T00:00:00Z'})).statusCode,422);
  const ticket=url.searchParams.get('ticket')!;assert.ok(!JSON.stringify(readSharingTicket(w.policy.versionKey,ticket)).includes(token.secret));assert.ok(!redactText(ticket).includes(ticket));
  assert.throws(()=>readSharingTicket(w.policy.versionKey,ticket,Date.now()+60001),(e:any)=>e.status===401);
  response=await w.api.inject({method:'GET',url:url.pathname+url.search});assert.equal(response.statusCode,200,response.body);assert.equal(response.rawPayload.length,file.size);assert.equal(response.headers['cache-control'],'no-store');assert.ok(!response.rawPayload.includes(Buffer.from('PRIVATE')));
  const visible=schema.columns.filter(c=>c.name!=='secret'),read:TypedValue[][]=[];for await(const e of decodeSnapshotParquet(response.rawPayload,visible))if(e.kind==='batch')read.push(...e.batch);assert.deepEqual(read,input.map(row=>[row[0],row[2]]));
  response=await w.api.inject({method:'GET',url:url.pathname+url.search,headers:{range:'bytes=0-3'}});assert.equal(response.statusCode,206,response.body);assert.equal(response.body,'PAR1');
  // It adulteres a character with significant bits of signature (the latter only loads fill bits and makes the proof random).
  const tampered=ticket.slice(0,ticket.lastIndexOf('.')+1)+(ticket.at(-43)==='A'?'B':'A')+ticket.slice(-42);
  assert.equal((await w.api.inject({method:'GET',url:url.pathname+'?ticket='+encodeURIComponent(tampered)})).statusCode,401);
  // Filter uses a column that the consumer cannot receive; aplica-se before projection.
  await w.app.withTenant(A,async s=>{const filter=await registerRowFilter(s,adminContext(A,WS),{column:'secret',operator:'in',values:[{type:'string',value:'TOP_PRIVATE'}]});await publishPolicy(s,adminContext(A,WS),{policyId:'protocol-filter',workspaceId:WS,subject:{kind:'human',id:'bob'},resource:{kind:'dataset',id:dataset},operations:['read'],allowedColumns:['id','amount'],rowFilterDigest:filter.digest});});
  assert.equal((await w.api.inject({method:'GET',url:url.pathname+url.search})).statusCode,404,'policy changed: previous URL does not deliver wide version');
  assert.equal((await call('POST',path+'/query',{})).statusCode,404,'divergent filters are rejected by the native Policy; protocol does not extend the decision');
  await w.app.withTenant(A,s=>publishPolicy(s,adminContext(A,WS),{policyId:'protocol-filter',workspaceId:WS,subject:{kind:'human',id:'bob'},resource:{kind:'dataset',id:dataset},operations:['read'],allowedColumns:['id','amount'],expiresAt:new Date(0)}));
  const resumed=await query(),resumedUrl=new URL(resumed.url);
  response=await w.call('PUT',delivery,{state:'suspended',assets:[],recipientIds:[]},'ana',{'if-match':'"2"'});assert.equal(response.statusCode,200,response.body);
  assert.equal((await w.api.inject({method:'GET',url:resumedUrl.pathname+resumedUrl.search})).statusCode,404);assert.equal((await call('POST',path+'/query',{})).statusCode,404);
  response=await w.call('PUT',delivery,config,'ana',{'if-match':'"3"'});assert.equal(response.statusCode,200,response.body);const restored=await query(),restoredUrl=new URL(restored.url);
  // Repeal during physical reading is also reread before any byte of the response.
  hook=async()=>{const r=await w.call('DELETE','/v1/access-tokens/'+token.token.id,undefined,'bob',{'if-match':token.token.etag},A,'ws-2');assert.equal(r.statusCode,200,r.body);};
  response=await w.api.inject({method:'GET',url:restoredUrl.pathname+restoredUrl.search});assert.equal(response.statusCode,401,response.body);assert.equal((await call('POST',path+'/query',{})).statusCode,401);
 }finally{await w.close();}
});
