import test from 'node:test';
import assert from 'node:assert/strict';
import {describeWorkerError,semanticBackoffMs,semanticSandboxEmbedder} from '../../src/semantic-search.ts';
import {SEMANTIC_MODEL_DIGEST,SemanticEmbeddingError} from '../../../../platform/ai/tess/src/semantic-model.ts';
import {Refusal} from '../../../../platform/contracts-ts/src/index.ts';
import type {SandboxArgs,SandboxRunner} from '../../src/sandbox.ts';
import type {RuntimeProfile} from '../../src/profiles.ts';

const profile={digest:'sha256:'+'a'.repeat(64)} as RuntimeProfile;
const input={texts:['Fictional archive example'],purpose:'query' as const,modelDigest:SEMANTIC_MODEL_DIGEST};
const vector=Array.from({length:384},(_,n)=>n===0?1:0);
const value={vectors:[vector],modelDigest:SEMANTIC_MODEL_DIGEST,truncated:[false]};
test('semantic embeddings use the pinned closed protocol and shared 512 MiB budget',async()=>{
 let captured:SandboxArgs|undefined;
 const runner:SandboxRunner=async args=>{captured=args;return {outcome:'ok',value,exitCode:0,durationMs:1};};
 assert.deepEqual(await semanticSandboxEmbedder(runner,profile,'semantic-test').embed(input),value);
 assert.equal(captured?.memoryBytes,512*1024**2);assert.equal(captured?.timeoutMs,60000);
 assert.equal(captured?.job.source,'semantic-embedding-v1');assert.equal(captured?.job.entrypoint,'embed');
 assert.deepEqual(captured?.job.secrets,{});assert.equal(captured?.job.files,undefined);
 assert.deepEqual(captured?.job.parameters,input);
 await assert.rejects(semanticSandboxEmbedder(runner,profile,'semantic-test').embed({...input,modelDigest:'sha256:'+'b'.repeat(64)}),e=>e instanceof Refusal&&e.status===422);
});
test('mismatched models, dimensions and nonfinite vectors cannot cross the runtime port',async()=>{
 for(const malformed of [{...value,modelDigest:'wrong'},{...value,vectors:[[1]]},{...value,vectors:[vector.map(()=>Number.NaN)]},{...value,vectors:[vector.map(()=>0)]}]){
  const runner:SandboxRunner=async()=>({outcome:'ok',value:malformed,exitCode:0,durationMs:1});
  await assert.rejects(semanticSandboxEmbedder(runner,profile,'semantic-test').embed(input),e=>e instanceof Refusal&&e.status===422);
 }
 const timeout:SandboxRunner=async()=>({outcome:'timeout',exitCode:137,durationMs:60000});
 await assert.rejects(semanticSandboxEmbedder(timeout,profile,'semantic-test').embed(input),e=>e instanceof SemanticEmbeddingError&&e.code==='timeout');
});
test('worker errors log only code and class; messages only for product errors, with back-off',()=>{
 const pg=Object.assign(new Error('invalid input syntax for type integer: "segredo-da-linha" Key (email)=(ana@x.com) already exist'),{code:'22P02'});
 const out=describeWorkerError(pg);assert.equal(out.code,'22P02');assert.equal(out.name,'Error');assert(!JSON.stringify(out).includes('segredo')&&!JSON.stringify(out).includes('ana@'));
 assert.equal(describeWorkerError(new Error('private value')).message,undefined);
 assert.equal(describeWorkerError(new RangeError('external_reservation_invalid')).message,'external_reservation_invalid');
 assert.equal(describeWorkerError(new Refusal(503,'dependency_unavailable')).code,'dependency_unavailable');
 assert.deepEqual([0,1,2,3,10].map(semanticBackoffMs),[1000,2000,4000,8000,60000]);
});
