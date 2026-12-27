// DAT-102b. Test governance with PostgreSQL, including CREATE TABLE with filters and masks, views, privileges, function search and nested groups.
import test from 'node:test';
import assert from 'node:assert/strict';
import { contentDigest, registerArtifact, resolveSqlPolicyFunction } from '@datacube/runs';
import { abacDeniesAccessControl, createObjectMetadataService, decide, operationsFor } from '@datacube/policy';
import { grantMembership } from '@datacube/identity';
import type { TypedValue } from '@datacube/contracts-ts';
import { catalogMetadataTarget, createCatalogService, createDataPoliciesService, createFunctionsService, createGovernanceSql, createGovernedTagPermissions, createGovernedTagsService, createTagAutomationsService, inheritedGovernedTags, setGroupNesting, Denied, unwrap } from '../../src/index.ts';
import { createSearchService, searchItemKey } from '@datacube/search';
import { identityWorkspace } from '@datacube/identity';
import { A, B, WS, buildWorld, ctx, human, int, str, dec, salesSchema, refusalOf } from './world.ts';
import type { World } from './world.ts';

const rows:TypedValue[][]=[[int(1),str('BR'),dec('10.00'),str('s-1')],[int(2),str('AR'),dec('20.00'),str('s-2')]];
const message=(e:{extras?:{message?:string}|undefined})=>e.extras?.message??'';
const register=(s:Parameters<typeof registerArtifact>[0],input:{actor:Parameters<typeof registerArtifact>[1]['actor'];requestId:string;manifest:Parameters<typeof registerArtifact>[2]['manifest'];content:string})=>registerArtifact(s,{actor:input.actor,requestId:input.requestId},{manifest:input.manifest,content:input.content});

async function setup(w:World,table='abac'){
  const owner=human('admin',A,['admins','admin']),reader=human('reader'),policy={versionKey:w.policyKey};
  await w.run(A,s=>grantMembership(s,{actor:owner.principal,requestId:ctx.requestId},{workspaceId:'default',subjectId:'admin',subjectKind:'human',groups:['admin']}));
  await w.run(A,s=>grantMembership(s,{actor:owner.principal,requestId:ctx.requestId},{workspaceId:WS,subjectId:'reader',subjectKind:'human',groups:[]}));
  const asset=await w.asset(A,'dataset',table),snapshot=(await w.commit(A,asset.ref.id,{expected:null,next:table+'-v1'})).outputs[0]!;
  await w.run(A,async s=>{await w.catalog.ensureDefaultNamespaces(s,WS,{principal:owner.principal,requestId:ctx.requestId});await w.catalog.registerTable(s,WS,{catalog:'workspace',schema:'default',table,datasetId:asset.ref.id,createdBy:'admin',now:w.clock.current});});
  const cols=salesSchema.columns.map(c=>c.name);
  await w.rule(A,{policyId:'reader-data',subject:{kind:'human',id:'reader'},resource:{kind:'dataset',id:asset.ref.id},operations:['read','write','apply_tag'],allowedColumns:cols});
  for(const [kind,id] of [['catalog','workspace'],['schema','workspace.default']])await w.rule(A,{policyId:'reader-'+kind,subject:{kind:'human',id:'reader'},resource:{kind:kind!,id:id!},operations:['read',kind==='catalog'?'use_catalog':'use_schema'],allowedColumns:cols});
  const run={tenantId:A,workspaceId:WS,kind:'run',id:table+'-run',version:'1'};
  unwrap(await w.run(A,s=>w.catalog.storeResult(s,owner,{run,snapshot,schema:salesSchema,rows},ctx)));
  return {owner,reader,policy,asset,cols,column:`workspace.default.${table}.secret`,datasetId:asset.ref.id};
}
const sqlFor=(catalog:ReturnType<typeof createCatalogService>,policy:{versionKey:Buffer})=>createGovernanceSql({policy,catalog,sqlFunctions:resolveSqlPolicyFunction,register});

test('DAT-102b: CREATE TABLE with filter and mask, view refusal, privilege MANAGE + SELECT, function in search, nested groups',async()=>{
  const w=await buildWorld(),catalog=createCatalogService({cursorKey:w.cursorKey,policy:{versionKey:w.policyKey},publisher:w.publisher,sqlFunctions:resolveSqlPolicyFunction,now:()=>w.clock.current});
  try{
    const {owner,reader,policy,datasetId,cols}=await setup(w),policies=createDataPoliciesService({policy,functions:resolveSqlPolicyFunction}),sql=sqlFor(catalog,policy);
    let seq=0;const run=(statement:string,as=owner)=>w.run(A,s=>sql.run(s,as,statement,{catalog:'workspace',schema:'default'},{requestId:'sql-b-'+(++seq)}));
    await run("CREATE FUNCTION workspace.default.is_br(r STRING) RETURNS BOOLEAN RETURN r = 'BR'");
    await run("CREATE FUNCTION workspace.default.hide(v STRING) RETURNS STRING RETURN '***'");
    // 2. CREATE TABLE ... WITH ROW FILTER e coluna MASK.
    const created=await run("CREATE TABLE workspace.default.novo (id BIGINT NOT NULL, region STRING, secret STRING MASK workspace.default.hide) WITH ROW FILTER workspace.default.is_br ON (region)");
    assert.equal(created!.kind,'create_table');
    // The table is born without snapshot (getTable only opens after the first load): it checks the recorded rules.
    const stored=await w.run(A,s=>s.query<{definition:{type:string;functionName:string;columns?:string[];direct?:boolean}}>("SELECT p.definition FROM dados.data_policies p JOIN dados.table_names t ON p.securable_id=t.dataset_id WHERE p.tenant_id=$1 AND t.table_name='novo' AND p.deleted_at IS NULL ORDER BY p.definition->>'type'",[s.tenantId]));
    assert.deepEqual(stored.rows.map(r=>[r.definition.type,r.definition.functionName,r.definition.direct,r.definition.columns?.join()??null]),[['column_mask','workspace.default.hide',true,'secret'],['row_filter','workspace.default.is_br',true,'region']]);
    assert.equal((await run("CREATE TABLE IF NOT EXISTS workspace.default.novo (id BIGINT)"))!.kind,'create_table');
    assert.equal((await refusalOf(run("CREATE TABLE workspace.default.novo (id BIGINT)"))).status,409);
    // Type of parameter different from column = 400; nonexistent function = 404; nothing is created.
    assert.equal((await refusalOf(run("CREATE TABLE workspace.default.ruim (id BIGINT) WITH ROW FILTER workspace.default.is_br ON (id)"))).status,400);
    assert.equal((await refusalOf(run("CREATE TABLE workspace.default.ruim2 (id BIGINT, r STRING) WITH ROW FILTER workspace.default.nada ON (r)"))).status,404);
    assert.equal(await w.run(A,s=>catalog.tableExists(s,WS,{catalog:'workspace',schema:'default',table:'ruim'})),false);
    // Without CREATE in schema (common person): 403/404 and nothing created.
    assert.ok([403,404].includes((await refusalOf(run("CREATE TABLE workspace.default.intruso (id BIGINT)",human('ninguem')))).status));
    // 3. View: filtro/mascara direct = 422 with the reference message.
    await w.testDb.admin.query("UPDATE dados.table_names SET table_type='view' WHERE table_name='abac'");
    const view=await refusalOf(run("ALTER TABLE workspace.default.abac SET ROW FILTER workspace.default.is_br ON (region)"));
    assert.equal(view.status,400);assert.equal(message(view),"[EXPECT_TABLE_NOT_VIEW.NO_ALTERNATIVE] 'ALTER TABLE ... SET ROW FILTER' expects a table but `workspace`.`default`.`abac` is a view.  SQLSTATE: 42809");
    const viewMask=await refusalOf(run('ALTER TABLE workspace.default.abac ALTER COLUMN secret SET MASK workspace.default.hide'));
    assert.equal(viewMask.status,400);assert.equal(message(viewMask),"[EXPECT_TABLE_NOT_VIEW.NO_ALTERNATIVE] 'ALTER TABLE ... ALTER COLUMN' expects a table but `workspace`.`default`.`abac` is a view.  SQLSTATE: 42809");
    const alterView=await refusalOf(run('ALTER VIEW workspace.default.abac SET ROW FILTER workspace.default.is_br ON (region)'));
    assert.equal(alterView.status,400);assert.equal(message(alterView),"[PARSE_SYNTAX_ERROR] Syntax error at or near 'ROW'. SQLSTATE: 42601");
    await w.testDb.admin.query("UPDATE dados.table_names SET table_type='table' WHERE table_name='abac'");
    // 3. Privilege: owner, or MANAGE + SELECT. Reading only (SELECT) is not enough; complete MANAGE is enough.
    await w.rule(A,{policyId:'sel-only',subject:{kind:'human',id:'sel'},resource:{kind:'dataset',id:datasetId},operations:['read'],allowedColumns:cols});
    await w.rule(A,{policyId:'sel-exec',subject:{kind:'human',id:'sel'},resource:{kind:'function',id:'workspace.default.is_br'},operations:['execute']});
    await w.rule(A,{policyId:'mgr-table',subject:{kind:'human',id:'mgr'},resource:{kind:'dataset',id:datasetId},operations:operationsFor('dataset','manage'),allowedColumns:cols});
    await w.rule(A,{policyId:'mgr-exec',subject:{kind:'human',id:'mgr'},resource:{kind:'function',id:'workspace.default.is_br'},operations:['execute']});
    // As in Datacube Catalog, whoever uses the table by name also needs USE CATALOG and USE SCHEMA.
    for(const [kind,id,op] of [['catalog','workspace','use_catalog'],['schema','workspace.default','use_schema']])await w.rule(A,{policyId:'mgr-'+kind,subject:{kind:'human',id:'mgr'},resource:{kind:kind!,id:id!},operations:[op!]});
    assert.ok([403,404].includes((await refusalOf(run("ALTER TABLE workspace.default.abac SET ROW FILTER workspace.default.is_br ON (region)",human('sel')))).status));
    await run("ALTER TABLE workspace.default.abac SET ROW FILTER workspace.default.is_br ON (region)",human('mgr'));
    await run('ALTER TABLE workspace.default.abac DROP ROW FILTER');
    // 4. Functions in the global search index, only for those who can see.
    const searcher=createSearchService({cursorKey:w.cursorKey,policyVersionKey:w.policyKey,revalidate:{'catalog-function':async(s,i,items,c)=>{const out=new Map<string,{kind:string;name:string;path:string;ownerSubjectId:string|null}>();for(const item of items){const f=await catalog.functionVisible(s,i,item.id,c);if(f)out.set(searchItemKey(item),{kind:'function',name:item.id.split('.')[2]!,path:'workspace.default',ownerSubjectId:f.owner});}return out;}}});
    const search=async(as:typeof owner,q:string)=>(await w.run(A,s=>searcher.query(s,as,{q},ctx))).items.map(item=>item.resource.kind+':'+item.resource.id);
    assert.ok((await search(owner,'is_br')).includes('function:workspace.default.is_br'));
    assert.ok(!(await search(human('ninguem'),'is_br')).includes('function:workspace.default.is_br'));
    // Inherited visibility: READ in schema is valid for functions within it (no direct rule in function).
    await w.rule(A,{policyId:'inh-schema',subject:{kind:'human',id:'inh'},resource:{kind:'schema',id:'workspace.default'},operations:['read','use_schema']});
    await w.rule(A,{policyId:'inh-catalog',subject:{kind:'human',id:'inh'},resource:{kind:'catalog',id:'workspace'},operations:['read','use_catalog']});
    assert.ok((await search(human('inh'),'is_br')).includes('function:workspace.default.is_br'));
    await run('DROP FUNCTION workspace.default.hide');
    assert.ok(!(await search(owner,'hide')).includes('function:workspace.default.hide'));
    // 4 (common grains): permission granted to the `chefes` group is for those who are only in `diretoria`, after nesting.
    await w.rule(A,{policyId:'chefes-data',subject:{kind:'group',id:'chefes'},resource:{kind:'dataset',id:datasetId},operations:['read'],allowedColumns:cols});
    const eva=human('eva',A,['diretoria']);
    assert.equal((await w.run(A,s=>catalog.datasetAccess(s,eva,datasetId,ctx))) instanceof Denied,true);
    // 6. Nested groups: TO `chefes` policy is for those who are only in `diretoria`.
    await w.run(A,async s=>{await identityWorkspace(s,WS);await s.query("INSERT INTO fundacao.workspace_groups(tenant_id,workspace_id,group_id,name,created_by) VALUES($1,$2,'chefes','chefes','t'),($1,$2,'diretoria','diretoria','t') ON CONFLICT DO NOTHING",[s.tenantId,WS]);await setGroupNesting(s,WS,'admin',true,'chefes','diretoria',true);});
    await w.run(A,s=>policies.save(s,owner,null,{name:'chefes_veem',type:'row_filter',securable:'catalog:workspace',forTables:true,functionName:'workspace.default.is_br',toPrincipals:['chefes'],using:[{param:'r',alias:'region'}]} as never,null,'nest-pol',ctx));
    assert.equal((await w.run(A,s=>catalog.datasetAccess(s,eva,datasetId,ctx))) instanceof Denied,false);
    const dora=human('dora',A,['diretoria']);
    await w.rule(A,{policyId:'dora-data',subject:{kind:'human',id:'dora'},resource:{kind:'dataset',id:datasetId},operations:['read'],allowedColumns:cols});
    const guard=unwrap(await w.run(A,s=>catalog.datasetAccess(s,dora,datasetId,ctx))).governance!;
    assert.equal(guard.allows(rows[0]!),true);assert.equal(guard.allows(rows[1]!),false);// filter applied because board is inside bosses
    const outsider=unwrap(await w.run(A,s=>catalog.datasetAccess(s,reader,datasetId,ctx))).governance!;
    assert.equal(outsider.allows(rows[1]!),true);// who is not in bosses is not filtered
  }finally{await w.close();}
});
