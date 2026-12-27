import test from 'node:test';
import assert from 'node:assert/strict';
import {publishPolicy} from '@datacube/policy';
import {createSemanticSource,processSemanticWork,SEMANTIC_MODEL_DIGEST} from '@datacube/ai-tess';
import type {ResolvedIdentity} from '@datacube/identity';
import {A,WS1,buildWorld,installer} from './world.ts';

test('HTTP semantic search: document authorization, jobs, CAS and private receipts',async()=>{
 const w=await buildWorld();try{
  const ctx={actor:installer(A),requestId:'semantic-http'};
  await w.app.withTenant(A,async s=>{for(const [policyId,kind,operations] of [['semantic-http-doc','knowledge-chunk',['create','read','write']],['semantic-http-index','semantic-index',['create']]] as const)await publishPolicy(s,ctx,{policyId,workspaceId:WS1,subject:{kind:'human',id:'ana'},resource:{kind},operations:[...operations]});});
  const ana=await w.token({sub:'ana',tenant:A,workspace:WS1}),bob=await w.token({sub:'bob',tenant:A,workspace:WS1});
  const headers={authorization:`Bearer ${ana}`,'content-type':'application/json'};
  const req=(method:'GET'|'POST'|'DELETE',url:string,body?:Record<string,unknown>,extra:Record<string,string>={})=>w.fastify.inject({method,url,headers:{...headers,...extra},...(body!==undefined?{payload:body}:{})});
  const doc=await req('POST','/v1/tess-documents',{id:'semantic-doc',title:'Acervo',text:'Inventário histórico fictício',classification:'internal'},{'idempotency-key':'http-document'});assert.equal(doc.statusCode,201,doc.body);
  const input={name:'Acervo',sources:[{kind:'document',documentId:'semantic-doc'}]},created=await req('POST','/v1/semantic-indexes',input,{'idempotency-key':'http-index'});assert.equal(created.statusCode,202,created.body);const idx=created.json().ref.id;assert.equal(created.headers.location,`/v1/semantic-indexes/${idx}`);
  const replay=await req('POST','/v1/semantic-indexes',input,{'idempotency-key':'http-index'});assert.equal(replay.json().ref.id,idx);
  const get=await req('GET',`/v1/semantic-indexes/${idx}`);assert.equal(get.statusCode,200,get.body);const list=await req('GET','/v1/semantic-indexes');assert.equal(list.statusCode,200,list.body);assert(list.json().items.some((x:{ref:{id:string}})=>x.ref.id===idx));
  const bad=await req('POST',`/v1/semantic-indexes/${idx}/rebuild`,{}, {'idempotency-key':'http-rebuild-bad','if-match':'"2"'});assert.equal(bad.statusCode,409,bad.body);
  const rebuild=await req('POST',`/v1/semantic-indexes/${idx}/rebuild`,{}, {'idempotency-key':'http-rebuild','if-match':'"1"'});assert.equal(rebuild.statusCode,202,rebuild.body);
  const identity:ResolvedIdentity={principal:{tenantId:A,workspaceId:WS1,subjectId:'ana',subjectKind:'human',groups:['analysts'],purpose:'interactive',sessionExpiresAt:new Date(Date.now()+3600000).toISOString()},delegate:null,token:{jti:null,sid:null,fingerprint:'f'.repeat(64),expiresAt:0}};
  const policy={versionKey:w.cursorKey},source=createSemanticSource({policy,ontology:w.ontology,cursorKey:w.cursorKey}),vector=Array.from({length:384},(_,i)=>i===0?1:0);
  const worker={db:w.app,tenantId:A,subject:'test-worker',identityFor:async()=>identity,source,policy,cursorKey:w.cursorKey,modelDigest:SEMANTIC_MODEL_DIGEST,embedder:{async embed(input:{texts:string[];modelDigest:string}){return {vectors:input.texts.map(()=>vector),modelDigest:input.modelDigest,truncated:input.texts.map(()=>false)};}}};
  assert.equal(await processSemanticWork(worker),true);
  const search=await req('POST','/v1/semantic-searches',{query:'acervo',indexIds:[idx]},{'idempotency-key':'http-search'});assert.equal(search.statusCode,202,search.body);const sid=search.json().id;assert.equal(search.headers.location,`/v1/semantic-searches/${sid}`);assert.equal(search.headers.etag,JSON.stringify(search.json().updatedAt));
  assert.equal(await processSemanticWork(worker),true);const result=await req('GET',`/v1/semantic-searches/${sid}`);assert.equal(result.statusCode,200,result.body);assert.equal(result.json().state,'succeeded');assert.equal(result.json().results[0]?.text,'Inventário histórico fictício');assert.equal(result.headers.etag,JSON.stringify(result.json().updatedAt));
  const other=await req('GET',`/v1/semantic-searches/${sid}`,undefined,{authorization:`Bearer ${bob}`});assert.equal(other.statusCode,404,other.body);assert(!other.body.includes('Inventário'));
  const pending=await req('POST','/v1/semantic-searches',{query:'cancelar',indexIds:[idx]},{'idempotency-key':'http-cancel-search'});assert.equal(pending.statusCode,202,pending.body);const cid=pending.json().id;
  const conflict=await req('POST',`/v1/semantic-searches/${cid}/cancel`,{}, {'idempotency-key':'http-cancel-old','if-match':'"2000-01-01T00:00:00.000Z"'});assert.equal(conflict.statusCode,409,conflict.body);
  const canceled=await req('POST',`/v1/semantic-searches/${cid}/cancel`,{}, {'idempotency-key':'http-cancel-ok','if-match':String(pending.headers.etag)});assert.equal(canceled.statusCode,200,canceled.body);assert.equal(canceled.json().state,'canceled');
  const repeat=await req('POST',`/v1/semantic-searches/${cid}/cancel`,{}, {'idempotency-key':'http-cancel-ok','if-match':String(pending.headers.etag)});assert.equal(repeat.statusCode,200,repeat.body);assert.equal(repeat.json().state,'canceled');
  const noSession=await w.fastify.inject({method:'GET',url:`/v1/semantic-searches/${sid}`});assert.equal(noSession.statusCode,401);
  const delBob=await req('DELETE',`/v1/semantic-indexes/${idx}`,{},{authorization:`Bearer ${bob}`,'idempotency-key':'http-delete-bob','if-match':'"1"'});assert.equal(delBob.statusCode,404,delBob.body);
  const delNoMatch=await req('DELETE',`/v1/semantic-indexes/${idx}`,{},{'idempotency-key':'http-delete-0'});assert.equal(delNoMatch.statusCode,400,delNoMatch.body);
  const delStale=await req('DELETE',`/v1/semantic-indexes/${idx}`,{},{'idempotency-key':'http-delete-1','if-match':'"99"'});assert.equal(delStale.statusCode,409,delStale.body);
  const cur=(await req('GET',`/v1/semantic-indexes/${idx}`)).json().revision;
  const del=await req('DELETE',`/v1/semantic-indexes/${idx}`,{},{'idempotency-key':'http-delete-2','if-match':`"${cur}"`});assert.equal(del.statusCode,204,del.body);
  assert.equal((await req('GET',`/v1/semantic-indexes/${idx}`)).statusCode,404);
 }finally{await w.close();}
});
