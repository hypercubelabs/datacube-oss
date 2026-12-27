import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeInsightsSql } from '@datacube/queries';
import { createRunsService } from '@datacube/runs';
const root={tenantId:'t',workspaceId:'w',kind:'dataset',id:'a',version:'current'};
const identity={principal:{tenantId:'t',workspaceId:'w',subjectId:'ana'},delegate:null} as any;
test('SQL insights: JOIN proven, UNION/subconsulta without false pair and ignored comment',()=>{
  assert.deepEqual(analyzeInsightsSql('SELECT a.id FROM "a" a JOIN "b" b ON a.id=b.id').joinPairs,[['a','b']]);
  assert.deepEqual(analyzeInsightsSql('SELECT * FROM "a" UNION ALL SELECT * FROM "b"').joinPairs,[]);
  assert.equal(analyzeInsightsSql('SELECT * FROM "a" UNION ALL SELECT * FROM "b"').joinsComplete,false);
  assert.deepEqual(analyzeInsightsSql('SELECT (SELECT max(id) FROM "b") FROM "a"').joinPairs,[]);
  assert.deepEqual(analyzeInsightsSql('SELECT * FROM "a" -- JOIN "secret"').references,['a']);
  assert.deepEqual(analyzeInsightsSql('SELECT * FROM "a" /* outer /* inner */ JOIN "b" ON true */').references,['a']);
  assert.deepEqual(analyzeInsightsSql('SELECT $$ FROM "b" $$ FROM "a"').references,['a']);
  assert.deepEqual(analyzeInsightsSql("SELECT E'it\\'s FROM \"b\"' FROM \"a\"").references,['a']);
});
test('insights: root refused before consulting facts',async()=>{
  const runs=createRunsService({policy:{versionKey:new Uint8Array(32)}});
  const result=await runs.datasetInsights({tenantId:'t',query:()=>{throw Error('do not consult');}} as any,identity,root,{dataset:async()=>null} as any,{requestId:'test'});assert.ok(!result.ok&&result.refusal.code==='not_found');
});
test('insights: exceeded budget does not return partial ranking',async()=>{
  const runs=createRunsService({policy:{versionKey:new Uint8Array(32)}});
  await assert.rejects(()=>runs.datasetInsights({tenantId:'t',query:async()=>({rows:Array(10001).fill({})})} as any,identity,root,{dataset:async()=>({name:'a'})} as any,{requestId:'test'}),(e:any)=>e.code==='quota_exceeded');
});
