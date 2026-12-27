// Real PostgreSQL and Owner APIs. Physical Publication and Range S3 are explicit doubles of this focal test.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { contentDigest,registerArtifact,resolveSqlPolicyFunction } from '@datacube/runs';
import { publishPolicy,currentPolicyVersion } from '@datacube/policy';
import { createObjectMetadataService } from '@datacube/policy';
import { grantMembership } from '@datacube/identity';
import { parsePolicyExpression,evaluatePolicyExpression } from '../../src/policy-expression.ts';
import { policyExpressionSql } from '../../src/policy-expression-sql.ts';
import { createScanMaterializer } from '../../../../workers/dispatcher/src/inputs.ts';
import { PageReader } from '@datacube/storage';
import type { S3Client } from '@datacube/storage';
import type { ArtifactManifest,TypedValue } from '@datacube/contracts-ts';
import { createCatalogService,catalogMetadataTarget,createDataPoliciesService,createGovernedTagsService,unwrap } from '../../src/index.ts';
import { A,B,WS,buildWorld,ctx,human,int,str,dec,salesSchema,refusalOf } from './world.ts';

test('S2: Inherited ABAC, governed tags, masks before filtro/page, sample refusal and revocation',async()=>{
  const w=await buildWorld(),owner=human('admin',A,['admins','admin']),reader=human('reader');
  const policy={versionKey:w.policyKey},catalog=createCatalogService({cursorKey:w.cursorKey,policy,publisher:w.publisher,sqlFunctions:resolveSqlPolicyFunction,now:()=>w.clock.current});
  const policies=createDataPoliciesService({policy,functions:resolveSqlPolicyFunction}),governed=createGovernedTagsService(policy),tags=createObjectMetadataService(policy,catalogMetadataTarget);
  try {
    await w.run(A,s=>grantMembership(s,{actor:owner.principal,requestId:ctx.requestId},{workspaceId:'default',subjectId:'admin',subjectKind:'human',groups:['admin']}));
    const asset=await w.asset(A,'dataset','ABAC'),snapshot=(await w.commit(A,asset.ref.id,{expected:null,next:'abac-v1'})).outputs[0]!;
    await w.run(A,async s=>{await catalog.ensureDefaultNamespaces(s,WS,{principal:owner.principal,requestId:ctx.requestId});await catalog.registerTable(s,WS,{catalog:'workspace',schema:'default',table:'abac',datasetId:asset.ref.id,createdBy:'admin',now:w.clock.current});});
    await w.rule(A,{policyId:'reader-data',subject:{kind:'human',id:'reader'},resource:{kind:'dataset',id:asset.ref.id},operations:['read','write','apply_tag'],allowedColumns:salesSchema.columns.map(c=>c.name)});
    for(const [kind,id] of [['catalog','workspace'],['schema','workspace.default']])await w.rule(A,{policyId:'reader-'+kind,subject:{kind:'human',id:'reader'},resource:{kind:kind!,id:id!},operations:['read',kind==='catalog'?'use_catalog':'use_schema'],allowedColumns:salesSchema.columns.map(c=>c.name)});
    await w.run(A,s=>governed.save(s,owner,{key:'sensitivity',allowedValues:['private'],assignTo:[]},null,'gov',ctx));
    const column='workspace.default.abac.secret';
    await w.run(A,s=>tags.put(s,owner,'tags','column',column,{tags:[{key:'sensitivity',value:'private'}]},1,'assign',ctx));
    assert.equal((await refusalOf(w.run(A,s=>tags.put(s,reader,'tags','column',column,{tags:[]},2,'remove-without-assign',ctx)))).status,403);
    const filter=await w.run(A,s=>policies.save(s,owner,null,{name:'Só BR',type:'row_filter',securable:'catalog:workspace',expression:"region = 'BR'",toPrincipals:['reader']},null,'filter',ctx));
    await w.run(A,s=>policies.save(s,owner,null,{name:'Segredo governado',type:'column_mask',securable:'catalog:workspace',expression:'NULL',matchColumns:[{alias:'s',condition:"has_tag_value('sensitivity','private')"}],using:[{param:'value',alias:'s'}],toPrincipals:['reader']},null,'mask',ctx));
    assert.equal((await refusalOf(w.run(A,s=>policies.save(s,reader,filter.id,{name:'Alterar',type:'row_filter',securable:'catalog:workspace',expression:'true'},filter.revision,'denied',ctx)))).status,404);
    const rows:TypedValue[][]=[[int(1),str('BR'),dec('10.00'),str('s-1')],[int(2),str('AR'),dec('20.00'),str('s-2')],[int(3),str('BR'),dec('30.00'),str('s-3')]];
    const run={tenantId:A,workspaceId:WS,kind:'run',id:'abac-run',version:'1'};
    const stored=unwrap(await w.run(A,s=>catalog.storeResult(s,owner,{run,snapshot,schema:salesSchema,rows},ctx)));
    const access=unwrap(await w.run(A,s=>catalog.datasetAccess(s,reader,asset.ref.id,ctx)));
    assert.equal(access.unrestricted,false);assert.equal(access.governance!.allows(rows[1]!),false);assert.equal(access.governance!.mask(rows[0]!)[3]!.type,'null');
    const first=unwrap(await w.run(A,s=>catalog.readResult(s,reader,stored.resultId,{limit:1},ctx)));
    assert.equal(first.rows[0]![0]!.value,'1');assert.equal(first.rows[0]![3]!.type,'null');assert.ok(first.page.nextCursor);
    assert.equal(first.schema.columns[3]!.nullable,true);
    const second=unwrap(await w.run(A,s=>catalog.readResult(s,reader,stored.resultId,{limit:1,cursor:first.page.nextCursor!},ctx)));
    assert.equal(second.rows[0]![0]!.value,'3');assert.equal(second.page.nextCursor,null);
    const inferred=unwrap(await w.run(A,s=>catalog.readResult(s,reader,stored.resultId,{filter:['secret~eq~s-1']},ctx)));assert.deepEqual(inferred.rows,[]);
    const bytes=Buffer.from([JSON.stringify({format:'datacube.result.v1',run,snapshot,schema:salesSchema,expiresAt:new Date(Date.now()+600_000).toISOString()}),...rows.map(r=>JSON.stringify(r)),''].join('\n'));
    let reads=0;const pageReader=new PageReader({catalog,cursorKey:w.cursorKey,s3:{async getRange(_key:string,start:number,end:number){reads++;return {bytes:bytes.subarray(start,end+1),total:bytes.length};}} as unknown as S3Client});
    const physical=unwrap(await w.run(A,s=>pageReader.readPage(s,reader,{datasetId:asset.ref.id,resultId:'physical'},{limit:10},ctx)));
    assert.deepEqual(physical.rows.map(r=>r[0]!.value),['1','3']);assert.ok(physical.rows.every(r=>r[3]!.type==='null'));
    // The same protection, with reordered header and grants that hide the filter column.
    await w.rule(A,{policyId:'reader-projection',subject:{kind:'human',id:'partial'},resource:{kind:'dataset',id:asset.ref.id},operations:['read'],allowedColumns:['secret']});
    await w.run(A,s=>policies.save(s,owner,null,{name:'Filtro oculto',type:'row_filter',securable:'dataset:'+asset.ref.id,expression:"region = 'BR'",toPrincipals:['partial']},null,'partial-filter',ctx));
    await w.run(A,s=>policies.save(s,owner,null,{name:'Máscara parcial',type:'column_mask',securable:'dataset:'+asset.ref.id,expression:'NULL',columns:['secret'],toPrincipals:['partial']},null,'partial-mask',ctx));
    const order=[3,2,1,0],reordered={...salesSchema,columns:order.map(n=>salesSchema.columns[n]!)},reorderedRows=rows.map(r=>order.map(n=>r[n]!));
    const securedBytes=Buffer.from([JSON.stringify({format:'datacube.result.v1',run,snapshot,schema:reordered,expiresAt:new Date(Date.now()+600000).toISOString()}),...reorderedRows.map(r=>JSON.stringify(r)),''].join('\n'));
    const reorderedReader=new PageReader({catalog,cursorKey:w.cursorKey,s3:{async getRange(_key:string,start:number,end:number){return {bytes:securedBytes.subarray(start,end+1),total:securedBytes.length};}} as unknown as S3Client});
    const secured=unwrap(await w.run(A,s=>reorderedReader.readPage(s,human('partial'),{datasetId:asset.ref.id,resultId:'reordered'},{},ctx)));
    assert.deepEqual(secured.rows,[[{type:'null',value:null}],[{type:'null',value:null}]]);
    let materialized=false;
    const materialize=createScanMaterializer({catalog,scan:async request=>{assert.deepEqual(request.schema,salesSchema);materialized=true;return new Uint8Array();},gateway:{async putResult(){return {etag:null,sha256:'',size:0};}}});
    const finish=await w.run(A,s=>materialize(s,{scope:{tenantId:A,workspaceId:WS,runId:'r',attemptId:'a'},identity:human('partial')},snapshot,0));assert.equal(materialized,false);await (finish as () => Promise<unknown>)();assert.equal(materialized,true);
    const projectedBytes=Buffer.from(JSON.stringify({format:'datacube.result.v1',run,snapshot,schema:{...salesSchema,columns:[salesSchema.columns[3]]},expiresAt:new Date(Date.now()+600000).toISOString()})+'\n'+JSON.stringify([str('raw-secret')])+'\n');
    const projectedReader=new PageReader({catalog,cursorKey:w.cursorKey,s3:{async getRange(_key:string,start:number,end:number){return {bytes:projectedBytes.subarray(start,end+1),total:projectedBytes.length};}} as unknown as S3Client});
    assert.equal((await refusalOf(w.run(A,s=>projectedReader.readPage(s,human('partial'),{datasetId:asset.ref.id,resultId:'projected'},{},ctx)))).status,403);
    const before=reads;assert.equal((await refusalOf(w.run(A,s=>pageReader.readPage(s,human('stranger'),{datasetId:asset.ref.id,resultId:'physical'},{},ctx)))).status,404);assert.equal(reads,before);
    const derived=unwrap(await w.run(A,async s=>catalog.storeDerivedResult(s,reader,{resultId:'derived-abac',run,sources:[snapshot],schema:{schemaVersion:'v1',columns:[salesSchema.columns[0]!]},rows:[[int(1)]],policyVersion:unwrap(await catalog.datasetAccess(s,reader,asset.ref.id,ctx)).decision.policyVersion},ctx)));
    const sample=unwrap(await w.run(A,s=>catalog.readAssistantSample(s,reader,derived.resultId,null,ctx)));
    await w.run(A,s=>tags.put(s,owner,'tags','column',column,{tags:[]},2,'remove-governed',ctx));
    assert.equal((await refusalOf(w.run(A,s=>catalog.readResult(s,reader,derived.resultId,{},ctx)))).status,403);
    assert.equal((await refusalOf(w.run(A,s=>catalog.readAssistantSample(s,reader,derived.resultId,sample.authorizationToken,ctx)))).status,404);
    assert.equal((await w.run(B,s=>s.query('SELECT 1 FROM dados.data_policies'))).rowCount,0);
    // UDF SQL published: the EXECUTE authorisation is independent of MANAGE in the catalogue.
    const content=JSON.stringify({language:'sql',parameters:['value'],returnType:'string',expression:'sha256(value)'});
    const fixture=JSON.parse(readFileSync(new URL('../../../../contracts/fixtures/valid.json',import.meta.url),'utf8')).ArtifactManifest as ArtifactManifest;
    await w.run(A,s=>registerArtifact(s,{actor:owner.principal,requestId:ctx.requestId},{manifest:{...fixture,kind:'function',ref:{tenantId:A,workspaceId:WS,kind:'function',id:'hash-secret',version:'v1'},digest:contentDigest(content)},content}));
    const named={name:'UDF',type:'column_mask',securable:'dataset:'+asset.ref.id,functionName:'hash-secret',columns:['secret'],toPrincipals:['reader']};
    assert.equal((await refusalOf(w.run(A,s=>policies.save(s,owner,null,named,null,'no-execute',ctx)))).status,404);
    await w.rule(A,{policyId:'execute-hash',subject:{kind:'human',id:'admin'},resource:{kind:'function',id:'hash-secret'},operations:['execute']});
    await w.run(A,s=>policies.save(s,owner,null,named,null,'execute',ctx));
    const hashed=unwrap(await w.run(A,s=>catalog.datasetAccess(s,reader,asset.ref.id,ctx))).governance!.mask(rows[0]!)[3]!;
    assert.equal(hashed.value,createHash('sha256').update('s-1').digest('hex'));
  } finally {await w.close();}
});

test('S2: expressions have the same verdict in PostgreSQL and object reader',async()=>{
  const w=await buildWorld();try {
    const columns=[{name:'d',type:'double' as const,nullable:false},{name:'null',type:'string' as const,nullable:false},{name:'t1',type:'timestamp' as const,nullable:false,timezone:'UTC'},{name:'t2',type:'timestamp' as const,nullable:false,timezone:'UTC'}];
    const row:TypedValue[]=[{type:'double',value:'10'},str('😀'),{type:'timestamp',value:'2026-01-01T00:00:00.1234565Z',timezone:'UTC'},{type:'timestamp',value:'2026-01-01T00:00:00.123456Z',timezone:'UTC'}];
    for(const source of ['d < 2','d >= 10',`substr('abc',0,1) = ''`,`substr('abc',-1,3) = 'a'`,`"null" > 'Ｚ'`,`lower('İABC') = 'İabc'`,'t1 = t2']){
      const expr=parsePolicyExpression(source),scope={subject:'reader',groups:[],tags:new Map<string,string|null>()},values=Object.fromEntries(columns.map((c,n)=>[c.name,row[n]!]));
      const js=evaluatePolicyExpression(expr,{...scope,values}),params:unknown[]=[JSON.stringify(row)],sql=policyExpressionSql(expr,{schemaVersion:'v1',columns},value=>{params.push(value);return '$'+params.length;},scope);
      const pg=await w.run(A,s=>s.query<{value:boolean}>(`SELECT (${sql.sql}) AS value FROM (SELECT $1::jsonb AS cells) q`,params));assert.equal(pg.rows[0]!.value,js.value,source);
    }
    assert.throws(()=>policyExpressionSql(parsePolicyExpression('CASE WHEN true THEN 1 ELSE 1.5 END'),{schemaVersion:'v1',columns},()=>'$1',{subject:'reader',groups:[],tags:new Map()}));
  }finally{await w.close();}
});

test('S2: Metastore protects the tenant\'s workspaces and the PUT filter is atomic',async()=>{
 const w=await buildWorld(),owner=human('admin',A,['admins','admin']),reader=human('reader'),policy={versionKey:w.policyKey},policies=createDataPoliciesService({policy});
 try{
  await w.run(A,s=>grantMembership(s,{actor:owner.principal,requestId:ctx.requestId},{workspaceId:'default',subjectId:'admin',subjectKind:'human',groups:['admin']}));
  const dataset=await w.asset(A,'dataset','Direto');await w.commit(A,dataset.ref.id,{expected:null,next:'direct-v1'});
  const name={catalog:'workspace',schema:'default',table:'direct'};
  await w.run(A,async s=>{await w.catalog.ensureDefaultNamespaces(s,WS,{principal:owner.principal,requestId:ctx.requestId});await w.catalog.registerTable(s,WS,{...name,datasetId:dataset.ref.id,createdBy:'admin',now:w.clock.current});});
  const saved=unwrap(await w.run(A,s=>w.catalog.updateTableMetadata(s,owner,name,{rowFilter:{expression:"region = 'BR'"}},1,'direct-row',ctx)));
  const before=(await w.run(A,s=>s.query('SELECT definition FROM dados.data_policies'))).rows;
  assert.equal((await refusalOf(w.run(A,s=>w.catalog.updateTableMetadata(s,owner,name,{rowFilter:{expression:'false'},columnMasks:[{column:'secret',functionName:'missing'}]},saved.metadataRevision!,'atomic-denied',ctx)))).status,404);
  assert.deepEqual((await w.run(A,s=>s.query('SELECT definition FROM dados.data_policies'))).rows,before);
  await w.rule(A,{policyId:'limited-reader',subject:{kind:'human',id:'reader'},resource:{kind:'dataset',id:dataset.ref.id},operations:['read'],allowedColumns:['id']});
  for(const [kind,id] of [['catalog','workspace'],['schema','workspace.default']])await w.rule(A,{policyId:'limited-'+kind,subject:{kind:'human',id:'reader'},resource:{kind:kind!,id:id!},operations:['read',kind==='catalog'?'use_catalog':'use_schema'],allowedColumns:['id']});
  const detail=unwrap(await w.run(A,s=>w.catalog.getTable(s,reader,name,ctx)));assert.equal(detail.rowFilter,null);assert.equal(JSON.stringify(detail).includes('region ='),false);
  assert.equal((await refusalOf(w.run(A,s=>policies.list(s,reader,'dataset:'+dataset.ref.id,false,undefined,ctx)))).status,404);
  const fakeAdmin=human('local-admin',A,['admin']);
  assert.equal((await refusalOf(w.run(A,s=>policies.save(s,fakeAdmin,null,{name:'não',type:'row_filter',securable:'metastore:default',expression:'true'},null,'not-root-admin',ctx)))).status,404);
  const other={...owner,principal:{...owner.principal,workspaceId:'other'}};
  await w.run(A,s=>publishPolicy(s,{actor:owner.principal,requestId:ctx.requestId},{workspaceId:'other',policyId:'create-other',subject:{kind:'human',id:'admin'},resource:{kind:'dataset'},operations:['create','read','write'],allowedColumns:salesSchema.columns.map(c=>c.name)}));
  const asset=unwrap(await w.run(A,s=>w.catalog.createAsset(s,other,{kind:'dataset',name:'Outro',parent:null,classification:'internal'},'other-asset',ctx)));
  await w.run(A,s=>w.catalog.commitSnapshot(s,other,{commit:{dataset:asset.ref,expectedSnapshotId:null,newSnapshotId:'other-snapshot',metadataDigest:'sha256:'+'1'.repeat(64),runId:'r',attemptId:'a',fencingToken:1,idempotencyKey:'other-commit',validatedOutputDigest:'sha256:'+'2'.repeat(64)},schema:salesSchema,format:'iceberg',physicalBinding:{tenantId:A,workspaceId:'other',kind:'iceberg-binding',id:'other-binding',version:'v1'}},ctx));
  await w.run(A,s=>w.catalog.ensureDefaultNamespaces(s,'other',{principal:other.principal,requestId:ctx.requestId}));
  const retryBody={name:'Workspace retry',type:'row_filter',securable:'catalog:workspace',expression:'true'};
  await w.run(A,s=>policies.save(s,owner,null,retryBody,null,'same-key-two-workspaces',ctx));
  assert.equal((await refusalOf(w.run(A,s=>policies.save(s,other,null,retryBody,null,'same-key-two-workspaces',ctx)))).status,409);
  const oldVersion=await w.run(A,s=>currentPolicyVersion(s,'other',w.policyKey));
  await w.run(A,s=>policies.save(s,owner,null,{name:'Global',type:'row_filter',securable:'metastore:default',expression:'false'},null,'global-filter',ctx));
  assert.notEqual(await w.run(A,s=>currentPolicyVersion(s,'other',w.policyKey)),oldVersion);
  const global=unwrap(await w.run(A,s=>w.catalog.datasetAccess(s,other,asset.ref.id,ctx)));assert.equal(global.governance!.allows([int(1),str('BR'),dec('1.00'),str('secret')]),false);
  await w.run(A,s=>grantMembership(s,{actor:owner.principal,requestId:ctx.requestId},{workspaceId:WS,subjectId:'reader',subjectKind:'human',groups:[]}));
  const registry=createGovernedTagsService(policy),tag=await w.run(A,s=>registry.save(s,owner,{key:'global',allowedValues:['yes'],assignTo:[{kind:'human',id:'reader'}]},null,'global-tag',ctx));
  assert.ok((await w.run(A,s=>registry.list(s,reader,ctx))).items.some(t=>t.id===tag.id));
  assert.equal((await w.run(B,s=>registry.list(s,human('reader',B),ctx))).items.length,0);
 }finally{await w.close();}
});
