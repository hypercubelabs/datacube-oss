// CON-06 (consumer, slice 2): catalogue created from the share of an imported provider and reading the tables, with Datacube itself publishing
// in loopback. Proof: real lines downloaded by the barrier (Parquet protocol); column outside share never appears; who does not have SELECT
// is refused; another workspace and other tenant do not see the catalog; SELECT with WHERE/ORDER BY/LIMIT in the editor becomes readable derivative
// result in GET /v1/results/{run}; rejected writing; presigned URL pointing to private IP is refused by the barrier; revocation in publisher, profile
// expired and provider removal cut with clear motive; no token in response, trail or receipt.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import {ensureDefaultNamespaces,unwrap} from '@datacube/catalog';
import {publishPolicy} from '@datacube/policy';
import {createSecrets,keyEntryOf} from '@datacube/secrets';
import {adminContext,testBudget} from '@datacube/runs/testing';
import {dat100World,A,B,WS} from './dat100-world.ts';
import type {Dat100World} from './dat100-world.ts';
import {identityOf} from '../../../runs/test/pg/world.ts';
import {sharingParquet} from '../../../storage/src/sharing-parquet.ts';
import {decodeSnapshotParquet} from '../../../storage/src/snapshot-parquet.ts';
import {sharingEgress} from '../../src/open-sharing-consumer.ts';
import type {LogicalSchema,TypedValue} from '@datacube/contracts-ts';

const prior=process.env.DATACUBE_DEFAULT_WORKSPACE;process.env.DATACUBE_DEFAULT_WORKSPACE=WS;
test.after(()=>{if(prior===undefined)delete process.env.DATACUBE_DEFAULT_WORKSPACE;else process.env.DATACUBE_DEFAULT_WORKSPACE=prior;});
const freePort=()=>new Promise<number>((resolve,reject)=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const port=(s.address() as net.AddressInfo).port;s.close(()=>resolve(port));});s.on('error',reject);});
async function setting(w:Dat100World,body:object){const current=await w.call('GET','/v1/metastore',undefined,'admin');const r=await w.call('PATCH','/v1/metastore',body,'admin',{'if-match':current.headers.etag as string});assert.equal(r.statusCode,200,r.body);}
async function profileOf(w:Dat100World,recipientId:string){
 const access=await w.call('GET','/v1/open-sharing/recipients/'+recipientId+'/activation',undefined,'admin');assert.equal(access.statusCode,200,access.body);
 const u=new URL(access.json().activationLink);const r=await w.api.inject({method:'POST',url:u.pathname+u.search,payload:{}});assert.equal(r.statusCode,200,r.body);
 return JSON.parse(r.body) as {shareCredentialsVersion:number;endpoint:string;bearerToken:string;expirationTime:string};
}
/** Delta Sharing FALSO Loopback Provider: Delivers a table whose pre-signed URL points to the private network. */
function fakeProvider(fileUrl:string){
 const ndjson=(lines:object[])=>lines.map(l=>JSON.stringify(l)).join('\n')+'\n';
 const meta=[{protocol:{minReaderVersion:1}},{metaData:{id:'11111111-2222-3333-4444-555555555555',format:{provider:'parquet'},schemaString:JSON.stringify({type:'struct',fields:[{name:'id',type:'long',nullable:false,metadata:{}}]}),partitionColumns:[]}}];
 const server=http.createServer((req,res)=>{
  const url=new URL(req.url!,'http://x'),p=url.pathname;
  const json=(body:object)=>{res.setHeader('content-type','application/json');res.end(JSON.stringify(body));};
  if(p==='/p/shares')return json({items:[{name:'evil_share'}]});
  if(p==='/p/shares/evil_share/all-tables')return json({items:[{name:'t',schema:'s',share:'evil_share'}]});
  if(p==='/p/shares/evil_share/schemas/s/tables/t/metadata'){res.setHeader('content-type','application/x-ndjson');return res.end(ndjson(meta));}
  if(p==='/p/shares/evil_share/schemas/s/tables/t/query'){res.setHeader('content-type','application/x-ndjson');return res.end(ndjson([...meta,{file:{url:fileUrl,id:'f1',partitionValues:{},size:10,expirationTimestamp:Date.now()+60000}}]));}
  res.statusCode=404;res.end('{}');
 });
 return new Promise<{origin:string;close:()=>Promise<void>}>(resolve=>server.listen(0,'127.0.0.1',()=>resolve({origin:'http://127.0.0.1:'+(server.address() as net.AddressInfo).port,close:()=>new Promise(r=>server.close(()=>r()))})));
}
// DNS injected: `private.invalid` (public name, https on 443) solves for private network; the barrier refuses after resolving, before connecting.
const consumerOptions={allowInsecureLoopback:true,client:{egress:(_kind:'endpoint'|'file')=>sharingEgress({allowInsecureLoopback:true,allowQuery:true}),lookup:async(host:string)=>host==='private.invalid'?['10.255.255.1']:[],protocolTimeoutMs:5000,fileTimeoutMs:5000}};

test('OpenSharing catalog from the share: protocol tables, previous and real SELECT by barrier, permissions, isolation, private IP, revocation and removal',async()=>{
 const schema:LogicalSchema={schemaVersion:'v1',columns:[{name:'id',type:'integer',nullable:false},{name:'name',type:'string',nullable:false},{name:'secret',type:'string',nullable:false}]};
 const rows:TypedValue[][]=[[{type:'integer',value:'1'},{type:'string',value:'alpha'},{type:'string',value:'PRIVATE_COLUMN'}],[{type:'integer',value:'2'},{type:'string',value:'beta'},{type:'string',value:'PRIVATE_COLUMN'}],[{type:'integer',value:'3'},{type:'string',value:'gamma'},{type:'string',value:'PRIVATE_COLUMN'}]];
 const physical=sharingParquet(schema.columns,rows);
 const port=await freePort(),origin='http://127.0.0.1:'+port,fake=await fakeProvider('https://private.invalid/private/file.parquet');
 const w=await dat100World({secrets:createSecrets({keyring:{current:keyEntryOf(randomBytes(32)),previous:[]}}),sqlGateway:{origin},openSharingConsumer:consumerOptions,
  sharingReader:{async *read(request){for await(const e of decodeSnapshotParquet(physical,request.schema.columns))if(e.kind==='batch')yield e.batch;}}});
 try{
  await w.api.listen({port,host:'127.0.0.1'});
  // --- publisher: share with id and name (secret stays out) for an Open recipient ---
  await setting(w,{externalSharingEnabled:true,recipientTokenLifetimeSeconds:3600});
  const ana=identityOf(A,'ana',{workspaceId:WS}),ctx={requestId:'consumer-fixture'};
  const dataset=await w.app.withTenant(A,async s=>{
   await ensureDefaultNamespaces(s,WS,{principal:ana.principal,requestId:ctx.requestId});
   // The metastore admin imports the provider; CREATE CATALOG (and the tables datasets) follow the common policy: granted here as the world does for the year.
   for(const kind of ['catalog','schema','dataset','query'])await publishPolicy(s,adminContext(A,WS),{policyId:'consumer-admin-'+kind,workspaceId:WS,subject:{kind:'human',id:'admin'},resource:{kind},operations:['create','read','write','execute'],allowedColumns:['id']});
   const a=unwrap(await w.catalog.createAsset(s,ana,{parent:null,kind:'dataset',name:'orders_src',classification:'internal'},'consumer-asset',ctx));
   await publishPolicy(s,adminContext(A,WS),{policyId:'consumer-owner',workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind:'dataset',id:a.ref.id},operations:['read','write'],allowedColumns:schema.columns.map(c=>c.name)});
   unwrap(await w.catalog.commitSnapshot(s,ana,{commit:{dataset:a.ref,expectedSnapshotId:null,newSnapshotId:'snapshot-consumer',metadataDigest:'sha256:'+'1'.repeat(64),runId:'run-consumer',attemptId:'a1',fencingToken:1,idempotencyKey:'commit-consumer',validatedOutputDigest:'sha256:'+'2'.repeat(64)},schema,format:'iceberg',physicalBinding:{tenantId:A,workspaceId:WS,kind:'iceberg-binding',id:'binding-consumer',version:'v1'}},ctx));
   await w.catalog.registerTable(s,WS,{catalog:'workspace',schema:'default',table:'orders_src',datasetId:a.ref.id,createdBy:'ana',now:new Date(),ownershipActor:ana.principal});return a.ref.id;
  });
  let r=await w.call('POST','/v1/open-sharing/shares',{name:'orders_share',description:''},'admin');assert.equal(r.statusCode,201,r.body);const share=r.json().id;
  await w.app.withTenant(A,s=>s.query('UPDATE dados.open_shares SET owner_subject_id=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND share_id=$3',[A,WS,share,'ana']));
  r=await w.call('POST','/v1/open-sharing/recipients/open',{name:'consumer_side',description:''},'admin');assert.equal(r.statusCode,201,r.body);const recipient=r.json();
  r=await w.call('PUT','/v1/open-sharing/shares/'+share+'/delivery',{state:'active',assets:[{datasetId:dataset,columns:['id','name']}],recipientIds:[recipient.id]},'ana',{'if-match':'"1"'});assert.equal(r.statusCode,200,r.body);
  const profile=await profileOf(w,recipient.id),token=profile.bearerToken;
  // --- consumer: import the provider and create the catalog from share ---
  r=await w.call('POST','/v1/open-sharing/providers',{name:'partner',description:'',profile},'admin');assert.equal(r.statusCode,201,r.body);const provider=r.json();
  const catalogs='/v1/open-sharing/providers/'+provider.id+'/catalogs';
  assert.equal((await w.call('POST',catalogs,{name:'partner_orders',share:'orders_share'},'bob')).statusCode,404,'bob doesn\'t see the provider');
  assert.equal((await w.call('POST',catalogs,{name:'partner_orders',share:'nope'},'admin')).statusCode,404,'share inexistente no provedor');
  assert.equal((await w.call('POST',catalogs,{name:'Partner-Orders',share:'orders_share'},'admin')).statusCode,400);
  r=await w.call('POST',catalogs,{name:'partner_orders',share:'orders_share'},'admin');assert.equal(r.statusCode,201,r.body);const created=r.json();
  assert.equal(created.providerId,provider.id);assert.equal(created.share,'orders_share');assert.equal(created.schemas,1);assert.equal(created.tables,1);assert.equal(r.headers.location,'/v1/open-sharing/catalogs/partner_orders');
  assert.equal((await w.call('POST',catalogs,{name:'partner_orders',share:'orders_share'},'admin')).statusCode,409,'catalog name already used');
  r=await w.call('GET','/v1/open-sharing/catalogs/partner_orders/tables',undefined,'admin');assert.equal(r.statusCode,200,r.body);
  assert.deepEqual(r.json().items.map((t:any)=>[t.schema,t.name,t.shareSchema,t.shareTable,t.columns.map((c:any)=>c.name)]),[['default','orders_src','default','orders_src',['id','name']]]);
  r=await w.call('GET','/v1/open-sharing/catalogs/partner_orders/tables/default/orders_src',undefined,'admin');assert.equal(r.statusCode,200,r.body);assert.ok(!r.body.includes('secret'),'column outside share does not exist for the consumer');
  // The catalog appears in the common tree with the table marked as `foreign` (read only). Catalog is object of the metastore: who does not have USE CATALOG in another workspace (bob) and another tenant do not see it.
  r=await w.call('GET','/v1/catalogs/partner_orders/schemas/default/tables',undefined,'admin');assert.equal(r.statusCode,200,r.body);assert.deepEqual(r.json().items.map((t:any)=>[t.name,t.tableType]),[['orders_src','foreign']]);
  assert.equal((await w.call('GET','/v1/open-sharing/catalogs/partner_orders',undefined,'bob',{},A,'ws-2')).statusCode,404,'other workspace without USE CATALOG');
  assert.equal((await w.call('GET','/v1/open-sharing/catalogs/partner_orders',undefined,'admin',{},B)).statusCode,404,'other tenant');
  assert.deepEqual((await w.call('GET','/v1/open-sharing/catalogs',undefined,'admin',{},B)).json().items,[]);
  const budget={...testBudget,memoryBytes:256*1024**2,outputBytes:65536},runBody=(id:string)=>({query:{tenantId:A,workspaceId:WS,kind:'query',id,version:'1'},parameters:{},budget});
  // --- prior: actual provider lines (Parquet downloaded by the barrier), without the private column; bob without SELECT receives 404 ---
  const rowsUrl='/v1/open-sharing/catalogs/partner_orders/tables/default/orders_src/rows';
  r=await w.call('GET',rowsUrl+'?limit=2',undefined,'admin');assert.equal(r.statusCode,200,r.body);
  assert.deepEqual(r.json(),{schema:{schemaVersion:'v1',columns:[{name:'id',type:'integer',nullable:false},{name:'name',type:'string',nullable:false}]},rows:[[{type:'integer',value:'1'},{type:'string',value:'alpha'}],[{type:'integer',value:'2'},{type:'string',value:'beta'}]],rowCount:3,truncated:true});
  assert.ok(!r.body.includes('PRIVATE_COLUMN')&&!r.body.includes(token));
  assert.equal((await w.call('GET',rowsUrl,undefined,'bob')).statusCode,404,'without SELECT');
  assert.equal((await w.call('GET',rowsUrl,undefined,'bob',{},A,'ws-2')).statusCode,404,'other workspace without SELECT');
  r=await w.call('GET','/v1/tables/partner_orders/default/orders_src/sample?limit=1',undefined,'admin');assert.equal(r.statusCode,200,r.body);assert.equal(r.json().rows.length,1,'Catalog Explorer sample responds 200 with lines');
  // Linked catalog. A user in another workspace needs SELECT, USE CATALOG and USE SCHEMA. Missing grants return 404. The token stays in the provider's source workspace.
  const sharedDataset=(await w.call('GET','/v1/open-sharing/catalogs/partner_orders/tables',undefined,'admin')).json().items[0].dataset.id as string;
  const grant=async(kind:string,id:string,level:string)=>{const current=await w.call('GET','/v1/permissions/'+kind+'/'+encodeURIComponent(id),undefined,'admin');assert.equal(current.statusCode,200,current.body);const changed=await w.call('PUT','/v1/permissions/'+kind+'/'+encodeURIComponent(id),{changes:[{principal:{kind:'human',id:'bob'},level}]},'admin',{'if-match':current.headers.etag as string});assert.equal(changed.statusCode,200,changed.body);};
  await grant('catalog','partner_orders','USE CATALOG');await grant('schema','partner_orders.default','USE SCHEMA');await grant('dataset',sharedDataset,'SELECT');
  const bindings=await w.call('GET','/v1/catalogs/partner_orders/workspaces',undefined,'admin');assert.equal(bindings.statusCode,200,bindings.body);
  r=await w.call('PUT','/v1/catalogs/partner_orders/workspaces',{mode:'isolated',workspaces:[{id:WS,access:'read_write'},{id:'ws-2',access:'read_only'}]},'admin',{'if-match':bindings.headers.etag as string});assert.equal(r.statusCode,200,'catálogo vinculado ao ws-2: '+r.body);
  r=await w.call('GET',rowsUrl+'?limit=1',undefined,'bob',{},A,'ws-2');assert.equal(r.statusCode,200,'bob do ws-2 com SELECT + USE lê o catálogo vinculado: '+r.body);assert.deepEqual(r.json().rows,[[{type:'integer',value:'1'},{type:'string',value:'alpha'}]]);
  // Repealing the SELECT of the bob cuts the ws-2 reading again (USE CATALOG/USE SCHEMA alone do not read).
  {const current=await w.call('GET','/v1/permissions/dataset/'+encodeURIComponent(sharedDataset),undefined,'admin');const row=current.json().grants.find((g:any)=>g.principal.kind==='human'&&g.principal.id==='bob'&&g.level==='SELECT'&&!g.inheritedFrom);assert.ok(row,'bob grant SELECT exists');
   const revoked=await w.call('PUT','/v1/permissions/dataset/'+encodeURIComponent(sharedDataset),{changes:[{principal:{kind:'human',id:'bob'},level:null,policyId:row.policyId}]},'admin',{'if-match':current.headers.etag as string});assert.equal(revoked.statusCode,200,revoked.body);}
  assert.equal((await w.call('GET',rowsUrl,undefined,'bob',{},A,'ws-2')).statusCode,404,'ws-2 bob without SELECT no longer reads');
  // --- data policy (ABAC) with column mask on the shared table: previous and SELECT close with 422 until it leaves (Parquet comes whole from the provider) ---
  const masked=await w.call('POST','/v1/policies',{name:'mask_shared_name',type:'column_mask',securable:'dataset:'+sharedDataset,expression:'NULL',columns:['name'],toPrincipals:['admin']},'admin');assert.equal(masked.statusCode,201,masked.body);
  r=await w.call('GET',rowsUrl,undefined,'admin');assert.equal(r.statusCode,422,'máscara anexada fecha a prévia: '+r.body);assert.ok(r.json().message.includes('GOVERNANCE'));assert.ok(!r.body.includes('alpha'));
  r=await w.call('POST','/v1/queries:save',{queryId:'q-masked',sql:'SELECT name FROM partner_orders.default.orders_src',dialect:'duckdb',parameters:null},'admin');
  if(r.statusCode===201)r=await w.call('POST','/v1/queries',runBody('q-masked'),'admin');
  // The editor already refuses to save (the federated door denies table: 404) or when running (422): never reaches the lines.
  assert.ok(r.statusCode===422||r.statusCode===404,'máscara anexada fecha o SELECT: '+r.statusCode+' '+r.body);assert.ok(!r.body.includes('alpha'));
  assert.equal((await w.call('DELETE','/v1/policies/'+masked.json().id,undefined,'admin',{'if-match':masked.headers.etag as string})).statusCode,204);
  r=await w.call('GET',rowsUrl+'?limit=1',undefined,'admin');assert.equal(r.statusCode,200,'sem máscara volta a ler: '+r.body);
  // --- literal type incompatible in WHERE: rejected in plan (422), never "false" silent ---
  r=await w.call('POST','/v1/queries:save',{queryId:'q-badtype',sql:"SELECT id FROM partner_orders.default.orders_src WHERE id <> 'x'",dialect:'duckdb',parameters:null},'admin');assert.equal(r.statusCode,201,r.body);
  r=await w.call('POST','/v1/queries',runBody('q-badtype'),'admin');assert.equal(r.statusCode,422,r.body);
  // --- SELECT in editor: WHERE, ORDER BY and LIMIT evaluated on provider lines; readable derivative result; refused writing ---
  r=await w.call('POST','/v1/queries:save',{queryId:'q-shared',sql:"SELECT name, id FROM partner_orders.default.orders_src WHERE id >= 2 ORDER BY id DESC LIMIT 5",dialect:'duckdb',parameters:null},'admin');assert.equal(r.statusCode,201,r.body);
  r=await w.call('POST','/v1/queries',runBody('q-shared'),'admin');assert.equal(r.statusCode,202,r.body);const run=r.json();assert.equal(run.state,'succeeded');
  r=await w.call('GET','/v1/results/'+run.ref.id,undefined,'admin');assert.equal(r.statusCode,200,r.body);const page=r.json();
  assert.deepEqual(page.schema.columns.map((c:any)=>c.name),['name','id']);assert.deepEqual(page.rows,[[{type:'string',value:'gamma'},{type:'integer',value:'3'}],[{type:'string',value:'beta'},{type:'integer',value:'2'}]]);
  assert.equal((await w.call('GET','/v1/results/'+run.ref.id,undefined,'bob')).statusCode,404,'result only of the person who asked');
  r=await w.call('POST','/v1/queries:save',{queryId:'q-write',sql:'DELETE FROM partner_orders.default.orders_src WHERE id = 1',dialect:'duckdb',parameters:null},'admin');
  if(r.statusCode===201){r=await w.call('POST','/v1/queries',runBody('q-write'),'admin');}
  assert.ok(r.statusCode===403||r.statusCode===400||r.statusCode===422,'escrita recusada: '+r.statusCode+' '+r.body);
  r=await w.call('POST','/v1/queries:save',{queryId:'q-bob',sql:'SELECT id FROM partner_orders.default.orders_src',dialect:'duckdb',parameters:null},'bob');assert.ok(r.statusCode===403||r.statusCode===404,'bob não consulta: '+r.statusCode);
  // --- Pre-signed URL whose host resolves for private IP: the fake provider is imported, the catalog is created by metadata, but the download is refused by the barrier (private address) ---
  r=await w.call('POST','/v1/open-sharing/providers',{name:'evil',description:'',profile:{shareCredentialsVersion:1,endpoint:fake.origin+'/p',bearerToken:'fake-token-value'}},'admin');assert.equal(r.statusCode,201,r.body);const evil=r.json();
  r=await w.call('POST','/v1/open-sharing/providers/'+evil.id+'/catalogs',{name:'evil_cat',share:'evil_share'},'admin');assert.equal(r.statusCode,201,r.body);
  r=await w.call('GET','/v1/open-sharing/catalogs/evil_cat/tables/s/t/rows',undefined,'admin');assert.equal(r.statusCode,400,r.body);assert.equal(r.json().details[0].reason,'denied');assert.ok(!r.body.includes('fake-token-value'));
  // --- revocation in the publisher cuts reading (credential_rejected), without provider text ---
  r=await w.call('POST','/v1/open-sharing/recipients/'+recipient.id+'/revoke',{},'admin',{'if-match':'"1"'});assert.equal(r.statusCode,200,r.body);
  r=await w.call('GET',rowsUrl,undefined,'admin');assert.equal(r.statusCode,403,r.body);assert.ok(r.json().message.includes('credential_rejected'));
  r=await w.call('POST','/v1/queries',runBody('q-shared'),'admin');assert.equal(r.statusCode,403,r.body);
  // --- default profile refusal before network ---
  await w.app.withTenant(A,s=>s.query("UPDATE dados.open_sharing_providers SET token_expires_at=clock_timestamp()-interval '1 minute' WHERE tenant_id=$1 AND provider_id=$2",[A,provider.id]));
  r=await w.call('GET',rowsUrl,undefined,'admin');assert.equal(r.statusCode,403,r.body);assert.equal(r.json().details[0].reason,'expired');
  // --- removal of provider: the catalog is left unsourced and the reading for clear reason; the list still shows table, read-only ---
  r=await w.call('DELETE','/v1/open-sharing/providers/'+provider.id,undefined,'admin',{'if-match':'"1"'});assert.equal(r.statusCode,200,r.body);
  r=await w.call('GET',rowsUrl,undefined,'admin');assert.equal(r.statusCode,403,r.body);assert.ok(r.json().message.includes('removed'));
  r=await w.call('GET','/v1/open-sharing/catalogs/partner_orders',undefined,'admin');assert.equal(r.statusCode,200,r.body);assert.equal(r.json().providerName,null);
  await w.app.withTenant(A,async s=>{
   const receipts=await s.query<{r:string}>('SELECT receipt::text AS r FROM fundacao.idempotency WHERE tenant_id=$1',[A]);assert.ok(receipts.rows.every(x=>!x.r.includes(token)));
   const results=await s.query<{row_data:string}>('SELECT row_data::text AS row_data FROM dados.results WHERE tenant_id=$1',[A]);assert.ok(results.rows.length>=1&&results.rows.every(x=>!x.row_data.includes('PRIVATE_COLUMN')));
   const trail=await s.query<{operation:string}>("SELECT operation FROM fundacao.audit WHERE tenant_id=$1 AND operation IN ('open-sharing.catalog.create','open-sharing.catalog.preview','open-sharing.catalog.query')",[A]);
   for(const op of ['open-sharing.catalog.create','open-sharing.catalog.preview','open-sharing.catalog.query'])assert.ok(trail.rows.some(x=>x.operation===op),op+' na trilha');
  });
  for(const tenant of [A,B])await w.app.withTenant(tenant,async s=>{for(const table of ['open_sharing_catalogs','open_sharing_tables']){const rows=(await s.query<{tenant_id:string}>('SELECT tenant_id FROM dados.'+table)).rows;assert.ok(rows.every(x=>x.tenant_id===tenant),'FORCE RLS '+table);}});
 }finally{await w.close();await fake.close();}
});
