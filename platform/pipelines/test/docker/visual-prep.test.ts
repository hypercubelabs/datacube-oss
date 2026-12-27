import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {compileVisual} from '../../src/visual-prep-model.ts';
import type {VisualDocument} from '../../src/visual-prep-model.ts';
test('DuckDB 1.5.6 in real runtime: exact decimal until Parquet, filtro/select/rename/sort/limit/sum',()=>{
 const schema={schemaVersion:'v1',columns:[{name:'amount',type:'decimal' as const,precision:18,scale:2,nullable:false},{name:'group',type:'string' as const,nullable:false}]};
 const nodes=[['s','source',{sample:'workspace.default.example'}],['f','filter',{column:'amount',operator:'gt',value:1}],['r','rename',{from:'group',to:'category'}],['a','aggregate',{column:'amount',groupBy:['category'],operation:'sum',as:'total'}],['o','sort',{column:'total',direction:'desc'}],['l','limit',{count:1}],['p','select',{columns:['category','total']}],['out','output',{destination:'workspace.default.result'}]].map(([id,type,config])=>({id,type,name:id,position:{x:0,y:0},config})) as VisualDocument['nodes'];
 const doc={nodes,edges:nodes.slice(1).map((n,k)=>({id:'e'+k,source:nodes[k]!.id,target:n.id}))};
 const plan=compileVisual(doc,new Map([['s',{sql:'SELECT amount,"group" FROM "fixture"',schema}]])).at(-1)!;
 const config={sql:plan.sql,schema:plan.schema,dataset:'result',sources:[{id:'fixture',schema}]};
 const runner=readFileSync(new URL('../../src/visual-prep-runner.py',import.meta.url),'utf8');
 const script=`import sys, decimal\nsys.path[:0]=['/opt/python-data-dist','/repo/workers/python']\nfrom dcparquet import build\nCONFIG=${JSON.stringify(JSON.stringify(config))}\ndef iter_dataset(name):\n return [{'amount':decimal.Decimal('1.20'),'group':'A'},{'amount':decimal.Decimal('3.40'),'group':'A'},{'amount':decimal.Decimal('0.50'),'group':'B'}]\ndef write_parquet(dataset,columns,rows):\n rows=list(rows)\n assert dataset=='result'\n assert rows==[('A',decimal.Decimal('4.60'))], repr(rows)\n data=build(columns,rows)\n assert data[:4]==b'PAR1' and data[-4:]==b'PAR1'\n print('decimal exact; Parquet valid; bytes='+str(len(data)))\n${runner}\nassert main({}, {})=={'rowsWritten':1}\niter_dataset=lambda name:[{'amount':decimal.Decimal('9999999999999999.99'),'group':'A'},{'amount':decimal.Decimal('1.01'),'group':'A'}]\ntry:\n main({}, {})\n raise AssertionError('overflow accepted')\nexcept ValueError as error:\n assert 'precision or scale' in str(error), str(error)\nprint('overflow refused before Parquet')\n`;
 const result=spawnSync('docker',['run','--rm','-i','--name','dat199-data-proof','--memory','256m','--network','none','--entrypoint','python','ghcr.io/hypercubelabs/datacube-dispatcher:0.3.0','-'],{input:script,encoding:'utf8',timeout:60000});
 assert.equal(result.status,0,result.stderr);assert.match(result.stdout,/decimal exact; Parquet valid/);
});
