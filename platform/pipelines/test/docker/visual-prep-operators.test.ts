// DAT-281 (VDP-03/04): The SQL that Join, Combine and Code generate real wheel in the DuckDB 1.5.6 of the adapter, by Run all runner.
// You need Docker, the Python image fixed and the DuckDB wheel in adapters/engines/duckdb/libs (no network, read only).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {compileVisual,sampleSql,sampleSchema} from '../../src/visual-prep-model.ts';
import type {VisualDocument} from '../../src/visual-prep-model.ts';
import type {LogicalSchema} from '@datacube/contracts-ts';

const image='python@sha256:c00fc7b44d844b6da22861ec24af43968a5200eac4ec607b4725d585165d6b49';
const libs=resolve(import.meta.dirname,'../../../../adapters/engines/duckdb/libs');
const runner=readFileSync(new URL('../../src/visual-prep-runner.py',import.meta.url),'utf8');
const node=(id:string,type:string,config:Record<string,unknown>,name=id)=>({id,type,name,position:{x:0,y:0},config});
const edge=(source:string,target:string)=>({id:`${source}-${target}`,source,target});
const regions:LogicalSchema={schemaVersion:'v1',columns:[{name:'region',type:'string',nullable:false},{name:'manager',type:'string',nullable:false}]};
const fixture=[{region:' north ',manager:'Ana'},{region:'SOUTH',manager:'Bia'},{region:'West',manager:'Caio'}];
const sources=new Map([['s',{sql:sampleSql,schema:sampleSchema}],['r',{sql:'SELECT "region","manager" FROM "fx_regions"',schema:regions}]]);

/** Runs the output of the document by the actual runner; returns the saved lines or Python error. */
function execute(doc:VisualDocument):{rows?:unknown[][];error?:string}{
 const plan=compileVisual(doc,sources).find(p=>p.node.type==='output')!;
 const config={sql:plan.sql,schema:plan.schema,dataset:'result',sources:[{id:'fx_regions',schema:regions}]};
 const script=`import sys, json\nsys.path.insert(0,'/opt/libs')\nCONFIG=${JSON.stringify(JSON.stringify(config))}\ndef iter_dataset(name):\n assert name=='fx_regions'\n return ${JSON.stringify(fixture)}\ndef write_parquet(dataset,columns,rows):\n print('ROWS '+json.dumps([list(r) for r in rows],default=str))\n${runner}\ntry:\n main({}, {})\nexcept Exception as error:\n print('ERROR '+str(error))\n`;
 const run=spawnSync('docker',['run','--rm','-i','--network','none','--read-only','--memory','256m','-v',`${libs}:/opt/libs:ro`,image,'python','-I','-'],{input:script,encoding:'utf8',timeout:120000});
 assert.equal(run.status,0,run.stderr);
 const rows=/^ROWS (.*)$/m.exec(run.stdout),error=/^ERROR (.*)$/m.exec(run.stdout);
 return rows?{rows:JSON.parse(rows[1]!)}:{error:error?.[1]??run.stdout};
}
const out=(id='o')=>node(id,'output',{destination:'workspace.default.result'});

test('Real DuckDB: Join, Combine and Code give the expected result; Code does not read local file',{skip:!existsSync(libs)&&'roda do DuckDB ausente'},()=>{
 // Join left without Match case: ' north' home with North; SOUTH with South; East is left without pair.
 const join:VisualDocument={nodes:[node('s','source',{sample:'local-sample'}),node('r','source',{sample:'workspace.default.regions'}),node('f','filter',{column:'id',operator:'lt',value:4}),node('j','join',{joinType:'left',leftKeys:['region'],rightKeys:['region'],matchCase:false}),node('p','select',{columns:['id','region','manager']}),out()],
  edges:[edge('s','f'),edge('f','j'),edge('r','j'),edge('j','p'),edge('p','o')]};
 assert.deepEqual(execute(join).rows!.sort((a,b)=>Number(a[0])-Number(b[0])),[[1,'North','Ana'],[2,'South','Bia'],[3,'East',null]]);
 const exact=execute({...join,nodes:join.nodes.map(n=>n.id==='j'?{...n,config:{...n.config,joinType:'inner',matchCase:true}}:n)});
 assert.deepEqual(exact.rows,[],'with Match case, no name matches exactly');
 // Match by name with missing column: the lines of the second entry have null id.
 const combine:VisualDocument={nodes:[node('s','source',{sample:'local-sample'}),node('r','source',{sample:'workspace.default.regions'}),node('l','limit',{count:2}),node('k','select',{columns:['id','region']}),node('c','combine',{operation:'union',strategy:'all',byName:true,allowMissing:true}),node('p','select',{columns:['id','region','manager']}),out()],
  edges:[edge('s','l'),edge('l','k'),edge('k','c'),edge('r','c'),edge('c','p'),edge('p','o')]};
 assert.deepEqual(execute(combine).rows!.map(r=>JSON.stringify(r)).sort(),[[1,'North',null],[2,'South',null],[null,' north ','Ana'],[null,'SOUTH','Bia'],[null,'West','Caio']].map(r=>JSON.stringify(r)).sort());
 // Except by position, Distinct: the regions of the sample minus those that appear equal in the other (no, by spelling).
 const except:VisualDocument={nodes:[node('s','source',{sample:'local-sample'}),node('r','source',{sample:'workspace.default.regions'}),node('a','select',{columns:['region']}),node('b','select',{columns:['region']}),node('c','combine',{operation:'except',strategy:'distinct',byName:false,allowMissing:false}),node('t','sort',{column:'region',direction:'asc'}),out()],
  edges:[edge('s','a'),edge('r','b'),edge('a','c'),edge('b','c'),edge('c','t'),edge('t','o')]};
 assert.deepEqual(execute(except).rows!.map(r=>r[0]).sort(),['East','North','South']);
 // Code: SELECT itself on the entry by the operator name, converted to the columns detected.
 const code=(sql:string,columns:unknown[]):VisualDocument=>({nodes:[node('s','source',{sample:'local-sample'},'Source'),node('k','sql',{sql,columns},'Code'),out()],edges:[edge('s','k'),edge('k','o')]});
 assert.deepEqual(execute(code('SELECT region, count(*) AS n, sum(amount) AS total FROM source WHERE active GROUP BY region ORDER BY region',[{name:'region',type:'string'},{name:'n',type:'integer'},{name:'total',type:'decimal',precision:18,scale:0}])).rows,[['East','2','120'],['North','2','80'],['South','2','160']].map(([r,n,t])=>[r,Number(n),t]));
 const blocked=execute(code("SELECT * FROM read_csv('/etc/passwd')",[{name:'x',type:'string'}]));
 assert.ok(blocked.error&&!blocked.rows,'local file rejected by DuckDB');
 const renamed=execute(code('SELECT region AS other FROM source',[{name:'region',type:'string'}]));
 assert.ok(renamed.error,'column detected missing execution failure, without saving');
});
