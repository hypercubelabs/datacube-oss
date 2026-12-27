import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createTestDb } from '@datacube/db/pg-helpers';
import { createCatalogService, unwrap, ensureWorkspaceHome } from '@datacube/catalog';
import { FakeSnapshotPublisher } from '@datacube/catalog/testing';
import { createIdentityService, grantMembership } from '@datacube/identity';
import { TestIdp } from '@datacube/identity/testing';
import { publishPolicy } from '@datacube/policy';
import { createSearchService } from '@datacube/search';
import { createRunsService, contentDigest, registerArtifact } from '@datacube/runs';
import { adminContext, seedDuckdbEngine } from '@datacube/runs/testing';
import { artifactContent, artifactManifest, noParameters } from '@datacube/queries';
import { createDatasetInsightsService } from '../../src/modules/catalog-insights.ts';
import { Denied } from '@datacube/catalog';
import { buildApp } from '../../src/index.ts';

test('SQL insights captured: aggregates, authorized items, UTC days and table', async () => {
  // One watch: the catalog and the dates sown in the database come out of it, and insights use the day-to-day. Nothing depends on a fixed date in the calendar.
  const clock = new Date(); const at = (daysAgo: number) => new Date(clock.getTime() - daysAgo * 86_400_000 - 1000).toISOString();
  const testDb = await createTestDb(); const db = testDb.openApp(4); const idp = await TestIdp.start();
  const policy = { versionKey: randomBytes(32) }; const catalog = createCatalogService({ policy, cursorKey: randomBytes(32), publisher: new FakeSnapshotPublisher(), now: () => clock });
  const realRuns = createRunsService({ policy }); let historyReads = 0;
  const countedRuns = Object.assign(Object.create(realRuns), { listQueryRuns: (...args: Parameters<typeof realRuns.listQueryRuns>) => { historyReads += 1; return realRuns.listQueryRuns(...args); } });
  const app = buildApp({ context: { readiness: [], db, security: { identity: createIdentityService({ config: idp.config() }), search: createSearchService({ cursorKey: randomBytes(32), policyVersionKey: policy.versionKey }), policy, catalog }, runs: countedRuns } });
  const tenant = 'tenant-a', workspace = 'ws-1';
  try {
    await db.withTenant(tenant, async s => {
      const ctx = adminContext(tenant, workspace); await seedDuckdbEngine(s, ctx, workspace);
      for (const subjectId of ['admin', 'ana', 'bob', 'outsider']) await grantMembership(s, ctx, { workspaceId: workspace, subjectId, subjectKind: 'human', groups: subjectId === 'admin' ? ['admins'] : [] });
      await publishPolicy(s, ctx, { policyId: 'admins-data', workspaceId: workspace, subject: { kind: 'group', id: 'admins' }, resource: { kind: 'dataset' }, operations: ['create', 'read', 'write'], allowedColumns: ['id'] });
      await publishPolicy(s, ctx, { policyId: 'ana-data', workspaceId: workspace, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'dataset' }, operations: ['read'], allowedColumns: ['id'] });
      // Open the table by name also asks USE CATALOG and USE SCHEMA (Datacube Catalog).
      await publishPolicy(s, ctx, { policyId: 'ana-use', workspaceId: workspace, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'catalog', id: 'workspace' }, operations: ['use_catalog', 'use_schema'] });
      for (const id of ['q-visible', 'q-other']) await publishPolicy(s, ctx, { policyId: `ana-${id}`, workspaceId: workspace, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'query', id }, operations: ['read'] });
      const admin: any = { principal: { tenantId: tenant, workspaceId: workspace, subjectId: 'admin', subjectKind: 'human', groups: ['admins'], purpose: 'interactive', sessionExpiresAt: '2026-12-01T00:00:00Z' }, delegate: null, token: { jti: null, sid: null, fingerprint: 'f'.repeat(64), expiresAt: 0 } };
      const asset = unwrap(await catalog.createAsset(s, admin, { parent: null, kind: 'dataset', name: 'Tabela', classification: 'internal' }, 'dataset-key', { requestId: 'seed' }));
      await s.query("INSERT INTO dados.catalogs (tenant_id,workspace_id,catalog_name,owner_subject_id,created_at) VALUES ($1,$2,'workspace','admin',clock_timestamp())", [tenant, workspace]);
      await s.query("INSERT INTO dados.schemas (tenant_id,workspace_id,catalog_name,schema_name,owner_subject_id,created_at) VALUES ($1,$2,'workspace','default','admin',clock_timestamp())", [tenant, workspace]);
      await s.query("INSERT INTO dados.table_names (tenant_id,workspace_id,catalog_name,schema_name,table_name,dataset_id,created_by,created_at) VALUES ($1,$2,'workspace','default','orders',$3,'admin',clock_timestamp())", [tenant, workspace, asset.ref.id]);
      const writer = { ...admin, principal: { ...admin.principal, subjectId: 'svc-writer', subjectKind: 'service', groups: [] } };
      await publishPolicy(s, ctx, { policyId: 'writer-data', workspaceId: workspace, subject: { kind: 'service', id: 'svc-writer' }, resource: { kind: 'dataset' }, operations: ['read', 'write'], allowedColumns: ['id'] });
      unwrap(await catalog.commitSnapshot(s, writer, { commit: { dataset: { tenantId: tenant, workspaceId: workspace, kind: 'dataset', id: asset.ref.id, version: 'r1' }, expectedSnapshotId: null, newSnapshotId: 'snap-1', metadataDigest: `sha256:${'1'.repeat(64)}`, runId: 'writer-run', attemptId: 'a1', fencingToken: 1, idempotencyKey: 'commit-1', validatedOutputDigest: `sha256:${'2'.repeat(64)}` }, schema: { schemaVersion: 'v1', columns: [{ name: 'id', type: 'integer', nullable: false }] }, format: 'iceberg', physicalBinding: { tenantId: tenant, workspaceId: workspace, kind: 'iceberg-binding', id: 'binding', version: 'v1' } }, { requestId: 'seed' }));
      const inputsByDigest=new Map<string,unknown[]>();
      const define = async (id: string, datasets: any[]) => { const content=artifactContent({queryId:id,sql:'SELECT * FROM "'+datasets[0].id+'" -- '+id,context:{},datasets,parameters:noParameters(),parameterDefaults:{}}); const a = artifactManifest({ tenantId: tenant, workspaceId: workspace, kind: 'query', id, version: '1' }, 1, content); await registerArtifact(s, ctx, { manifest: a.manifest, content }); inputsByDigest.set(a.digest,datasets.map(r=>({resource:{...r,version:'v1'},snapshotId:'snap-1',digest:'sha256:'+'1'.repeat(64)}))); await s.query("INSERT INTO transformacao.queries (tenant_id,workspace_id,query_id,version_no,sql_text,dialect,parameters,datasets,state,artifact_digest,created_by) VALUES ($1,$2,$3,1,'select 1','duckdb',$4::jsonb,$5::jsonb,'published',$6,'admin')", [tenant, workspace, id, JSON.stringify(noParameters()), JSON.stringify(datasets), a.digest]); return a.digest; };
      const visible = await define('q-visible', [{ tenantId: tenant, workspaceId: workspace, kind: 'dataset', id: asset.ref.id, version: 'current' }]); const other = await define('q-other', [{ tenantId: tenant, workspaceId: workspace, kind: 'dataset', id: 'other', version: 'current' }]); const hidden = await define('q-hidden', [{ tenantId: tenant, workspaceId: workspace, kind: 'dataset', id: asset.ref.id, version: 'current' }]);
      for (const id of ['ok-ana', 'ok-bob', 'queued', 'other', 'hidden']) await publishPolicy(s, ctx, { policyId: `ana-run-${id}`, workspaceId: workspace, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'run', id }, operations: ['read'] });
      const run = async (id: string, digest: string, subject: string, state: string, at: string) => {await s.query("INSERT INTO fundacao.runs (tenant_id,workspace_id,run_id,engine_id,pool_id,subject_id,state,spec,spec_digest,request_id,trace_id,receipt,created_at,queued_at,updated_at,finished_at) VALUES ($1,$2,$3,'duckdb','pool-duckdb',$4,$5,$6::jsonb,$7,'seed','trace-seed',CASE WHEN $5='succeeded' THEN '{}'::jsonb ELSE NULL END,$8,$8,$8,CASE WHEN $5='succeeded' THEN $8::timestamptz ELSE NULL END)", [tenant, workspace, id, subject, state, JSON.stringify({ definitionDigest: digest, engineCapability: 'duckdb',inputs:inputsByDigest.get(digest) }), contentDigest(id), at]);
        if(state==='succeeded')await s.query("INSERT INTO fundacao.run_attempts(tenant_id,workspace_id,run_id,attempt_id,number,fencing_token,state,worker_id,claimed_by,issued_at,heartbeat_at,expires_at,deadline_at,finished_at) VALUES($1,$2,$3,'a1',1,1,'succeeded','worker','dispatcher',$4,$4,$4,$4,$4)",[tenant,workspace,id,at]);
      };
      await run('ok-ana', visible, 'ana', 'succeeded', at(0)); await run('ok-bob', visible, 'bob', 'succeeded', at(1)); await run('queued', visible, 'ana', 'queued', at(2)); await run('other', other, 'ana', 'succeeded', at(3)); await run('hidden', hidden, 'ana', 'succeeded', at(4)); await run('denied-run', visible, 'bob', 'succeeded', at(5));
      // Source declared but not used and private consultation of Tess does not count in the aggregate.
      const unused=await define('unused',[{tenantId:tenant,workspaceId:workspace,kind:'dataset',id:'other',version:'current'},{tenantId:tenant,workspaceId:workspace,kind:'dataset',id:asset.ref.id,version:'current'}]);
      await run('unused',unused,'ana','succeeded',at(0));
      const tess=await define('sample-tess-private',[{tenantId:tenant,workspaceId:workspace,kind:'dataset',id:asset.ref.id,version:'current'}]);
      await run('tess',tess,'ana','succeeded',at(0));
      const nb=await define('sample-notebook-proof-0',[{tenantId:tenant,workspaceId:workspace,kind:'dataset',id:asset.ref.id,version:'current'}]);
      await run('nb-run',nb,'bob','succeeded',at(1));
      await publishPolicy(s,ctx,{policyId:'ana-nb-run',workspaceId:workspace,subject:{kind:'human',id:'ana'},resource:{kind:'run',id:'nb-run'},operations:['read']});
      // Real bindings of the owners; several cells/widgets of the same run do not duplicate the frequency.
      const ana={...admin,principal:{...admin.principal,subjectId:'ana',groups:[]}};
      const home=await ensureWorkspaceHome(s,workspace,{subjectId:'ana',email:'ana@example.invalid'},{principal:ctx.actor,requestId:'home'});
      const created:Record<string,string>={};
      for(const kind of ['notebook','app'] as const){
        await publishPolicy(s,ctx,{policyId:'ana-create-'+kind,workspaceId:workspace,subject:{kind:'human',id:'ana'},resource:{kind},operations:['create']});
        const a=unwrap(await catalog.createAsset(s,ana,{kind,name:'Insights '+kind,parent:{tenantId:tenant,workspaceId:workspace,kind:'folder',id:home.homeId,version:'current'},classification:'internal'},'insights-'+kind,{requestId:'test'}));created[kind]=a.ref.id;
      }
      await s.query("INSERT INTO transformacao.notebooks(tenant_id,workspace_id,notebook_id,current_version) VALUES($1,$2,$3,'v1')",[tenant,workspace,created.notebook]);
      await s.query("INSERT INTO transformacao.notebook_executions(tenant_id,workspace_id,notebook_id,execution_id,subject_id,revision,document,plan) VALUES($1,$2,$3,'nb-insights','ana',1,'{}',$4)",[tenant,workspace,created.notebook,JSON.stringify([{runId:'ok-ana'},{runId:'ok-ana'},{runId:'nb-run'}])]);
      await s.query("INSERT INTO aplicacoes.applications(tenant_id,workspace_id,app_id,revision,draft) VALUES($1,$2,$3,1,$4)",[tenant,workspace,created.app,JSON.stringify({kind:'dashboard'})]);
      for(const widget of ['a','b'])await s.query("INSERT INTO aplicacoes.widget_runs(tenant_id,workspace_id,app_id,version,document_digest,widget_id,subject_id,run_id,query_ref) VALUES($1,$2,$3,'v1',$4,$5,'ana','ok-ana',$6)",[tenant,workspace,created.app,'sha256:'+'a'.repeat(64),widget,JSON.stringify({tenantId:tenant,workspaceId:workspace,kind:'query',id:'q-visible',version:'1'})]);
    });
    const token = await idp.token({ sub: 'ana', tenant, workspace, scope: 'datacube.read' }); const get = (url: string) => app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } });
    const insights = await get('/v1/datasets/dataset-1/insights'); assert.equal(insights.statusCode, 404, 'id is not enumerable');
    const dataset = (await db.withTenant(tenant, s => s.query("SELECT dataset_id FROM dados.table_names WHERE table_name='orders'"))).rows[0]!.dataset_id;
    const insightResponse = await get(`/v1/datasets/${dataset}/insights`); assert.equal(insightResponse.statusCode, 200, insightResponse.body); const body = insightResponse.json(); assert.deepEqual(body.recentQueries.map((x: any) => x.run.id), ['ok-ana', 'ok-bob']); assert.deepEqual(body.frequentUsers, [{ subjectId: 'bob', reads: 2 }, { subjectId: 'ana', reads: 1 }]); assert.equal(body.dailyReads.length, 30); assert.equal(body.dailyReads.at(-1).reads, 1); assert.equal(body.popularity, 3);
    assert.equal(body.windowDays,30);assert.deepEqual(body.topUsers,[{subjectId:'bob',queries:2},{subjectId:'ana',queries:1}]);assert.equal(body.usage.reduce((n:number,d:any)=>n+d.queries,0),5);assert.equal(body.frequentQueries[0].queries,2);assert.equal(body.notebooks[0].queries,2);assert.equal(body.dashboards[0].queries,1);assert.ok(!JSON.stringify(body).includes('sample-tess-private')); const readsBeforeTable = historyReads;

    let revoked=false,visibleReads=0;
    const racingRuns=Object.assign(Object.create(realRuns),{datasetInsights:(...args:Parameters<typeof realRuns.datasetInsights>)=>{
      const [session,identity,root,ports,context]=args;
      return realRuns.datasetInsights(session,identity,root,{...ports,query:async ref=>{
        const result=await ports.query(ref);
        if(ref.id==='q-visible'&&++visibleReads===2){revoked=true;await testDb.admin.query("UPDATE fundacao.policies SET expires_at=clock_timestamp()-interval '1 second' WHERE tenant_id=$1 AND policy_id='ana-nb-run'",[tenant]);}
        return result;
      }},context);
    }});
    const service=createDatasetInsightsService({catalog,runs:racingRuns,policy});
    const reader:any={principal:{tenantId:tenant,workspaceId:workspace,subjectId:'ana',subjectKind:'human',groups:[],purpose:'interactive',sessionExpiresAt:'2026-12-01T00:00:00Z'},delegate:null};
    const denied=await db.withTenant(tenant,s=>service.get(s,reader,dataset,'revoke-run'));
    assert.ok(revoked);assert.ok(denied instanceof Denied,'internal run revoked during collection does not leak autor/frequência');
    assert.ok((await testDb.admin.query("SELECT 1 FROM fundacao.audit WHERE tenant_id=$1 AND request_id='revoke-run' AND resource_id='nb-run' AND decision='denied'",[tenant])).rows.length>0,'Run refusal remains audited after commit');
    const table = await get('/v1/tables/workspace/default/orders'); assert.equal(table.statusCode, 200); assert.equal(table.json().popularity, undefined, 'table reading does not calculate popularity'); assert.equal(historyReads, readsBeforeTable, 'table reading does not call Query History'); assert.equal(table.headers.etag, '"1"');
  } finally { await app.close(); await idp.stop(); await testDb.drop(); }
});
