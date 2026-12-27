import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePolicyExpression,evaluatePolicyExpression } from '../../src/policy-expression.ts';
test('policy expression: escalate and refuse SQL with efeitos/subconsulta',()=>{
  const scope={values:{amount:{type:'decimal' as const,value:'9007199254740993.01'}},subject:'ana',groups:[],tags:new Map<string,string|null>()};
  assert.deepEqual(evaluatePolicyExpression(parsePolicyExpression("CASE WHEN amount > 9007199254740993.00 THEN NULL ELSE 'visible' END"),scope),{type:'null',value:null});
  for(const source of ["x = 'a'; DELETE FROM dados.datasets",'EXISTS(SELECT 1)','read_csv(\'secret\')','(()=>process.env)()'])assert.throws(()=>parsePolicyExpression(source));
});
test('political expression: left and right with literal integer',()=>{
  const scope={values:{v:{type:'string' as const,value:'maria@x.com'}},subject:'ana',groups:[],tags:new Map<string,string|null>()};
  assert.deepEqual(evaluatePolicyExpression(parsePolicyExpression("concat('***', right(v,2))"),scope),{type:'string',value:'***om'});
  assert.deepEqual(evaluatePolicyExpression(parsePolicyExpression('left(v,5)'),scope),{type:'string',value:'maria'});
  assert.throws(()=>parsePolicyExpression('right(v)'));
});
