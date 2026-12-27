import test from 'node:test';
import assert from 'node:assert/strict';
import {metricParameterBindings,validateMetricParameters} from '../../src/metric-parameters.ts';
import {parseMetricViewYaml,metricViewYaml} from '../../src/metric-yaml.ts';
import {findTableReferences,tokenize} from '../../src/sqlnames.ts';

const base={version:'1.1' as const,source:'workspace.default.orders',dimensions:[],measures:[{name:'total',expr:'SUM(amount)'}]};
test('parameters use typed constants, default values, nome/position and lossless integers',()=>{
 const definition={...base,parameters:[{name:'count',data_type:'bigint',default:'9007199254740993'},{name:'discount',data_type:'double',default:0.15},{name:'label',data_type:'string',default:"x'); SELECT 1; --"}]};
 const parsed=parseMetricViewYaml(metricViewYaml(definition)).definition;assert.deepEqual(parsed,definition);
 assert.equal(metricParameterBindings(parsed).get('count'),"CAST('9007199254740993' AS BIGINT)");
 assert.equal(metricParameterBindings(parsed).get('label'),"CAST('x''); SELECT 1; --' AS VARCHAR)");
 assert.equal(metricParameterBindings(parsed,tokenize('discount => -0.25')).get('discount'),"CAST('-0.25' AS DOUBLE)");
 assert.equal(metricParameterBindings(parsed,tokenize('discount => -1e-3')).get('discount'),"CAST('-1e-3' AS DOUBLE)");
 assert.equal(metricParameterBindings(parsed,tokenize('42')).get('count'),"CAST('42' AS BIGINT)");
 const sql='SELECT MEASURE(total) FROM workspace.default.orders_metrics(discount => 0.2)';
 assert.equal(findTableReferences(sql).length,0);const reference=findTableReferences(sql,{includeTableFunctions:true})[0]!;
 assert.deepEqual(reference.parts,['workspace','default','orders_metrics']);assert.equal(sql.slice(reference.call!.start,reference.call!.end),'(discount => 0.2)');
});
test('contract refuses free references, argument desconhecido/duplicado, invalid types and loss of accuracy',()=>{
 const definition={...base,parameters:[{name:'discount',data_type:'double',default:0.15}]};
 for(const input of ['discount => source.amount','discount => (SELECT 1)','unknown => 1','discount => 1, discount => 2','1, 2'])assert.throws(()=>metricParameterBindings(definition,tokenize(input)));
 for(const parameters of [[{name:'discount',data_type:'double',default:0},{name:'required',data_type:'int'}],[{name:'total',data_type:'int'}],[{name:'value',data_type:'int',default:2147483648}],[{name:'value',data_type:'bigint',default:9007199254740992}],[{name:'value',data_type:'date',default:'2025-02-30'}],[{name:'value',data_type:'VARCHAR); DROP TABLE x'}]])assert.throws(()=>validateMetricParameters({...base,parameters}));
 assert.throws(()=>metricParameterBindings({...base,parameters:[{name:'required',data_type:'int'}]}));
 assert.throws(()=>validateMetricParameters({...base,version:'0.1',parameters:[]}));
});
