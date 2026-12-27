// DAT-68: Real routes, identity signed by IdP test and PostgreSQL under datacube_app/FORCE RLS.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createIdentityService, grantMembership } from '@datacube/identity';
import { TestIdp } from '@datacube/identity/testing';
import { createSearchService } from '@datacube/search';
import { publishPolicy } from '@datacube/policy';
import { createPermissionsService, PermissionDenied, decideSnapshotWrite, operationsFor } from '@datacube/policy';
import { createOntologyService } from '@datacube/ontology';
import { catalogPermissionTarget, unwrap } from '@datacube/catalog';
import { adminContext } from '@datacube/runs/testing';
import { buildWorld, A, B, WS, ordersSchema, identityOf } from '../../../queries/test/pg/world.ts';
import type { QueriesWorld } from '../../../queries/test/pg/world.ts';
import { buildApp } from '../../src/app.ts';
import type { FastifyInstance } from 'fastify';
import permissions from '../../src/modules/permissions.ts';
import queries from '../../src/modules/queries.ts';
import catalog from '../../src/modules/catalog.ts';
import catalogs from '../../src/modules/catalogs.ts';
import workspace from '../../src/modules/workspace.ts';
import apps from '../../src/modules/apps.ts';
import alerts from '../../src/modules/alerts.ts';

let w: QueriesWorld, idp: TestIdp, api: FastifyInstance, dataset: string;
const tokens: Record<string,string> = {};
const unexpected: unknown[] = [];
const call = (method: 'GET'|'POST'|'PUT', url: string, who = 'ana', body?: unknown, headers: Record<string,string> = {}) => api.inject({method,url,
  headers:{...(tokens[who] ? {authorization:`Bearer ${tokens[who]}`} : {}),...headers},...(body === undefined ? {} : {payload:body as object})});
const change = (who: string, level: string|null, kind = 'human', policyId?: string) => ({principal:{kind,id:who},level,...(policyId ? {policyId} : {})});
const put = (kind: string,id: string,who: string,changes: unknown[],etag: string,key: string) => call('PUT',`/v1/permissions/${kind}/${id}`,who,{changes},{'if-match':etag,'idempotency-key':key});
const get = (kind = 'query',id = 'shared-query',who = 'ana') => call('GET',`/v1/permissions/${kind}/${id}`,who);
const body = (queryId = 'shared-query') => ({queryId,sql:`SELECT id FROM "${dataset}"`,dialect:'duckdb',parameters:null,datasets:[{tenantId:A,workspaceId:WS,kind:'dataset',id:dataset,version:'current'}]});

before(async () => {
  w = await buildWorld(); idp = await TestIdp.start();
  const source = await w.dataset(A,'Permissoes',ordersSchema); dataset = source.id;
  await w.allow(A,[{id:dataset,columns:['id','region','amount']}]);
  await w.app.withTenant(A,async s => {
    for (const [subject,groups] of [['ana',['analysts']],['bob',[]],['carol',['readers']],['admin',['admins']]] as const)
      await grantMembership(s,adminContext(A,WS),{workspaceId:WS,subjectId:subject,subjectKind:'human',groups:[...groups]});
    await grantMembership(s,adminContext(A,'other-ws'),{workspaceId:'other-ws',subjectId:'outsider',subjectKind:'human',groups:['secret-group']});
  });
  await w.app.withTenant(B,s => grantMembership(s,adminContext(B,WS),{workspaceId:WS,subjectId:'zed',subjectKind:'human',groups:['private-b']}));
  for (const subject of ['ana','bob','carol','admin']) tokens[subject] = await idp.token({sub:subject,tenant:A,workspace:WS,scope:'datacube.read'});
  tokens.zed = await idp.token({sub:'zed',tenant:B,workspace:WS,scope:'datacube.read'});
  api = buildApp({modules:[permissions,queries,catalog,catalogs,workspace,apps,alerts],context:{readiness:[],db:w.app,runs:w.runs.runs,
    security:{identity:createIdentityService({config:idp.config()}),policy:{versionKey:w.policyKey},catalog:w.catalog,
      ontology:createOntologyService({catalog:w.catalog,cursorKey:randomBytes(32),policy:{versionKey:w.policyKey}}),
      search:createSearchService({cursorKey:randomBytes(32),policyVersionKey:w.policyKey})}},onError:e=>unexpected.push(e)});
  const saved = await call('POST','/v1/queries:save','ana',body(),{'idempotency-key':'save-query'});
  assert.equal(saved.statusCode,201,saved.body);
});
after(async () => { await api?.close(); await idp?.stop(); await w?.close(); assert.deepEqual(unexpected,[]); });

test('shared query like Can view: someone else reads, does not edit or grants; revoke preserves versions and audit',async () => {
  assert.equal((await call('GET','/v1/queries/shared-query','bob')).statusCode,404);
  const before = await get(); assert.equal(before.statusCode,200,before.body);
  const grant = await put('query','shared-query','ana',[change('bob','view')],before.json().etag,'share-view');
  assert.equal(grant.statusCode,200,grant.body);
  assert.equal((await call('GET','/v1/queries/shared-query','bob')).statusCode,200);
  const edit = await call('POST','/v1/queries/shared-query/versions','bob',body(),{'if-match':'"1"','idempotency-key':'bob-edit'});
  assert.ok([403,404].includes(edit.statusCode),edit.body);
  const denied = await put('query','shared-query','bob',[change('carol','manage')],grant.json().etag,'bob-grant');
  assert.equal(denied.statusCode,403,denied.body);
  // Anyone who doesn't even read the item gets 404 on PUT, like on GET: they don't find out that id exists.
  assert.equal((await put('query','shared-query','carol',[change('carol','manage')],grant.json().etag,'carol-probe')).statusCode,404);
  const replay = await put('query','shared-query','ana',[change('bob','view')],before.json().etag,'share-view');
  assert.deepEqual(replay.json(),grant.json());
  assert.equal((await put('query','shared-query','ana',[change('bob','edit')],before.json().etag,'share-view')).statusCode,409);
  const fresh = await get();
  const revoked = await put('query','shared-query','ana',[change('bob',null)],fresh.json().etag,'revoke-view');
  assert.equal(revoked.statusCode,200,revoked.body);
  assert.equal((await call('GET','/v1/queries/shared-query','bob')).statusCode,404);
  const rows = await w.runs.testDb.admin.query("SELECT policy_version,expires_at FROM fundacao.policies WHERE tenant_id=$1 AND resource_kind='query' AND resource_id='shared-query' AND subject_id='bob' ORDER BY policy_version",[A]);
  assert.equal(rows.rows.length,2); assert.equal(rows.rows[0].expires_at,null); assert.ok(rows.rows[1].expires_at);
  const deniedAudits = await w.runs.testDb.admin.query("SELECT count(*)::int AS n FROM fundacao.audit WHERE tenant_id=$1 AND subject_id='bob' AND decision='denied' AND operation='policy.check'",[A]);
  assert.ok(deniedAudits.rows[0].n>0);
});

test('Can management grants via group; edit does not grant and owner does not lose Can management; batch refused is atomic',async () => {
  let current = await get();
  let result = await put('query','shared-query','ana',[change('readers','manage','group')],current.json().etag,'group-manage');
  assert.equal(result.statusCode,200,result.body);
  result = await put('query','shared-query','carol',[change('bob','edit')],result.json().etag,'manager-grant');
  assert.equal(result.statusCode,200,result.body);
  assert.equal((await put('query','shared-query','bob',[change('carol','view')],result.json().etag,'editor-cannot-grant')).statusCode,403);
  current = await get();
  assert.equal((await put('query','shared-query','ana',[change('ana',null)],current.json().etag,'owner-revoke')).statusCode,403);
  assert.equal((await put('query','shared-query','ana',[change('ana','view')],current.json().etag,'owner-downgrade')).statusCode,403);
  const beforeCount = (await w.runs.testDb.admin.query('SELECT count(*)::int n FROM fundacao.policies')).rows[0].n;
  assert.equal((await put('query','shared-query','ana',[change('bob','view'),change('ana',null)],current.json().etag,'atomic-denied')).statusCode,403);
  assert.equal((await w.runs.testDb.admin.query('SELECT count(*)::int n FROM fundacao.policies')).rows[0].n,beforeCount);
  assert.equal((await put('query','shared-query','ana',[change('missing','view')],current.json().etag,'unknown-person')).statusCode,400);
});

test('If-Match prevents concurrent loss; absence of invalid headers and types are refused',async () => {
  const fresh = await get();
  const results = await Promise.all([put('query','shared-query','ana',[change('bob','view')],fresh.json().etag,'race-a'),put('query','shared-query','ana',[change('bob','run')],fresh.json().etag,'race-b')]);
  assert.deepEqual(results.map(r=>r.statusCode).sort(),[200,409]);
  assert.equal((await call('PUT','/v1/permissions/query/shared-query','ana',{changes:[change('bob','view')]})).statusCode,400);
  assert.equal((await call('PUT','/v1/permissions/query/shared-query','ana',{changes:[change('bob','view')]},{'idempotency-key':'no-match'})).statusCode,400);
  assert.equal((await get('invalid')).statusCode,400);
  assert.equal((await get('query','shared-query','zed')).statusCode,404);
  assert.equal((await get('query','missing','bob')).statusCode,404);
  assert.equal((await get('query','shared-query','anonymous')).statusCode,401);
});

test('dataset SELECT uses only current columns; MODIFY adds write+replace_snapshot to SELECT and owner-read is untouchable',async () => {
  const beforeOwner = (await w.runs.testDb.admin.query("SELECT policy_version,allowed_columns FROM fundacao.effective_policies WHERE tenant_id=$1 AND policy_id=$2",[A,`owner-read-${dataset}`])).rows;
  let current = await get('dataset',dataset,'admin');
  let changed = await put('dataset',dataset,'admin',[change('bob','SELECT')],current.json().etag,'select-table');
  assert.equal(changed.statusCode,200,changed.body);
  const grant = changed.json().grants.find((g:any)=>g.principal.id==='bob');
  assert.deepEqual([...grant.allowedColumns].sort(),ordersSchema.columns.map(c=>c.name).sort());
  assert.ok(!grant.allowedColumns.includes('*'));
  assert.equal((await call('GET',`/v1/datasets/${dataset}/versions/v1`,'bob')).statusCode,200);
  changed = await put('dataset',dataset,'admin',[change('bob','MODIFY')],changed.json().etag,'modify-table');
  assert.equal(changed.statusCode,200,changed.body);
  // As in the reference, the privileges add up: MODIFY is another line and the SELECT continues.
  const bob = changed.json().grants.filter((g:any)=>g.principal.id==='bob');
  assert.deepEqual(bob.map((g:any)=>g.level).sort(),['MODIFY','SELECT']);
  assert.deepEqual(bob.find((g:any)=>g.level==='MODIFY').operations.sort(),['replace_snapshot','write']);
  assert.equal((await call('GET',`/v1/datasets/${dataset}/versions/v1`,'bob')).statusCode,200);
  // Grant dialogue with SELECT and MODIFY tagged sends both in the same PUT: two rules, without 400.
  changed = await put('dataset',dataset,'admin',[change('readers','SELECT','group'),change('readers','MODIFY','group')],changed.json().etag,'select-modify-table');
  assert.equal(changed.statusCode,200,changed.body);
  assert.deepEqual(changed.json().grants.filter((g:any)=>g.principal.id==='readers').map((g:any)=>g.level).sort(),['MODIFY','SELECT']);
  // Revoking a privilege takes that line.
  const modify = changed.json().grants.find((g:any)=>g.principal.id==='bob'&&g.level==='MODIFY');
  changed = await put('dataset',dataset,'admin',[change('bob',null,'human',modify.policyId)],changed.json().etag,'revoke-modify');
  assert.equal(changed.statusCode,200,changed.body);
  assert.deepEqual(changed.json().grants.filter((g:any)=>g.principal.id==='bob').map((g:any)=>g.level),['SELECT']);
  // Repeal without policyId (API, SDK) takes all the direct privileges of the person in the item; before it passed as 200 without effect.
  changed = await put('dataset',dataset,'admin',[change('readers',null,'group')],changed.json().etag,'revoke-readers-all');
  assert.equal(changed.statusCode,200,changed.body);
  assert.deepEqual(changed.json().grants.filter((g:any)=>g.principal.id==='readers'),[]);
  const readerRows = (await w.runs.testDb.admin.query("SELECT count(*)::int n FROM fundacao.effective_policies WHERE tenant_id=$1 AND subject_id='readers' AND resource_id=$2 AND (expires_at IS NULL OR expires_at>now())",[A,dataset])).rows[0].n;
  assert.equal(readerRows,0);
  const afterOwner = (await w.runs.testDb.admin.query("SELECT policy_version,allowed_columns FROM fundacao.effective_policies WHERE tenant_id=$1 AND policy_id=$2",[A,`owner-read-${dataset}`])).rows;
  assert.deepEqual(afterOwner,beforeOwner);
  current = await get('dataset',dataset,'admin');
  if (beforeOwner.length) assert.equal((await put('dataset',dataset,'admin',[change('admin',null,'human',`owner-read-${dataset}`)],current.json().etag,'cannot-change-owner-read')).statusCode,403);
});

test('directory seeks people and active groups only in workspace; substring does not interpret joker',async () => {
  const all = await call('GET','/v1/principals?q='); assert.equal(all.statusCode,200,all.body);
  assert.ok(all.json().items.some((p:any)=>p.kind==='human'&&p.id==='bob'));
  assert.ok(all.json().items.some((p:any)=>p.kind==='group'&&p.id==='readers'));
  assert.ok(!all.json().items.some((p:any)=>['zed','outsider','private-b','secret-group'].includes(p.id)||p.kind==='service'));
  assert.deepEqual((await call('GET','/v1/principals?q=BOB')).json().items.map((p:any)=>p.id),['bob']);
  assert.deepEqual((await call('GET','/v1/principals?q=%25')).json().items,[]);
  assert.equal((await call('GET','/v1/principals?q=bob','anonymous')).statusCode,401);
});

test('folder inherits Can view and Can manage; origin is explicit and revocation closes the child',async () => {
  await w.app.withTenant(A,async s => {
    await publishPolicy(s,adminContext(A,WS),{policyId:'admin-folders',workspaceId:WS,subject:{kind:'group',id:'admins'},resource:{kind:'folder'},operations:['create','read','write']});
    await w.catalog.ensureDefaultNamespaces(s,WS,{principal:identityOf(A,'admin',{groups:['admins']}).principal,requestId:'namespaces'});
  });
  const folder = await call('POST','/v1/assets','admin',{parent:null,kind:'folder',name:'Compartilhar',classification:'internal'},{'idempotency-key':'folder-test'});
  assert.equal(folder.statusCode,201,folder.body);
  const folderId = folder.json().ref.id;
  const child = await call('POST','/v1/assets','admin',{parent:folder.json().ref,kind:'folder',name:'Filho',classification:'internal'},{'idempotency-key':'folder-child'});
  assert.equal(child.statusCode,201,child.body);
  let current = await get('folder',folderId,'admin');
  let changed = await put('folder',folderId,'admin',[change('bob','view')],current.json().etag,'folder-view');
  assert.equal(changed.statusCode,200,changed.body);
  const inherited = await get('folder',child.json().ref.id,'bob');
  assert.equal(inherited.statusCode,200,inherited.body);
  const grant = inherited.json().grants.find((g:any)=>g.principal.id==='bob');
  assert.deepEqual(grant.inheritedFrom,{kind:'folder',id:folderId}); assert.equal(grant.editable,false);
  assert.equal((await put('folder',child.json().ref.id,'admin',[change('bob',null,'human',grant.policyId)],inherited.json().etag,'cannot-revoke-parent')).statusCode,403);
  changed = await put('folder',folderId,'admin',[change('bob','manage')],changed.json().etag,'folder-manage');
  current = await get('folder',child.json().ref.id,'bob');
  assert.equal((await put('folder',child.json().ref.id,'bob',[change('carol','view')],current.json().etag,'inherited-manage')).statusCode,200);
  current = await get('folder',folderId,'admin');
  assert.equal((await put('folder',folderId,'admin',[change('bob',null)],current.json().etag,'folder-revoke')).statusCode,200);
  assert.equal((await get('folder',child.json().ref.id,'bob')).statusCode,404);
});

test('catalog/schema inherit explicit grants and MODIFY really authorizes replace_snapshot',async () => {
  await w.app.withTenant(A,s => w.catalog.registerTable(s,WS,{catalog:'workspace',schema:'default',table:'permissions',datasetId:dataset,createdBy:'admin',now:new Date()}));
  let current = await get('catalog','workspace','admin');
  assert.equal(current.statusCode,200,current.body);
  const changed = await put('catalog','workspace','admin',[change('carol','ALL PRIVILEGES')],current.json().etag,'catalog-manage');
  assert.equal(changed.statusCode,200,changed.body);
  current = await get('schema','workspace.default','carol');
  assert.equal(current.statusCode,200,current.body);
  assert.ok(current.json().grants.some((g:any)=>g.principal.id==='carol'&&g.inheritedFrom?.kind==='catalog'));
  assert.equal((await put('schema','workspace.default','carol',[change('bob','MODIFY')],current.json().etag,'schema-modify')).statusCode,200);
  const decision = await w.app.withTenant(A,s=>decideSnapshotWrite(s,identityOf(A,'bob',{groups:[]}),{tenantId:A,workspaceId:WS,kind:'dataset',id:dataset,version:'current'},'replace_snapshot',{requestId:'inherit-snapshot'},{versionKey:w.policyKey}));
  assert.equal(decision.allow,true);
  const inherited = await get('dataset',dataset,'carol');
  assert.equal(inherited.statusCode,200,inherited.body);
  assert.ok(inherited.json().grants.some((g:any)=>g.principal.id==='bob'&&g.inheritedFrom?.kind==='schema'&&g.operations.includes('replace_snapshot')));
});

test('application and alert share by same contract; Can view does not change status',async () => {
  await w.app.withTenant(A,s=>publishPolicy(s,adminContext(A,WS),{policyId:'admin-apps',workspaceId:WS,subject:{kind:'group',id:'admins'},resource:{kind:'app'},operations:['create','read','write','publish']}));
  const app = await call('POST','/v1/apps','admin',{kind:'dashboard',title:'Painel',widgets:[]},{'idempotency-key':'app-test'});
  assert.equal(app.statusCode,201,app.body);
  const appId = app.json().application.ref.id;
  let current = await get('app',appId,'admin');
  assert.equal((await put('app',appId,'admin',[change('bob','view')],current.json().etag,'app-view')).statusCode,200);
  assert.equal((await call('GET',`/v1/apps/${appId}/draft`,'bob')).statusCode,200);
  const alert = await call('POST','/v1/alerts','ana',{name:'Alerta',sql:'SELECT 3 AS id',parameters:{},
    budget:{cpuMillis:1000,memoryBytes:268435456,timeoutSeconds:30,inputBytes:1024,outputBytes:1024,egressHosts:[],maxCalls:0},
    condition:{column:'id',operator:'>',value:{type:'integer',value:'2'}},schedule:{startAt:new Date().toISOString(),intervalSeconds:60}},{'idempotency-key':'alert-test'});
  assert.equal(alert.statusCode,201,alert.body);
  const alertId=alert.json().ref.id;
  assert.equal((await call('GET',`/v1/alerts/${alertId}`,'carol')).statusCode,404);
  current=await get('alert',alertId,'ana');
  assert.equal((await put('alert',alertId,'ana',[change('carol','view')],current.json().etag,'alert-view')).statusCode,200);
  assert.equal((await call('GET',`/v1/alerts/${alertId}`,'carol')).statusCode,200);
  assert.equal((await call('POST',`/v1/alerts/${alertId}/pause`,'carol',{}, {'if-match':'"1"','idempotency-key':'alert-no-edit'})).statusCode,403);
});

test('restricted view does not reveal columns; temporary manager does not extend purpose or validity',async () => {
  const expires = new Date(Date.now()+60_000);
  await w.app.withTenant(A,async s=>{
    await grantMembership(s,adminContext(A,WS),{workspaceId:WS,subjectId:'limited',subjectKind:'human'});
    await grantMembership(s,adminContext(A,WS),{workspaceId:WS,subjectId:'temporary',subjectKind:'human'});
    await publishPolicy(s,adminContext(A,WS),{policyId:'limited-column',workspaceId:WS,subject:{kind:'human',id:'limited'},resource:{kind:'dataset',id:dataset},operations:['read'],allowedColumns:['id']});
    await publishPolicy(s,adminContext(A,WS),{policyId:'temporary-manager',workspaceId:WS,subject:{kind:'human',id:'temporary'},resource:{kind:'query',id:'shared-query'},operations:operationsFor('query','manage'),purpose:'interactive',expiresAt:expires});
    await publishPolicy(s,adminContext(A,WS),{policyId:'temporary-reader',workspaceId:WS,subject:{kind:'human',id:'bob'},resource:{kind:'query',id:'shared-query'},operations:['read','execute'],expiresAt:expires});
  });
  for(const who of ['limited','temporary'])tokens[who]=await idp.token({sub:who,tenant:A,workspace:WS,scope:'datacube.read'});
  const restricted=await get('dataset',dataset,'limited');
  assert.equal(restricted.statusCode,200,restricted.body);
  assert.ok(restricted.json().grants.every((g:any)=>g.allowedColumns.every((c:string)=>c==='id')));
  const current=await get('query','shared-query','temporary');
  assert.equal((await put('query','shared-query','temporary',[change('limited','view'),change('bob','view','human','temporary-reader')],current.json().etag,'scoped-manager')).statusCode,200);
  const grants=(await w.runs.testDb.admin.query("SELECT subject_id,purpose,expires_at FROM fundacao.effective_policies WHERE tenant_id=$1 AND resource_kind='query' AND resource_id='shared-query' AND (subject_id='limited' OR policy_id='temporary-reader') ORDER BY subject_id",[A])).rows;
  assert.equal(grants.length,2);
  for(const grant of grants){assert.equal(grant.purpose,'interactive');assert.equal(grant.expires_at.toISOString(),expires.toISOString());}
});

test('evolution of schema does not open new column in inherited SELECT; owner-read remains independent',async () => {
  await w.app.withTenant(A,async s=> {
    const head=await w.catalog.datasetHeadDetail(s,WS,dataset); assert.ok(head);
    unwrap(await w.catalog.commitSnapshot(s,identityOf(A,'svc-writer',{kind:'service'}),{
      commit:{dataset:{tenantId:A,workspaceId:WS,kind:'dataset',id:dataset,version:'current'},expectedSnapshotId:head.snapshot.snapshotId,newSnapshotId:'snap-evolution',
        metadataDigest:`sha256:${'1'.repeat(64)}`,runId:'evolve-schema',attemptId:'attempt-2',fencingToken:1,idempotencyKey:'evolve-schema',validatedOutputDigest:`sha256:${'2'.repeat(64)}`},
      schema:{schemaVersion:'v2',columns:[...ordersSchema.columns,{name:'future_secret',type:'string',nullable:true}]},format:'iceberg',
      physicalBinding:{tenantId:A,workspaceId:WS,kind:'iceberg-binding',id:`binding-${dataset}`,version:'v1'},
    },{requestId:'evolve-schema'}));
  });
  const read=await call('GET',`/v1/datasets/${dataset}/versions/v2`,'carol');
  assert.equal(read.statusCode,200,read.body);
  assert.ok(!read.json().schema.columns.some((c:any)=>c.name==='future_secret'));
  const permissions=await get('dataset',dataset,'carol');
  assert.ok(permissions.json().grants.every((g:any)=>!g.allowedColumns.includes('future_secret')));
});

test('incomplete tabular management and filtered concession do not extend privileges',async () => {
  await w.app.withTenant(A,async s=>{
    await grantMembership(s,adminContext(A,WS),{workspaceId:WS,subjectId:'incomplete',subjectKind:'human'});
    await publishPolicy(s,adminContext(A,WS),{policyId:'incomplete-manager',workspaceId:WS,subject:{kind:'human',id:'incomplete'},resource:{kind:'dataset',id:dataset},
      operations:operationsFor('folder','manage'),allowedColumns:[...ordersSchema.columns.map(c=>c.name),'future_secret']});
  });
  tokens.incomplete=await idp.token({sub:'incomplete',tenant:A,workspace:WS,scope:'datacube.read'});
  const current=await get('dataset',dataset,'incomplete');
  assert.equal(current.statusCode,200,current.body);
  assert.equal((await put('dataset',dataset,'incomplete',[change('incomplete','ALL PRIVILEGES')],current.json().etag,'no-escalation')).statusCode,403);
  await w.app.withTenant(A,async s=>{
    await grantMembership(s,adminContext(A,WS),{workspaceId:WS,subjectId:'filtered',subjectKind:'human'});
    await publishPolicy(s,adminContext(A,WS),{policyId:'filtered-manager-ops',workspaceId:WS,subject:{kind:'human',id:'filtered'},resource:{kind:'query',id:'shared-query'},operations:operationsFor('query','manage').filter(op=>op!=='grant')});
    await publishPolicy(s,adminContext(A,WS),{policyId:'filtered-manager-grant',workspaceId:WS,subject:{kind:'human',id:'filtered'},resource:{kind:'query',id:'shared-query'},operations:['grant'],rowFilterDigest:`sha256:${'f'.repeat(64)}`});
  });
  tokens.filtered=await idp.token({sub:'filtered',tenant:A,workspace:WS,scope:'datacube.read'});
  const filtered=await get('query','shared-query','filtered');
  assert.equal((await put('query','shared-query','filtered',[change('bob','manage')],filtered.json().etag,'no-filter-expansion')).statusCode,403);
});

test('grant winning between authorization and publication does not generate permanent permission',async () => {
  const expires=new Date(Date.now()+1500);
  await w.app.withTenant(A,async s=>{
    await grantMembership(s,adminContext(A,WS),{workspaceId:WS,subjectId:'expiring',subjectKind:'human'});
    await publishPolicy(s,adminContext(A,WS),{policyId:'expiring-manager',workspaceId:WS,subject:{kind:'human',id:'expiring'},resource:{kind:'query',id:'shared-query'},operations:operationsFor('query','manage'),expiresAt:expires});
  });
  const service=createPermissionsService({versionKey:w.policyKey},{target:catalogPermissionTarget});
  const actor=identityOf(A,'expiring',{groups:[]});
  const current=await w.app.withTenant(A,s=>service.get(s,actor,'query','shared-query',{requestId:'expiry-get'}));
  assert.ok(!(current instanceof PermissionDenied));
  const result=await w.app.withTenant(A,async s=>{
    let reads=0;
    const delayed: typeof s={tenantId:s.tenantId,subject:s.subject,async query(text,values){
      if(text.includes('FROM fundacao.effective_policies p')&&++reads===2) await s.query('SELECT pg_sleep($1)',[Math.max(0,(expires.getTime()-Date.now())/1000)+0.03]);
      return s.query(text,values);
    }};
    return service.put(delayed,actor,'query','shared-query',{changes:[change('bob','manage')]},current.etag,'expired-during-put',{requestId:'expiry-put'});
  });
  assert.ok(result instanceof PermissionDenied);
  assert.equal(result.status,403);
  const permanent=await w.runs.testDb.admin.query("SELECT 1 FROM fundacao.policies WHERE tenant_id=$1 AND subject_id='bob' AND resource_kind='query' AND 'grant'=ANY(operations) AND expires_at IS NULL",[A]);
  assert.equal(permanent.rows.length,0);
});
