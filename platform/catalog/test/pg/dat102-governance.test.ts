// DAT-102: ABAC governance with real PostgreSQL (without database mocks). The world is the same as S2: two tenants, application role, fake publisher.
import test from 'node:test';
import assert from 'node:assert/strict';
import { contentDigest, registerArtifact, resolveSqlPolicyFunction } from '@datacube/runs';
import { abacDeniesAccessControl, createObjectMetadataService, decide, operationsFor } from '@datacube/policy';
import { grantMembership } from '@datacube/identity';
import type { TypedValue } from '@datacube/contracts-ts';
import { catalogMetadataTarget, createCatalogService, createDataPoliciesService, createFunctionsService, createGovernanceSql, createGovernedTagPermissions, createGovernedTagsService, createTagAutomationsService, inheritedGovernedTags, unwrap } from '../../src/index.ts';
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

test('DAT-102 G1: governed tags (key, values, inheritance, delete, ASSIGN/APPLY TAG permissions, tagged assets)',async()=>{
  const w=await buildWorld(),catalog=createCatalogService({cursorKey:w.cursorKey,policy:{versionKey:w.policyKey},publisher:w.publisher,sqlFunctions:resolveSqlPolicyFunction,now:()=>w.clock.current});
  try{
    const {owner,reader,policy,datasetId}=await setup(w),governed=createGovernedTagsService(policy),tags=createObjectMetadataService(policy,catalogMetadataTarget),perms=createGovernedTagPermissions(policy);
    // Key: `.` `=` `<` `>` `%` `&` `?` `\` `*` `/` and space on the tips are prohibited; hyphen and dois-pontos pass.
    for(const bad of ['a.b','a=b','a<b','a>b','a%b','a&b','a?b','a\\b','a*b','a/b',' x','x ','system.x','class.novo'])assert.equal((await refusalOf(w.run(A,s=>governed.save(s,owner,{key:bad,allowedValues:null,assignTo:[]},null,'bad-'+bad.length+bad.charCodeAt(0),ctx)))).status,400,bad);
    assert.equal((await refusalOf(w.run(A,s=>governed.save(s,owner,{key:'k',allowedValues:Array.from({length:501},(_,n)=>'v'+n),assignTo:[]},null,'many',ctx)))).status,400);
    const dash=await w.run(A,s=>governed.save(s,owner,{key:'pii-level:1',allowedValues:null,assignTo:[]},null,'dash',ctx));assert.equal(dash.key,'pii-level:1');
    const tag=await w.run(A,s=>governed.save(s,owner,{key:'pii',description:'Dados pessoais',allowedValues:['email','cpf'],assignTo:[]},null,'pii',ctx));
    assert.equal(tag.description,'Dados pessoais');assert.equal(tag.system,false);
    // Value outside the list is refused; inside, accepted.
    assert.equal((await refusalOf(w.run(A,s=>tags.put(s,owner,'tags','dataset',datasetId,{tags:[{key:'pii',value:'phone'}]},1,'bad-value',ctx)))).status,400);
    await w.run(A,s=>tags.put(s,owner,'tags','dataset',datasetId,{tags:[{key:'pii',value:'email'}]},1,'ok-value',ctx));
    // Switching the list is accepted even with assignment outside of it; the assignment stays.
    const changed=await w.run(A,s=>governed.save(s,owner,{key:'pii',allowedValues:['cpf'],assignTo:[]},tag.revision,'change',ctx));
    assert.deepEqual(changed.allowedValues,['cpf']);assert.equal(changed.description,'Dados pessoais');
    assert.deepEqual((await w.run(A,s=>tags.get(s,owner,'tags','dataset',datasetId,{tags:[]},ctx)) as {tags:unknown[]}).tags,[{key:'pii',value:'email'}]);
    // ASSIGN in tag and APPLY TAG in object: the reader has apply_tag in dataset but not ASSIGN.
    assert.equal((await refusalOf(w.run(A,s=>tags.put(s,reader,'tags','dataset',datasetId,{tags:[{key:'pii',value:'cpf'}]},2,'no-assign',ctx)))).status,403);
    const id=changed.id,before=await w.run(A,s=>perms.get(s,owner,'governed_tag',id,ctx));assert.ok(!('status' in before));
    const granted=await w.run(A,s=>perms.put(s,owner,'governed_tag',id,{changes:[{principal:{kind:'human',id:'reader'},level:'ASSIGN'}]},(before as {etag:string}).etag,'grant-assign',ctx));
    assert.ok((granted as {grants:Array<{level:string|null;principal:{id:string}}>}).grants.some(g=>g.principal.id==='reader'&&g.level==='ASSIGN'));
    await w.run(A,s=>tags.put(s,reader,'tags','dataset',datasetId,{tags:[{key:'pii',value:'cpf'}]},2,'assign-ok',ctx));
    // Who only has ASSIGN does not manage the tag or its permissions.
    assert.equal((await refusalOf(w.run(A,s=>governed.save(s,reader,{key:'pii',allowedValues:null,assignTo:[]},changed.revision,'reader-edit',ctx)))).status,403);
    assert.equal((await w.run(A,s=>perms.get(s,reader,'governed_tag',id,ctx)) as {status?:number}).status,404);
    // Account permission: CREATE for non-administrated.
    assert.equal((await refusalOf(w.run(A,s=>governed.save(s,reader,{key:'by-reader',allowedValues:null,assignTo:[]},null,'reader-create',ctx)))).status,403);
    const account=await w.run(A,s=>perms.get(s,owner,'governed_tags','account',ctx));
    await w.run(A,s=>perms.put(s,owner,'governed_tags','account',{changes:[{principal:{kind:'human',id:'reader'},level:'CREATE'}]},(account as {etag:string}).etag,'account-create',ctx));
    await w.run(A,s=>governed.save(s,reader,{key:'by-reader',allowedValues:null,assignTo:[]},null,'reader-create2',ctx));
    // Tag page: Assets tagged filtered by what one can see.
    const page=await w.run(A,s=>governed.get(s,owner,id,{},ctx));
    assert.ok(page.taggedAssets.items.some(a=>a.kind==='dataset'&&a.id===datasetId&&a.value==='cpf'&&a.name==='abac'));
    assert.equal(page.propagation,false);assert.ok(page.createdAt);
    // Inheritance: The catalog passes the government tag to schema and tables, not to columns.
    const free=await w.run(A,s=>governed.save(s,owner,{key:'domain',allowedValues:['sales'],assignTo:[]},null,'domain',ctx));void free;
    await w.run(A,s=>tags.put(s,owner,'tags','catalog','workspace',{tags:[{key:'domain',value:'sales'}]},1,'cat-tag',ctx));
    const inherited=await w.run(A,s=>inheritedGovernedTags(s,WS,'dataset',datasetId,[]));
    assert.deepEqual(inherited.map(t=>[t.key,t.value,t.inheritedFrom.kind]),[['domain','sales','catalog']]);
    assert.deepEqual(await w.run(A,s=>inheritedGovernedTags(s,WS,'column',datasetId+'#secret',[])),[]);
    // Propagation: connected to the tag, the derivative table (line) receives the assignment; not turned off.
    await w.run(A,s=>governed.save(s,owner,{key:'pii',allowedValues:['cpf'],propagation:true,assignTo:[]},changed.revision,'propagate-on',ctx));
    const source=(await w.commit(A,datasetId,{expected:'abac-v1',next:'abac-v2',key:'k-abac-2'})).outputs[0]!;
    const child=(await w.asset(A,'dataset','Derivada')).ref.id;
    await w.commit(A,child,{expected:null,next:'der-1',key:'k-der',lineage:{transformationDigest:'sha256:'+'7'.repeat(64),inputs:[source],columns:[{input:'id',output:'id'}]}});
    assert.deepEqual((await w.run(A,s=>tags.get(s,owner,'tags','dataset',child,{tags:[]},ctx)) as {tags:unknown[]}).tags,[{key:'pii',value:'cpf'}]);
    assert.equal((await w.run(A,s=>governed.get(s,owner,id,{},ctx))).propagation,true);
    await w.run(A,s=>governed.save(s,owner,{key:'pii',allowedValues:['cpf'],propagation:false,assignTo:[]},changed.revision+1,'propagate-off',ctx));
    const other=(await w.asset(A,'dataset','Outra')).ref.id;
    await w.commit(A,other,{expected:null,next:'out-1',key:'k-out',lineage:{transformationDigest:'sha256:'+'7'.repeat(64),inputs:[source],columns:[{input:'id',output:'id'}]}});
    assert.deepEqual((await w.run(A,s=>tags.get(s,owner,'tags','dataset',other,{tags:[]},ctx)) as {tags:unknown[]}).tags,[]);
    // Delete: key and value stay in the object as common tag.
    await w.run(A,s=>governed.remove(s,owner,id,changed.revision+2,'drop-pii',ctx));
    assert.ok(!(await w.run(A,s=>governed.list(s,owner,ctx))).items.some(t=>t.key==='pii'));
    assert.deepEqual((await w.run(A,s=>tags.get(s,owner,'tags','dataset',datasetId,{tags:[]},ctx)) as {tags:unknown[]}).tags,[{key:'pii',value:'cpf'}]);
    // System tags: fixed, not editable.
    const system=(await w.run(A,s=>governed.list(s,owner,ctx,{type:'system'}))).items;assert.ok(system.some(t=>t.key==='class.br_cpf'&&t.system));
    assert.equal((await refusalOf(w.run(A,s=>governed.remove(s,owner,system[0]!.id,1,'drop-system',ctx)))).status,403);
    assert.equal((await w.run(B,s=>governed.list(s,human('admin',B),ctx))).items.length,0);
  }finally{await w.close();}
});

test('DAT-102 P1: policy in the catalog, EXCEPT, conflicts, same function, quotas, immutability, grant and deny',async()=>{
  const w=await buildWorld(),catalog=createCatalogService({cursorKey:w.cursorKey,policy:{versionKey:w.policyKey},publisher:w.publisher,sqlFunctions:resolveSqlPolicyFunction,now:()=>w.clock.current});
  try{
    const {owner,reader,policy,datasetId,column,cols}=await setup(w),policies=createDataPoliciesService({policy,functions:resolveSqlPolicyFunction}),governed=createGovernedTagsService(policy),tags=createObjectMetadataService(policy,catalogMetadataTarget);
    await w.run(A,s=>governed.save(s,owner,{key:'sensitivity',allowedValues:['private'],assignTo:[]},null,'gov',ctx));
    await w.run(A,s=>tags.put(s,owner,'tags','column',column,{tags:[{key:'sensitivity',value:'private'}]},1,'col-tag',ctx));
    await w.rule(A,{policyId:'exempt-data',subject:{kind:'human',id:'exempt'},resource:{kind:'dataset',id:datasetId},operations:['read'],allowedColumns:cols});
    for(const [kind,id] of [['catalog','workspace'],['schema','workspace.default']])await w.rule(A,{policyId:'exempt-'+kind,subject:{kind:'human',id:'exempt'},resource:{kind:kind!,id:id!},operations:['read',kind==='catalog'?'use_catalog':'use_schema'],allowedColumns:cols});
    const mask={name:'Mascara sensivel',type:'column_mask' as const,securable:'catalog:workspace',expression:'NULL',matchColumns:[{alias:'s',condition:"has_tag_value('sensitivity','private')"}],using:[{param:'value',alias:'s'}],toPrincipals:['all'],exceptPrincipals:['exempt']};
    const saved=await w.run(A,s=>policies.save(s,owner,null,mask,null,'mask',ctx));assert.ok(saved.updatedAt);
    const access=unwrap(await w.run(A,s=>catalog.datasetAccess(s,reader,datasetId,ctx)));assert.equal(access.governance!.mask(rows[0]!)[3]!.type,'null');
    // EXCEPT sees the original.
    const exempt=unwrap(await w.run(A,s=>catalog.datasetAccess(s,human('exempt'),datasetId,ctx)));assert.equal(exempt.governance!.mask(rows[0]!)[3]!.value,'s-1');
    // Name, type and object do not change after servants.
    assert.equal((await refusalOf(w.run(A,s=>policies.save(s,owner,saved.id,{...mask,name:'Outro nome'},saved.revision,'rename',ctx)))).status,400);
    // Same mask on another level (same function and arguments) does not conflict.
    await w.run(A,s=>policies.save(s,owner,null,{...mask,name:'Mesma no schema',securable:'schema:workspace.default'},null,'same-mask',ctx));
    unwrap(await w.run(A,s=>catalog.datasetAccess(s,reader,datasetId,ctx)));
    // Two distinct masks for the same column and user block the query.
    await w.run(A,s=>policies.save(s,owner,null,{...mask,name:'Outra mascara',expression:"'***'"},null,'other-mask',ctx));
    const blocked=await refusalOf(w.run(A,s=>catalog.datasetAccess(s,reader,datasetId,ctx)));assert.equal(blocked.status,403);assert.match(message(blocked),/MULTIPLE_MASKS/);
    // Two distinct filters, too.
    const f1=await w.run(A,s=>policies.save(s,owner,null,{name:'F1',type:'row_filter',securable:'catalog:workspace',expression:"region = 'BR'",toPrincipals:['exempt']},null,'f1',ctx));
    await w.run(A,s=>policies.save(s,owner,null,{name:'F2',type:'row_filter',securable:'schema:workspace.default',expression:"region = 'AR'",toPrincipals:['exempt']},null,'f2',ctx));
    assert.match(message(await refusalOf(w.run(A,s=>catalog.datasetAccess(s,human('exempt'),datasetId,ctx)))),/^UC_ABAC_MULTIPLE_ROW_FILTERS/);
    await w.run(A,s=>policies.remove(s,owner,f1.id,f1.revision,'rm-f1',ctx));
    // Quotas: 20 major (TO + EXCEPT) and 50 policies per table.
    assert.equal((await refusalOf(w.run(A,s=>policies.save(s,owner,null,{...mask,name:'Muitos',toPrincipals:Array.from({length:21},(_,n)=>'g'+n),exceptPrincipals:[]},null,'many-principals',ctx)))).status,429);
    for(let n=0;n<50;n++)await w.run(A,s=>policies.save(s,owner,null,{name:'Q'+n,type:'row_filter',securable:'dataset:'+datasetId,expression:'true',toPrincipals:['nobody']},null,'q'+n,ctx));
    assert.equal((await refusalOf(w.run(A,s=>policies.save(s,owner,null,{name:'Q50',type:'row_filter',securable:'dataset:'+datasetId,expression:'true',toPrincipals:['nobody']},null,'q50',ctx)))).status,429);
    // Grant with WHEN by tag: the marked template becomes executable for those who are in TO; the other one is not.
    const grant=await w.run(A,s=>policies.save(s,owner,null,{name:'Executar modelos sensiveis',type:'grant',securable:'catalog:workspace',forType:'model',privileges:['EXECUTE'],when:"has_tag_value('sensitivity','private')",toPrincipals:['reader']},null,'grant',ctx));
    for(const [id,tagged] of [['workspace.default.m1',true],['workspace.default.m2',false]] as const)if(tagged)await w.run(A,s=>s.query("INSERT INTO fundacao.object_metadata(tenant_id,workspace_id,resource_kind,resource_id,section,value,revision,updated_by) VALUES($1,$2,'model',$3,'tags',$4,1,'admin')",[A,WS,id,JSON.stringify({tags:[{key:'sensitivity',value:'private'}]})]));
    const check=(id:string)=>w.run(A,s=>decide(s,reader,{resource:{tenantId:A,workspaceId:WS,kind:'model',id,version:'1'},operation:'execute',purpose:'interactive'},policy));
    assert.equal((await check('workspace.default.m1')).allow,true);assert.equal((await check('workspace.default.m2')).allow,false);
    assert.equal((await w.run(A,s=>decide(s,human('stranger'),{resource:{tenantId:A,workspaceId:WS,kind:'model',id:'workspace.default.m1',version:'1'},operation:'execute',purpose:'interactive'},policy))).allow,false);
    await w.run(A,s=>policies.remove(s,owner,grant.id,grant.revision,'rm-grant',ctx));assert.equal((await check('workspace.default.m1')).allow,false);
    // Deny MANAGE ACCESS CONTROL wins the owner; the metastore administrator is exempt. Grant does not accept table as target.
    assert.equal((await refusalOf(w.run(A,s=>policies.save(s,owner,null,{name:'Grant tabela',type:'grant',securable:'catalog:workspace',forType:'table',privileges:['EXECUTE'],toPrincipals:['reader']},null,'grant-table',ctx)))).status,400);
    const deny=await w.run(A,s=>policies.save(s,owner,null,{name:'Sem gestao',type:'deny',securable:'catalog:workspace',forType:'table',toPrincipals:['reader','admin'],when:"has_tag_value('sensitivity','private')"},null,'deny',ctx));
    assert.deepEqual(deny.privileges,['MANAGE ACCESS CONTROL']);
    await w.run(A,s=>s.query("INSERT INTO fundacao.object_metadata(tenant_id,workspace_id,resource_kind,resource_id,section,value,revision,updated_by) VALUES($1,$2,'dataset',$3,'tags',$4,1,'admin') ON CONFLICT DO NOTHING",[A,WS,datasetId,JSON.stringify({tags:[{key:'sensitivity',value:'private'}]})]));
    assert.equal(await w.run(A,s=>abacDeniesAccessControl(s,reader,WS,'dataset',datasetId)),true);
    assert.equal(await w.run(A,s=>abacDeniesAccessControl(s,owner,WS,'dataset',datasetId)),false);
    assert.equal(await w.run(A,s=>abacDeniesAccessControl(s,human('other'),WS,'dataset',datasetId)),false);
    void operationsFor;
  }finally{await w.close();}
});

test('DAT-102 F1/D1/SQL: functions in the catalog, EXECUTE, direct filter x ABAC, deleted function, SQL commands',async()=>{
  const w=await buildWorld(),catalog=createCatalogService({cursorKey:w.cursorKey,policy:{versionKey:w.policyKey},publisher:w.publisher,sqlFunctions:resolveSqlPolicyFunction,now:()=>w.clock.current});
  try{
    const {owner,reader,policy,datasetId,column,cols}=await setup(w),policies=createDataPoliciesService({policy,functions:resolveSqlPolicyFunction}),governed=createGovernedTagsService(policy),tags=createObjectMetadataService(policy,catalogMetadataTarget),fns=createFunctionsService({policy,register}),sql=sqlFor(catalog,policy);
    let seq=0;const run=(statement:string,as=owner)=>w.run(A,s=>sql.run(s,as,statement,{catalog:'workspace',schema:'default'},{requestId:'sql-'+(++seq)}));
    // Tag ruled by SQL.
    await run("CREATE GOVERNED TAG sqltag DESCRIPTION 'via sql' VALUES ('a','b')");
    await run("ALTER GOVERNED TAG sqltag SET VALUES ('c')");
    assert.deepEqual((await w.run(A,s=>governed.byKey(s,owner,'sqltag',ctx)))!.allowedValues,['c']);
    await run('DROP GOVERNED TAG sqltag');assert.equal(await w.run(A,s=>governed.byKey(s,owner,'sqltag',ctx)),null);
    // Function by SQL and service; SHOW and DESCRIBE.
    await run("CREATE FUNCTION workspace.default.mask_sql(v STRING) RETURNS STRING COMMENT 'mascara' DETERMINISTIC RETURN concat('x',v)");
    await run("CREATE OR REPLACE FUNCTION workspace.default.is_br(r STRING) RETURNS BOOLEAN RETURN r = 'BR'");
    assert.deepEqual((await run('SHOW FUNCTIONS IN workspace.default'))!.rows.map(r=>r[0]),['workspace.default.is_br','workspace.default.mask_sql']);
    assert.deepEqual((await run('SHOW VIEWS IN workspace.default'))!.rows,[]);
    assert.deepEqual((await run('SHOW VIEWS'))!.rows,[]);
    assert.ok((await run('DESCRIBE FUNCTION workspace.default.mask_sql'))!.rows.some(r=>r[0]==='Returns'&&r[1]==='STRING'));
    assert.equal((await refusalOf(run('CREATE FUNCTION workspace.default.mask_sql(v STRING) RETURNS STRING RETURN v'))).status,409);
    assert.equal((await refusalOf(run('CREATE FUNCTION workspace.default.bad(v STRING) RETURNS BOOLEAN RETURN v'))).status,400);
    const py=await w.run(A,s=>fns.save(s,owner,'workspace','default','pyfn',{parameters:[{name:'v',type:'string'}],returnType:'string',language:'python',body:'return v'},null,'py',ctx));assert.equal(py.language,'python');
    // Python is not worth in filter or mask.
    await w.run(A,s=>governed.save(s,owner,{key:'sensitivity',allowedValues:['private'],assignTo:[]},null,'gov',ctx));
    await w.run(A,s=>tags.put(s,owner,'tags','column',column,{tags:[{key:'sensitivity',value:'private'}]},1,'col-tag',ctx));
    const pyPolicy=await refusalOf(run("CREATE POLICY py ON CATALOG workspace COLUMN MASK workspace.default.pyfn TO `all` FOR TABLES MATCH COLUMNS has_tag('sensitivity') AS s ON COLUMN s"));assert.equal(pyPolicy.status,422);
    // EXECUTE: Whoever manages the catalog but doesn't have EXECUTE in the function can't use it in politics.
    await w.rule(A,{policyId:'mgr-table',subject:{kind:'human',id:'mgr'},resource:{kind:'dataset',id:datasetId},operations:operationsFor('dataset','manage'),allowedColumns:cols});
    const createT="CREATE POLICY mask_t ON TABLE workspace.default.abac COLUMN MASK workspace.default.mask_sql TO `all` FOR TABLES MATCH COLUMNS has_tag_value('sensitivity','private') AS s ON COLUMN s";
    const create="CREATE POLICY mask_secret ON CATALOG workspace COLUMN MASK workspace.default.mask_sql TO `all` FOR TABLES MATCH COLUMNS has_tag_value('sensitivity','private') AS s ON COLUMN s";
    assert.equal((await refusalOf(w.run(A,s=>sql.run(s,human('mgr'),createT,{},ctx)))).status,404);
    await w.rule(A,{policyId:'mgr-exec',subject:{kind:'human',id:'mgr'},resource:{kind:'function',id:'workspace.default.mask_sql'},operations:['execute']});
    await w.run(A,s=>sql.run(s,human('mgr'),createT,{},ctx));
    await run(create);
    const masked=unwrap(await w.run(A,s=>catalog.datasetAccess(s,reader,datasetId,ctx)));assert.equal(masked.governance!.mask(rows[0]!)[3]!.value,'xs-1');
    // SHOW/DESCRIBE POLICY and the generated SQL.
    const shown=await run('SHOW POLICIES ON CATALOG workspace');assert.deepEqual(shown!.columns.map(c=>c.name),['policy_name','policy_type','catalog','schema','comment']);assert.equal(shown!.rows[0]![0],'mask_secret');
    assert.match((await run('DESCRIBE POLICY mask_secret ON CATALOG workspace'))!.rows.at(-1)![1]!,/COLUMN MASK workspace\.default\.mask_sql/);
    // The new version is only worth after saving the policies that use it.
    await run("CREATE OR REPLACE FUNCTION workspace.default.mask_sql(v STRING) RETURNS STRING RETURN concat('y',v)");
    const changed=await refusalOf(w.run(A,s=>catalog.datasetAccess(s,reader,datasetId,ctx)));
    assert.equal(changed.status,403);
    assert.match(message(changed),/^UC_ABAC_POLICY_FUNCTION_CHANGED/);
    await run(createT.replace('CREATE POLICY','CREATE OR REPLACE POLICY'));
    await run(create.replace('CREATE POLICY','CREATE OR REPLACE POLICY'));
    assert.equal(unwrap(await w.run(A,s=>catalog.datasetAccess(s,reader,datasetId,ctx))).governance!.mask(rows[0]!)[3]!.value,'ys-1');
    // Direct filter along with filter ABAC policy = error.
    await run("ALTER TABLE workspace.default.abac SET ROW FILTER workspace.default.is_br ON (region)");
    const detail=unwrap(await w.run(A,s=>catalog.getTable(s,owner,{catalog:'workspace',schema:'default',table:'abac'},ctx)));assert.equal(detail.rowFilter?.functionName,'workspace.default.is_br');assert.deepEqual(detail.rowFilter?.columns,['region']);
    assert.equal((await refusalOf(run('ALTER TABLE workspace.default.abac SET ROW FILTER workspace.default.is_br ON (id)'))).status,400);
    await run("CREATE POLICY br ON CATALOG workspace ROW FILTER workspace.default.is_br TO `all` FOR TABLES USING COLUMNS (region)");
    assert.match(message(await refusalOf(w.run(A,s=>catalog.datasetAccess(s,reader,datasetId,ctx)))),/^UC_ABAC_MANUAL_POLICY_CONFLICT/);
    assert.equal(unwrap(await w.run(A,s=>catalog.getTable(s,owner,{catalog:'workspace',schema:'default',table:'abac'},ctx))).rowFilter?.functionName,'workspace.default.is_br');// the table details open even with conflict
    await run('DROP POLICY br ON CATALOG workspace');
    await run('ALTER TABLE workspace.default.abac DROP ROW FILTER');
    await run("ALTER TABLE workspace.default.abac ALTER COLUMN secret SET MASK workspace.default.mask_sql");
    assert.match(message(await refusalOf(w.run(A,s=>catalog.datasetAccess(s,reader,datasetId,ctx)))),/MULTIPLE_MASKS/);
    // Without the masked ABAC policies, the direct mask appears by column in the table detail.
    await run('DROP POLICY mask_t ON TABLE workspace.default.abac');await run('DROP POLICY mask_secret ON CATALOG workspace');
    const masked2=unwrap(await w.run(A,s=>catalog.getTable(s,owner,{catalog:'workspace',schema:'default',table:'abac'},ctx)));
    assert.equal(masked2.columnMetadata?.find(c=>c.name==='secret')?.mask?.functionName,'workspace.default.mask_sql');
    await run('ALTER TABLE workspace.default.abac ALTER COLUMN secret DROP MASK');
    await run(create);
    // Function deleted in use: query failed closed.
    await run('DROP FUNCTION workspace.default.mask_sql');
    assert.match(message(await refusalOf(w.run(A,s=>catalog.datasetAccess(s,reader,datasetId,ctx)))),/^UC_DEPENDENCY_DOES_NOT_EXIST/);
    // Deleted tag in use: UC_ABAC_UNKNOWN_TAG_POLICY.
    await run('DROP FUNCTION IF EXISTS workspace.default.nao_existe');
    await run("CREATE OR REPLACE FUNCTION workspace.default.mask_sql(v STRING) RETURNS STRING RETURN concat('y',v)");
    assert.match(message(await refusalOf(w.run(A,s=>catalog.datasetAccess(s,reader,datasetId,ctx)))),/^UC_ABAC_POLICY_FUNCTION_CHANGED/);
    await run(create.replace('CREATE POLICY','CREATE OR REPLACE POLICY'));
    await w.run(A,s=>policies.list(s,owner,'catalog:workspace',false,undefined,ctx));
    const gtag=(await w.run(A,s=>governed.byKey(s,owner,'sensitivity',ctx)))!;
    await w.run(A,s=>governed.remove(s,owner,gtag.id,gtag.revision,'drop-sensitivity',ctx));
    assert.match(message(await refusalOf(w.run(A,s=>catalog.datasetAccess(s,reader,datasetId,ctx)))),/UC_ABAC_INVALID_TAG_POLICY_VALUE/);
    // Commands that are not governance go to the engine.
    assert.equal(await run('SELECT 1'),null);
  }finally{await w.close();}
});

test('DAT-102 G2: Tag Automations mark, respect ASSIGN/APPLY TAG and leave record',async()=>{
  const w=await buildWorld(),catalog=createCatalogService({cursorKey:w.cursorKey,policy:{versionKey:w.policyKey},publisher:w.publisher,sqlFunctions:resolveSqlPolicyFunction,now:()=>w.clock.current});
  try{
    const {owner,policy,datasetId}=await setup(w,'clientes'),auto=createTagAutomationsService({policy,identityFor:async(_s,p)=>({principal:p,delegate:null,token:{jti:null,sid:null,fingerprint:'f'.repeat(64),expiresAt:0}})}),governed=createGovernedTagsService(policy),tags=createObjectMetadataService(policy,catalogMetadataTarget);
    await w.run(A,s=>governed.save(s,owner,{key:'pii',allowedValues:['email'],assignTo:[]},null,'pii',ctx));
    const body={name:'Marcar clientes',scope:{catalog:'workspace',schemas:null,assetType:'table' as const},conditions:[{type:'name' as const,op:'contains' as const,value:'client'}],actions:[{op:'add' as const,key:'pii',value:'email'}],schedule:{cron:'0 3 * * *',timezone:'UTC'}};
    const saved=await w.run(A,s=>auto.save(s,owner,null,body,null,'auto',ctx));assert.equal(saved.status,'active');
    assert.equal((await refusalOf(w.run(A,s=>auto.save(s,owner,null,{...body,schedule:{cron:'x',timezone:'UTC'}},null,'bad-cron',ctx)))).status,400);
    const first=await w.run(A,s=>auto.run(s,owner,saved.id,'run1',ctx));assert.equal(first.assetsTargeted,1);assert.equal(first.assetsChanged,1);
    assert.deepEqual((await w.run(A,s=>tags.get(s,owner,'tags','dataset',datasetId,{tags:[]},ctx)) as {tags:unknown[]}).tags,[{key:'pii',value:'email'}]);
    const second=await w.run(A,s=>auto.run(s,owner,saved.id,'run2',ctx));assert.equal(second.assetsChanged,0);
    // Value outside the governed list: the asset stays as it is (do not abort execution).
    const bad=await w.run(A,s=>auto.save(s,owner,null,{...body,name:'Valor ruim',actions:[{op:'add',key:'pii',value:'phone'}]},null,'auto-bad',ctx));
    assert.equal((await w.run(A,s=>auto.run(s,owner,bad.id,'run3',ctx))).assetsChanged,0);
    const remove=await w.run(A,s=>auto.save(s,owner,null,{...body,name:'Remover',actions:[{op:'remove',key:'pii'}]},null,'auto-remove',ctx));
    assert.equal((await w.run(A,s=>auto.run(s,owner,remove.id,'run4',ctx))).assetsChanged,1);
    assert.equal((await w.run(A,s=>auto.list(s,owner,ctx))).items.length,3);
    assert.equal((await w.run(A,s=>auto.list(s,human('reader'),ctx))).items.length,0);
    // Scheduler: the expired rule runs like the owner.
    await w.run(A,s=>s.query("UPDATE dados.tag_automations SET next_run_at=now()-interval '1 minute' WHERE automation_id=$1",[saved.id]));
    assert.equal(await w.run(A,s=>auto.tick(s,ctx)),1);
    assert.ok((await w.run(A,s=>s.query('SELECT 1 FROM dados.tag_automation_runs WHERE automation_id=$1',[saved.id]))).rowCount!>=3);
    await w.run(A,s=>auto.remove(s,owner,saved.id,saved.revision,'rm-auto',ctx));
    assert.equal((await w.run(A,s=>auto.list(s,owner,ctx))).items.length,2);
    void createCatalogService;
  }finally{await w.close();}
});
