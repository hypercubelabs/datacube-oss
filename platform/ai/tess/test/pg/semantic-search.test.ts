import test from 'node:test';
import assert from 'node:assert/strict';
import type {ResolvedIdentity} from '@datacube/identity';
import {publishPolicy} from '@datacube/policy';
import {digest} from '@datacube/contracts-ts';
import {createSemanticService,processSemanticWork} from '../../src/index.ts';
import type {SemanticChunk,SemanticSourcePort} from '../../src/index.ts';
import {A,B,WS1,buildWorld,installer} from '../../../../api/test/pg/world.ts';

test('semantic index publication, ACL revalidation, idempotency and tenant isolation',async()=>{
 const w=await buildWorld();try{
  const identity:ResolvedIdentity={principal:{tenantId:A,workspaceId:WS1,subjectId:'ana',subjectKind:'human',groups:[],purpose:'interactive',sessionExpiresAt:new Date(Date.now()+3600000).toISOString()},delegate:null,token:{jti:null,sid:null,fingerprint:'f'.repeat(64),expiresAt:0}};
  await w.app.withTenant(A,s=>publishPolicy(s,{actor:installer(A),requestId:'semantic'},{policyId:'semantic-create',workspaceId:WS1,subject:{kind:'human',id:'ana'},resource:{kind:'semantic-index'},operations:['create']}));
  const origin={tenantId:A,workspaceId:WS1,kind:'object',id:'item:one',version:'r1'},src={kind:'object' as const,objectId:'item:one',properties:['description']};
  const chunk:SemanticChunk={key:digest('fixture'),origin,title:'Fictional item',text:'Inventário histórico',location:{property:'description'},classification:'restricted',digest:digest('fixture text'),provenance:{source:src,objectId:'item:one',part:0}};let visible=true,changed=false;
  const source:SemanticSourcePort={async expand(){return [chunk];},async revalidate(){return visible?(changed?{...chunk,text:'Alterado',digest:digest('changed')}:chunk):null;}};
  const modelDigest=digest('fixture-model'),options={source,policy:{versionKey:w.cursorKey},cursorKey:w.cursorKey,modelDigest},service=createSemanticService(options),ctx={requestId:'semantic-test'};
  const body={name:'Synthetic',sources:[src]},create=()=>w.app.withTenant(A,s=>service.createIndex(s,identity,body,'semantic-create-1',ctx));const first=await create();assert.equal(first.state,'queued');assert.equal((await create()).ref.id,first.ref.id);
  const vector=Array.from({length:384},(_,i)=>i===0?1:0),embedder={async embed(input:{texts:string[];modelDigest:string}){return {vectors:input.texts.map(()=>vector),modelDigest:input.modelDigest,truncated:input.texts.map(()=>false)};}};
  const worker={db:w.app,tenantId:A,subject:'worker',identityFor:async()=>identity,source,embedder,policy:options.policy,cursorKey:w.cursorKey,modelDigest};assert.equal(await processSemanticWork(worker),true);
  const ready=await w.app.withTenant(A,s=>service.getIndex(s,identity,first.ref.id,ctx));assert.equal(ready.state,'ready');
  const rebuilding=await w.app.withTenant(A,s=>service.rebuild(s,identity,first.ref.id,1,'semantic-rebuild-1',ctx));assert.equal(rebuilding.state,'queued');
  let signal!:()=>void,release!:()=>void;const started=new Promise<void>(resolve=>signal=resolve),gate=new Promise<void>(resolve=>release=resolve);
  const delayed={async embed(input:{texts:string[];modelDigest:string}){signal();await gate;return embedder.embed(input);}};
  const stale=processSemanticWork({...worker,embedder:delayed});await started;
  await w.app.withTenant(A,s=>s.query(`UPDATE tess.semantic_indexes SET lease_until=clock_timestamp()-interval '1 second' WHERE tenant_id=$1 AND index_id=$2`,[A,first.ref.id]));
  assert.equal(await processSemanticWork(worker),true);release();assert.equal(await stale,true);
  const head=await w.app.withTenant(A,s=>service.getIndex(s,identity,first.ref.id,ctx));assert.equal(head.generation,2);
  const query=await w.app.withTenant(A,s=>service.createSearch(s,identity,{query:'acervo',indexIds:[first.ref.id]},'semantic-query-1',ctx));assert.equal(query.state,'queued');assert.equal(await processSemanticWork(worker),true);
  const result=await w.app.withTenant(A,s=>service.getSearch(s,identity,query.id,ctx));assert.equal(result.results.length,1);assert.equal(result.results[0]?.text,chunk.text);
  const reread=await w.app.withTenant(A,s=>service.readChunk(s,identity,result.results[0]!.source.resource,ctx));assert.deepEqual(reread.source,result.results[0]!.source);
  const cancelPending=await w.app.withTenant(A,s=>service.createSearch(s,identity,{query:'cancelar',indexIds:[first.ref.id]},'semantic-cancel-create',ctx));
  await assert.rejects(w.app.withTenant(A,s=>service.cancel(s,identity,cancelPending.id,'2000-01-01T00:00:00.000Z','semantic-cancel-old',ctx)),(error:unknown)=>error instanceof Error&&'status' in error&&error.status===409);
  const cancelled=await w.app.withTenant(A,s=>service.cancel(s,identity,cancelPending.id,cancelPending.updatedAt,'semantic-cancel-ok',ctx));assert.equal(cancelled.state,'canceled');
  const replayCancel=await w.app.withTenant(A,s=>service.cancel(s,identity,cancelPending.id,cancelPending.updatedAt,'semantic-cancel-ok',ctx));assert.equal(replayCancel.state,'canceled');
  visible=false;assert.deepEqual((await w.app.withTenant(A,s=>service.getSearch(s,identity,query.id,ctx))).results,[]);await assert.rejects(w.app.withTenant(A,s=>service.readChunk(s,identity,result.results[0]!.source.resource,ctx)));
  visible=true;changed=true;const staleSource=await w.app.withTenant(A,s=>service.getSearch(s,identity,query.id,ctx));assert.equal(staleSource.state,'failed');assert.equal(staleSource.error,'stale');assert.deepEqual(staleSource.results,[]);
  changed=false;const rebuilt=await w.app.withTenant(A,s=>service.rebuild(s,identity,first.ref.id,2,'semantic-rebuild-2',ctx));assert.equal(rebuilt.state,'queued');const staleGeneration=await w.app.withTenant(A,s=>service.getSearch(s,identity,query.id,ctx));assert.equal(staleGeneration.state,'failed');assert.equal(staleGeneration.error,'stale');
  // Exclusion: old revision refusal, the right erases line and vectors, the replica with the same key is inert.
  const head2=await w.app.withTenant(A,s=>service.getIndex(s,identity,first.ref.id,ctx));
  await assert.rejects(w.app.withTenant(A,s=>service.removeIndex(s,identity,first.ref.id,head2.revision+1,'semantic-delete-old',ctx)),(e:unknown)=>e instanceof Error&&'status' in e&&e.status===409);
  await w.app.withTenant(A,s=>service.removeIndex(s,identity,first.ref.id,head2.revision,'semantic-delete-ok',ctx));
  await w.app.withTenant(A,s=>service.removeIndex(s,identity,first.ref.id,head2.revision,'semantic-delete-ok',ctx));
  for(const table of ['semantic_indexes','semantic_chunks'])assert.equal((await w.app.withTenant(A,s=>s.query(`SELECT 1 FROM tess.${table} WHERE index_id=$1`,[first.ref.id]))).rowCount,0);
  await assert.rejects(w.app.withTenant(A,s=>service.getIndex(s,identity,first.ref.id,ctx)),(e:unknown)=>e instanceof Error&&'status' in e&&e.status===404);
  for(const table of ['semantic_indexes','semantic_chunks','semantic_searches'])assert.equal((await w.app.withTenant(B,s=>s.query(`SELECT * FROM tess.${table}`))).rowCount,0);
 }finally{await w.close();}
});
