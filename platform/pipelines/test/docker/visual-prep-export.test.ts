// R4D (VDP): Export saves the .designer.ipynb of the reference and Import of the same file gives, in the DuckDB 1.5.6 of the adapter, the same result
// of the original preparation on each operator. Codes that return without columns pass through Preview (as the screen does on import).
// You need Docker, the Python image fixed and the DuckDB wheel in adapters/engines/duckdb/libs (no network, read only).
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import type {LogicalSchema,LogicalColumn} from '@datacube/contracts-ts';
import {compileVisual,sampleSql,sampleSchema,type VisualDocument} from '../../src/visual-prep-model.ts';
import {readDesignerNotebook} from '../../src/visual-prep.ts';
import {writeDatabricksDesigner} from '../../src/visual-prep-designer.ts';
import {datacubePrep} from '../fixtures/datacube-prep.ts';

const image='python@sha256:c00fc7b44d844b6da22861ec24af43968a5200eac4ec607b4725d585165d6b49';
const libs=resolve(import.meta.dirname,'../../../../adapters/engines/duckdb/libs');
const vendas:LogicalSchema={schemaVersion:'v1',columns:[{name:'id',type:'integer',nullable:false},{name:'cliente',type:'integer',nullable:false},{name:'cidade',type:'string',nullable:false},{name:'canal',type:'string',nullable:true},{name:'codigo',type:'string',nullable:false},{name:'qtd',type:'integer',nullable:false}]};
const clientes:LogicalSchema={schemaVersion:'v1',columns:[{name:'cliente_id',type:'integer',nullable:false},{name:'nome',type:'string',nullable:false}]};
const setup=`CREATE TABLE fx_vendas AS SELECT * FROM (VALUES (1,10,'RECIFE','web','AB-12',2),(2,10,'Natal',NULL,'CD-7\\\\%',1),(3,20,'RECIFE','we''b','EF-9',3),(4,30,'Natal','loja','GH-1',2),(5,20,'Olinda','it''s','IJ-2',1)) AS t(id,cliente,cidade,canal,codigo,qtd);
CREATE TABLE fx_clientes AS SELECT * FROM (VALUES (10,'Cliente A'),(20,'Cliente B')) AS t(cliente_id,nome);`;
const sources=new Map<string,{sql:string;schema:LogicalSchema}>([['s1',{sql:'SELECT * FROM fx_vendas',schema:vendas}],['s3',{sql:'SELECT * FROM fx_clientes',schema:clientes}],['s2',{sql:sampleSql,schema:sampleSchema}]]);
type Out={columns:string[];types:string[];rows:unknown[][]}|{error:string};

function duck(queries:Record<string,string>):Record<string,Out>{
 const script=`import sys, json\nsys.path.insert(0,'/opt/libs')\nimport duckdb\nc=duckdb.connect(config={'enable_external_access':False})\nc.execute(${JSON.stringify(setup)})\nout={}\nfor k,q in json.loads(${JSON.stringify(JSON.stringify(queries))}).items():\n try:\n  r=c.sql(q)\n  out[k]={'columns':r.columns,'types':[str(t) for t in r.types],'rows':[[v if v is None or isinstance(v,(int,float,bool)) else str(v) for v in row] for row in r.fetchall()]}\n except Exception as e: out[k]={'error':str(e)[:300]}\nprint('RESULT '+json.dumps(out))\n`;
 const run=spawnSync('docker',['run','--rm','-i','--network','none','--read-only','--memory','256m','-v',`${libs}:/opt/libs:ro`,image,'python','-I','-'],{input:script,encoding:'utf8',timeout:120000});
 assert.equal(run.status,0,run.stderr);
 return JSON.parse(/^RESULT (.*)$/m.exec(run.stdout)![1]!);
}
const logical=(t:string):Pick<LogicalColumn,'type'|'precision'|'scale'>=>{const d=/^DECIMAL\((\d+),(\d+)\)$/.exec(t);if(d)return {type:'decimal',precision:Number(d[1]),scale:Number(d[2])};return {type:/INT/.test(t)?'integer':/DOUBLE|FLOAT/.test(t)?'double':t==='BOOLEAN'?'boolean':t==='DATE'?'date':/TIMESTAMP/.test(t)?'timestamp':'string'} as Pick<LogicalColumn,'type'>;};
/** The Preview of each Code without columns that feeds another operator in the order of the graph (what the screen does after importing). */
function detect(doc:VisualDocument){
 for(const n of doc.nodes.filter(n=>n.type==='sql'&&!n.config.columns&&doc.edges.some(e=>e.source===n.id&&doc.nodes.find(x=>x.id===e.target)!.type!=='sql'))){
  const plan=compileVisual(doc,sources,[n.id])[0]!,p=duck({[n.id]:`SELECT * FROM (${plan.rawSql??plan.sql}) AS preview`})[n.id]!;
  assert.ok(!('error' in p),`${n.name}: ${JSON.stringify(p)}`);
  n.config.columns=p.columns.map((name,k)=>({name,...logical(p.types[k]!)}));
 }
}
const results=(doc:VisualDocument)=>{detect(doc);return duck(Object.fromEntries(compileVisual(doc,sources).map(p=>[p.node.id,p.sql])));};

test('Real DuckDB: the preparation exported in the format of the reference and imported back gives the same result on each operator',{skip:!existsSync(libs)&&'roda do DuckDB ausente'},()=>{
 const original=datacubePrep(),before=results(original);
 // Match by name takes the columns of the entries, compiled as on the server.
 const parents=original.edges.filter(e=>e.target==='cbn').map(e=>e.source),plans=compileVisual(original,sources,parents);
 const file=writeDatabricksDesigner({id:'recipe-1',name:'Vendas',document:original},new Map([['cbn',parents.map(id=>plans.find(p=>p.node.id===id)!.schema)]]));
 const back=readDesignerNotebook('Vendas.designer.ipynb',JSON.stringify(file)).document as VisualDocument,after=results(back);
 const ordered=new Set(['sd','sa','lim']);
 for(const n of original.nodes){
  const a=before[n.id]!,b=after[n.id]!;
  assert.ok(!('error' in a)&&!('error' in b),`${n.name}: ${JSON.stringify(a)} ${JSON.stringify(b)}`);
  if('error' in a||'error' in b)continue;
  const rows=(v:{rows:unknown[][]})=>ordered.has(n.id)?v.rows:[...v.rows].sort((x,y)=>JSON.stringify(x).localeCompare(JSON.stringify(y)));
  assert.deepEqual([b.columns,rows(b)],[a.columns,rows(a)],n.name);
  assert.ok(a.rows.length>0||['f3'].includes(n.id),`${n.name} without lines: the proof would say nothing`);
 }
 // Cases that change if SQL shape fails: null at the end of the crescent Sort, quotes in text and % with bar.
 const at=(id:string)=>after[id] as {rows:unknown[][]};
 assert.equal(at('sa').rows.at(-1)![3],null);
 assert.deepEqual(at('f3').rows.map(r=>r[0]),[3]);
 assert.deepEqual(at('out').rows.map(r=>r[0]).sort(),['Natal','RECIFE']);
});
