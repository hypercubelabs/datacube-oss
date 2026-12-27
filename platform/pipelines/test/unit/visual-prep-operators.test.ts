// DAT-281 (VDP-03/04): Join, Combine and Code compile for closed SQL; which does not fit is refused before running.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Refusal} from '@datacube/contracts-ts';
import {compileVisual,validateVisual,sampleSql,sampleSchema,codeAlias,codeBody} from '../../src/visual-prep-model.ts';
import type {VisualDocument} from '../../src/visual-prep-model.ts';
const node=(id:string,type:string,config:Record<string,unknown>,name=id)=>({id,type,name,position:{x:0,y:0},config});
const edge=(source:string,target:string)=>({id:`${source}-${target}`,source,target});
const sources=new Map([['a',{sql:sampleSql,schema:sampleSchema}],['b',{sql:sampleSql,schema:sampleSchema}]]);
const refused=(field:string)=>(e:unknown)=>e instanceof Refusal&&e.details.some(d=>d.field===field);

test('Join: two entries, key per pair, right_ in the name repeated and null on the external side',()=>{
 const doc:VisualDocument={nodes:[node('a','source',{sample:'local-sample'}),node('b','source',{sample:'local-sample'}),node('j','join',{joinType:'left',leftKeys:['region'],rightKeys:['region'],matchCase:false})],edges:[edge('a','j'),edge('b','j')]};
 const plan=compileVisual(doc,sources).at(-1)!;
 assert.deepEqual(plan.schema.columns.map(c=>c.name),['id','region','category','amount','active','right_id','right_region','right_category','right_amount','right_active']);
 assert.equal(plan.schema.columns.find(c=>c.name==='right_id')!.nullable,true,'left join: right side may miss');
 assert.equal(plan.schema.columns.find(c=>c.name==='id')!.nullable,false);
 assert.match(plan.sql,/LEFT JOIN/);assert.match(plan.sql,/lower\(trim\(l\."region"\)\) = lower\(trim\(r\."region"\)\)/,'no Match case, text ignores capitals and spaces');
 const exact=compileVisual({...doc,nodes:doc.nodes.map(n=>n.id==='j'?{...n,config:{...n.config,joinType:'full',matchCase:true}}:n)},sources).at(-1)!;
 assert.match(exact.sql,/FULL OUTER JOIN/);assert.match(exact.sql,/l\."region" = r\."region"/);assert.ok(exact.schema.columns.every(c=>c.nullable));
 // Different types in key, nonexistent column, different number keys and third entry are refused.
 assert.throws(()=>compileVisual({...doc,nodes:doc.nodes.map(n=>n.id==='j'?{...n,config:{...n.config,rightKeys:['amount']}}:n)},sources),refused('join'));
 assert.throws(()=>compileVisual({...doc,nodes:doc.nodes.map(n=>n.id==='j'?{...n,config:{...n.config,rightKeys:['missing']}}:n)},sources),refused('join'));
 assert.throws(()=>validateVisual({...doc,nodes:doc.nodes.map(n=>n.id==='j'?{...n,config:{...n.config,rightKeys:['region','id']}}:n)}),refused('join'));
 assert.throws(()=>validateVisual({...doc,nodes:[...doc.nodes,node('c','source',{sample:'local-sample'})],edges:[...doc.edges,edge('c','j')]}),refused('inputs'));
 assert.throws(()=>validateVisual({...doc,edges:[edge('a','j')]},true),refused('inputs'),'Join completo exige duas entradas');
 validateVisual({...doc,edges:[edge('a','j')]});
});

test('Combine: Union/Intersect/Except, Distinct/All, by position or by name with missing columns',()=>{
 const base=[node('a','source',{sample:'local-sample'}),node('b','source',{sample:'local-sample'}),node('s','select',{columns:['id','region']})];
 const doc=(config:Record<string,unknown>,edges=[edge('a','s'),edge('s','c'),edge('b','c')]):VisualDocument=>({nodes:[...base.filter(n=>n.id!=='s'||edges.some(e=>e.target==='s')),node('c','combine',config)],edges});
 const all={operation:'union',strategy:'all',byName:true,allowMissing:true};
 const named=compileVisual(doc(all),sources).at(-1)!;
 assert.deepEqual(named.schema.columns.map(c=>[c.name,c.nullable]),[['id',false],['region',false],['category',true],['amount',true],['active',true]]);
 assert.match(named.sql,/UNION ALL/);assert.match(named.sql,/CAST\(NULL AS VARCHAR\) AS "category"/);
 assert.throws(()=>compileVisual(doc({...all,allowMissing:false}),sources),refused('combine'));
 assert.throws(()=>compileVisual(doc({operation:'union',strategy:'distinct',byName:false,allowMissing:false}),sources),refused('combine'),'por posição: mesmo número de colunas');
 const positional=compileVisual(doc({operation:'except',strategy:'distinct',byName:false,allowMissing:false},[edge('a','c'),edge('b','c')]),sources).at(-1)!;
 assert.match(positional.sql,/ EXCEPT SELECT/);assert.doesNotMatch(positional.sql,/EXCEPT ALL/);
 assert.match(compileVisual(doc({operation:'intersect',strategy:'all',byName:false,allowMissing:false},[edge('a','c'),edge('b','c')]),sources).at(-1)!.sql,/INTERSECT ALL/);
 assert.throws(()=>validateVisual(doc({operation:'intersect',strategy:'all',byName:true,allowMissing:false})),refused('combine'),'por nome só no Union');
 assert.throws(()=>validateVisual(doc(all,[edge('a','c')]),true),refused('inputs'),'Combine completo exige duas entradas');
});

test('Code: SELECT itself on the entries by name; detected columns are valid for those who come after',()=>{
 assert.equal(codeAlias('Aggregate 2'),'aggregate_2');assert.equal(codeAlias('  Fonte do Acervo '),'fonte_do_acervo');assert.equal(codeAlias('2024'),'');
 const code=(config:Record<string,unknown>):VisualDocument=>({nodes:[node('a','source',{sample:'local-sample'},'Source'),node('k','sql',config,'Code'),node('o','output',{destination:'workspace.default.code_out'},'Output')],edges:[edge('a','k'),edge('k','o')]});
 const sql='SELECT region, sum(amount) AS total FROM source GROUP BY region;';
 // No columns: Code's own Preview works; Output, which reads from it, asks for Preview first.
 const own=compileVisual(code({sql}),new Map([['a',{sql:sampleSql,schema:sampleSchema}]]),['k'])[0]!;
 assert.equal(own.unresolved,true);assert.match(own.sql,/^WITH "source" AS \(/);assert.doesNotMatch(own.sql,/;/);
 assert.throws(()=>compileVisual(code({sql}),new Map([['a',{sql:sampleSql,schema:sampleSchema}]])),refused('code.columns'));
 const done=compileVisual(code({sql,columns:[{name:'region',type:'string'},{name:'total',type:'decimal',precision:18,scale:0}]}),new Map([['a',{sql:sampleSql,schema:sampleSchema}]]));
 assert.deepEqual(done.at(-1)!.schema.columns.map(c=>c.name),['region','total']);
 assert.match(done[1]!.sql,/CAST\("total" AS DECIMAL\(18,0\)\) AS "total"/);assert.equal(done[1]!.rawSql,own.sql);
 // Just a SELECT, just the entrances, nothing open.
 for(const bad of ['DELETE FROM source','SELECT 1; SELECT 2','SELECT * FROM workspace.default.secret','SELECT * FROM "ds-other"','SELECT * FROM source WHERE x = \'open','SELECT (1','SELECT 1) AS x, (SELECT 2','SELECT 1 /* open'])
  assert.throws(()=>codeBody(bad,['source']),refused('code.sql'),bad);
 assert.equal(codeBody('WITH t AS (SELECT * FROM source) SELECT * FROM t -- fim\n;;',['source']),'WITH t AS (SELECT * FROM source) SELECT * FROM t -- fim');
 assert.equal(codeBody('SELECT count(*) FROM read_csv(\'x\')',['source']),'SELECT count(*) FROM read_csv(\'x\')','table function stays for DuckDB, which runs without external access');
 // Two entries with the same name cannot be distinguished.
 const twin:VisualDocument={nodes:[node('a','source',{sample:'local-sample'},'Source'),node('b','source',{sample:'local-sample'},'Source'),node('k','sql',{sql:'SELECT * FROM source'})],edges:[edge('a','k'),edge('b','k')]};
 assert.throws(()=>compileVisual(twin,sources),refused('code.inputs'));
 // Type that Code does not publish and text above the limit stops in the contract.
 assert.throws(()=>validateVisual(code({sql,columns:[{name:'x',type:'geometry'}]})),(e:unknown)=>e instanceof Refusal&&e.status===400);
 assert.throws(()=>validateVisual(code({sql:'x'.repeat(8001)})),(e:unknown)=>e instanceof Refusal&&e.status===400);
 assert.throws(()=>validateVisual(code({sql,columns:[{name:'x',type:'decimal',precision:4,scale:9}]})),refused('code'));
});
