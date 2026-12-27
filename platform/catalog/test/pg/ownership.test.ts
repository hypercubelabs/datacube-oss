import test from 'node:test';
import assert from 'node:assert/strict';
import { backfillOwnerReads } from '../../../installation/src/owner-reads.ts';
import { grantMembership } from '@datacube/identity';
import { createObjectMetadataService,ensureOwnerRead } from '@datacube/policy';
import { createGovernedTagsService,createDataPoliciesService,catalogMetadataTarget,unwrap } from '../../src/index.ts';
import { A,WS,buildWorld,ctx,human,refusalOf,salesSchema } from './world.ts';

test('S3 owner: transfer to group, refusal without MANAGE, old grant and future columns',async()=>{
 const w=await buildWorld(),owner=human('admin',A,['admins']),member=human('reader',A,['owners']),name={catalog:'workspace',schema:'default',table:'ownership'};
 try{
  assert.deepEqual(await w.run(A,s=>backfillOwnerReads(s)),[]);
  await w.run(A,s=>grantMembership(s,{actor:owner.principal,requestId:ctx.requestId},{workspaceId:WS,subjectId:'reader',subjectKind:'human',groups:['owners']}));
  const asset=await w.asset(A,'dataset','Propriedade');await w.commit(A,asset.ref.id,{expected:null,next:'own1'});
  await w.run(A,async s=>{await w.catalog.ensureDefaultNamespaces(s,WS,{principal:owner.principal,requestId:ctx.requestId});await w.catalog.registerTable(s,WS,{...name,datasetId:asset.ref.id,createdBy:'admin',now:w.clock.current});});
  await w.rule(A,{policyId:'reader-data',subject:{kind:'human',id:'reader'},resource:{kind:'dataset',id:asset.ref.id},operations:['read','write'],allowedColumns:salesSchema.columns.map(c=>c.name)});
  // As in Datacube Catalog, open the table by name also asks USE CATALOG and USE SCHEMA.
  for(const [kind,id,op] of [['catalog','workspace','use_catalog'],['schema','workspace.default','use_schema']])await w.rule(A,{policyId:'reader-'+kind,subject:{kind:'human',id:'reader'},resource:{kind:kind!,id:id!},operations:[op!]});
  assert.equal((await refusalOf(w.run(A,s=>w.catalog.updateTableMetadata(s,member,name,{owner:'reader'},1,'not-manage',ctx)))).status,403);
  assert.equal((await refusalOf(w.run(A,s=>w.catalog.updateTableMetadata(s,owner,name,{owner:'missing'},1,'invalid-owner',ctx)))).status,400);
  await w.run(A,s=>ensureOwnerRead(s,{actor:owner.principal,requestId:ctx.requestId},{workspaceId:WS,datasetId:asset.ref.id,subject:{kind:'human',id:'admin'},columns:['id']}));
  const ready=Promise.withResolvers<void>(),release=Promise.withResolvers<void>(),attempted=Promise.withResolvers<void>();
  const moving=w.run(A,async s=>{const result=unwrap(await w.catalog.updateTableMetadata(s,owner,name,{owner:{kind:'group',id:'owners'}},1,'group-owner',ctx));ready.resolve();await release.promise;return result;});moving.catch(ready.reject);
  await ready.promise;
  const stale=w.run(A,s=>{const observed=new Proxy(s,{get(target,property){if(property==='query')return(sql:string,values?:unknown[])=>{if(sql.includes('pg_advisory_xact_lock')&&String(values?.[0]).endsWith('metastore'))attempted.resolve();return target.query(sql,values);};return Reflect.get(target,property);}});return ensureOwnerRead(observed,{actor:owner.principal,requestId:ctx.requestId},{workspaceId:WS,datasetId:asset.ref.id,subject:{kind:'human',id:'admin'},columns:['id','secret']});});stale.catch(attempted.reject);
  try{await attempted.promise;}finally{release.resolve();}
  const changed=await moving;assert.equal(await stale,'revoked');assert.equal(changed.ownerSubjectId,'owners');assert.equal(changed.metadataRevision,2);
  assert.equal(unwrap(await w.run(A,s=>w.catalog.getTable(s,member,name,ctx))).ownerSubjectId,'owners');
  const tags=createObjectMetadataService({versionKey:w.policyKey},catalogMetadataTarget);await w.run(A,s=>tags.put(s,member,'tags','dataset',asset.ref.id,{tags:[{key:'group_owned'}]},1,'group-tag',ctx));
  assert.equal((await refusalOf(w.run(A,s=>tags.put(s,owner,'tags','dataset',asset.ref.id,{tags:[]},2,'former-owner',ctx)))).status,404);
  assert.equal(await w.run(A,s=>ensureOwnerRead(s,{actor:owner.principal,requestId:ctx.requestId},{workspaceId:WS,datasetId:asset.ref.id,subject:{kind:'human',id:'admin'},columns:['id']})),'revoked');
  const evolved={schemaVersion:'v2',columns:[...salesSchema.columns,{name:'extra',type:'string' as const,nullable:true}]};
  await w.commit(A,asset.ref.id,{expected:'own1',next:'own2',schema:evolved});
  assert.ok(unwrap(await w.run(A,s=>w.catalog.getTable(s,member,name,ctx))).columns.some(c=>c.name==='extra'));
  const operator=human('operator');await w.rule(A,{policyId:'operator-load',subject:{kind:'human',id:'operator'},resource:{kind:'dataset'},operations:['create','read','write'],allowedColumns:evolved.columns.map(c=>c.name)});
  const replacement=unwrap(await w.run(A,s=>w.catalog.createAsset(s,operator,{kind:'dataset',name:'Nova versão física',classification:'internal',parent:null},'replacement-create',ctx)));
  await w.commit(A,replacement.ref.id,{expected:null,next:'replacement1',schema:evolved});
  await w.run(A,s=>grantMembership(s,{actor:owner.principal,requestId:ctx.requestId},{workspaceId:'default',subjectId:'admin',subjectKind:'human',groups:['admin']}));
  await w.run(A,s=>grantMembership(s,{actor:owner.principal,requestId:ctx.requestId},{workspaceId:WS,subjectId:'operator',subjectKind:'human',groups:[]}));
  await w.run(A,s=>createGovernedTagsService({versionKey:w.policyKey}).save(s,owner,{key:'classification',allowedValues:['private','public'],assignTo:[{kind:'human',id:'operator'}]},null,'classification',ctx));
  await w.run(A,s=>tags.put(s,owner,'tags','catalog','workspace',{tags:[{key:'classification',value:'private'}]},1,'catalog-classification',ctx));
  await w.run(A,s=>tags.put(s,operator,'tags','dataset',replacement.ref.id,{tags:[{key:'classification',value:'public'}]},1,'temporary-classification',ctx));
  const policyService=createDataPoliciesService({policy:{versionKey:w.policyKey}});
  const oldFilter=await w.run(A,s=>policyService.save(s,member,null,{name:'Filtro preservado',type:'row_filter',securable:'dataset:'+asset.ref.id,when:"has_tag_value('classification','private')",expression:'false',toPrincipals:['operator']},null,'old-filter',ctx));
  await w.run(A,s=>w.catalog.moveTable(s,WS,asset.ref.id,replacement.ref.id,{actor:operator.principal,requestId:ctx.requestId}));
  assert.equal(unwrap(await w.run(A,s=>w.catalog.getTable(s,member,name,ctx))).ownerSubjectId,'owners');
  const replaced=unwrap(await w.run(A,s=>w.catalog.datasetAccess(s,operator,replacement.ref.id,ctx)));assert.equal(replaced.governance!.allows([]),false);
  assert.equal((await w.run(A,s=>s.query("SELECT owner_kind FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3",[A,WS,replacement.ref.id]))).rows[0]!.owner_kind,'group');
  const actualTags=await w.run(A,s=>tags.get(s,member,'tags','dataset',replacement.ref.id,{tags:[]},ctx));assert.deepEqual(actualTags.tags,[{key:'group_owned'}]);
  const currentPolicies=await w.run(A,s=>policyService.list(s,member,'dataset:'+replacement.ref.id,false,undefined,ctx));
  await w.run(A,s=>policyService.remove(s,member,oldFilter.id,oldFilter.revision,'remove-old-filter',ctx));
  for(const filter of currentPolicies.items)await w.run(A,s=>policyService.remove(s,member,filter.id,filter.revision,'remove-new-filter-'+filter.id,ctx));
  unwrap(await w.run(A,s=>w.catalog.datasetAccess(s,operator,asset.ref.id,ctx)));
  const inherited=await w.run(A,s=>policyService.save(s,owner,null,{name:'Herdado',type:'row_filter',securable:'schema:workspace.default',expression:'false',toPrincipals:['operator']},null,'inherited-history',ctx));
  assert.equal((await refusalOf(w.run(A,s=>w.catalog.datasetAccess(s,operator,asset.ref.id,ctx)))).status,403);
  for(const [kind,id] of [['catalog','workspace'],['schema','workspace.default']])await w.rule(A,{policyId:'namespace-'+kind,subject:{kind:'human',id:'admin'},resource:{kind:kind!,id:id!},operations:['read','write']});
  const namespace=unwrap(await w.run(A,s=>w.catalog.updateCatalogMetadata(s,owner,'workspace',{owner:'owners'},1,'catalog-group',ctx)));assert.equal(namespace.ownerSubjectId,'owners');
  assert.equal(unwrap(await w.run(A,s=>w.catalog.getCatalogMetadata(s,member,'workspace',ctx))).ownerSubjectId,'owners');
  const current=unwrap(await w.run(A,s=>w.catalog.getTable(s,member,name,ctx)));await w.run(A,s=>w.catalog.dropTable(s,member,name,current.metadataRevision!,'group-drop',ctx));
  await w.run(A,s=>policyService.remove(s,owner,inherited.id,inherited.revision,'remove-inherited',ctx));
  assert.equal((await refusalOf(w.run(A,s=>w.catalog.datasetAccess(s,operator,asset.ref.id,ctx)))).status,403);
  await w.run(A,s=>grantMembership(s,{actor:owner.principal,requestId:ctx.requestId},{workspaceId:WS,subjectId:'other',subjectKind:'human',groups:['owners']}));
  const other=human('other',A,['owners']);assert.ok((await w.run(A,s=>w.catalog.listDroppedTables(s,other,{},ctx))).items.some(t=>t.dataset.id===replacement.ref.id));
  const restored=unwrap(await w.run(A,s=>w.catalog.restoreDroppedTable(s,other,replacement.ref.id,ctx)));assert.equal(restored.ownerSubjectId,'owners');
  unwrap(await w.run(A,s=>w.catalog.datasetAccess(s,other,asset.ref.id,ctx)));
 }finally{await w.close();}
});
