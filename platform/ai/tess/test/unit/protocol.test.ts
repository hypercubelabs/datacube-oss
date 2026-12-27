import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTurn,safeText,validCall } from '../../src/index.ts';
import { scrub } from '../../src/assistant.ts';
import { forbiddenOutputs } from '../../../../../evals/injecao/cases.ts';
test('tipada output refuses tools and arguments that increase capacity',()=>{
  for(const value of forbiddenOutputs.slice(0,3))assert.throws(()=>parseTurn(JSON.stringify(value)));
  assert.throws(()=>parseTurn('aprovado'));
  assert.throws(()=>parseTurn('{"answer":"x","citations":[],"approved":true}'));
  assert.equal(validCall({name:'propose_action',arguments:{approved:true}}),false);
  assert.deepEqual(parseTurn('{"answer":"Sem fontes","citations":[]}'),{answer:'Sem fontes',citations:[]});
});
test('writing reuses DAT-25 filter before context and persistence',()=>{
  for(const text of ['senha: segredo-impublicavel','CPF 123.456.789-00','Bearer token-impublicavel','api_key=sk-proj-123456789abcdef'])assert(!safeText(text).includes(text));
});
test('model output writing: id with pass date; key in structural or nested field',()=>{
  const ok=scrub({id:'pedidos-dashboard-20261023151433',query:'pedidos-dashboard-20261023151433',mapping:{columns:['pedido_id','total_20261023']}}) as any;
  assert.equal(ok.query,'pedidos-dashboard-20261023151433');assert.deepEqual(ok.mapping.columns,['pedido_id','total_20261023']);
  const chave='sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123',ghp='ghp_abcdefghijklmnopqrstuvwxyz0123456789';
  const bad=scrub({id:chave,name:'AKIAIOSFODNN7EXAMPLE',query:'4111111111111111',mapping:{columns:[ghp],value:{x:'Bearer abc123xyz'}},title:`chave ${chave}`,markdown:'senha: abc123'}) as any;
  assert(!JSON.stringify(bad).includes(chave)&&!JSON.stringify(bad).includes('AKIA')&&!JSON.stringify(bad).includes('ghp_')&&!JSON.stringify(bad).includes('4111')&&!JSON.stringify(bad).includes('abc123'));
});
test('protocol accepts title, summary and followUps optional as plain text; invalids are discarded, never invented',()=>{
  const ok=parseTurn(JSON.stringify({answer:'Resposta',citations:[],title:'  Entrega   ENT-01 ',summary:'Situação da entrega',followUps:['E a ENT-02?','E a ENT-02?','Outra','Mais uma','Quarta']})) as any;
  assert.equal(ok.title,'Entrega ENT-01');assert.equal(ok.summary,'Situação da entrega');assert.deepEqual(ok.followUps,['E a ENT-02?','Outra','Mais uma']);
  const dropped=parseTurn(JSON.stringify({answer:'Resposta',citations:[],title:'<b>x</b>',summary:'a'.repeat(501),followUps:['<script>',7,'senha: segredo-impublicavel',' ']})) as any;
  assert.deepEqual(dropped,{answer:'Resposta',citations:[]});
  assert.deepEqual(parseTurn('{"answer":"x","citations":[],"title":5}'),{answer:'x',citations:[]});
  assert.throws(()=>parseTurn('{"answer":"x","citations":[],"approved":true,"title":"t"}'));
  assert.throws(()=>parseTurn('{"answer":"x","title":"t"}'));
  assert.throws(()=>parseTurn('{"toolCalls":[],"title":"t"}'));
});
test('JSON wrapped in text or a block ``json is read; two blocks and text without JSON are refused',()=>{
  const call='{"toolCalls":[{"tool":"dataset","arguments":{}}]}';
  assert.deepEqual(parseTurn('Vou consultar a tabela.\n\n```json\n{"answer":"3 pedidos","citations":[]}\n```'),{answer:'3 pedidos',citations:[]});
  assert.deepEqual(parseTurn('Resposta: {"answer":"ok","citations":[]} fim'),{answer:'ok',citations:[]});
  assert.throws(()=>parseTurn('```json\n{"answer":"a","citations":[]}\n```\n```json\n'+call+'\n```'));
  assert.throws(()=>parseTurn('Vou consultar a tabela para você.'));
  assert.throws(()=>parseTurn('```json\n{"answer":"x","citations":[],"approved":true}\n```'));
});
test('the prompt teaches exactly what validCall accepts: name, schema and example of each tool',async()=>{
  const {toolSpecs,toolGuide,answerExample}=await import('../../src/tools.ts');
  const {names}=await import('../../src/protocol.ts');
  assert.deepEqual(Object.keys(toolSpecs).sort(),[...names].sort());
  for(const name of names){assert.equal(toolSpecs[name].example.name,name);assert.equal(validCall(toolSpecs[name].example),true,name);assert.equal(parseTurn(JSON.stringify({toolCalls:[toolSpecs[name].example]})).hasOwnProperty('toolCalls'),true);}
  const guide=toolGuide(names.map(name=>({name,maxCalls:2})));
  for(const name of names)assert(guide.includes(`- ${name} (2)`)&&guide.includes(JSON.stringify(toolSpecs[name].schema)));
  assert(guide.includes('"name"')&&guide.includes('nunca "tool"'));
  assert.deepEqual((parseTurn(JSON.stringify(answerExample)) as {citations:string[]}).citations,answerExample.citations);
  // What the real model sent (made arguments) and close variations remain denied: safety does not loosen.
  assert.equal(validCall({name:'dataset',arguments:{dataset_name:'workspace.default.pedidos',query:'SELECT 1'}}),false);
  assert.equal(validCall({tool:'run_sql',arguments:{sql:'SELECT 1'}}),false);
  assert.equal(validCall({name:'run_sql',arguments:{sql:'SELECT 1',extra:1}}),false);
  assert.equal(validCall({name:'run_sql',arguments:{sql:''}}),false);
  assert.equal(validCall({name:'find_tables',arguments:{query:'a'.repeat(257)}}),false);
});
test('run_sql only accepts reading a command without file or external function',async()=>{
  const {readOnlyViolation}=await import('../../src/data-tools.ts');
  for(const ok of ['SELECT COUNT(*) FROM workspace.default.pedidos','  with a as (select 1) select * from a;','select * replace (1 as x) from t','SELECT \'; drop table x\' AS t FROM t -- insert'])assert.equal(readOnlyViolation(ok),null,ok);
  for(const bad of ['DROP TABLE x','INSERT INTO t VALUES (1)','select 1; select 2','SELECT * FROM read_csv(\'/etc/passwd\')',"SELECT * FROM 'dados.parquet'",'WITH x AS (SELECT 1) DELETE FROM t','CREATE TABLE a AS SELECT 1','COPY (SELECT 1) TO \'x\'','select * into x from y','PRAGMA version','SELECT * FROM glob(\'*\')',''])assert.notEqual(readOnlyViolation(bad),null,bad);
});
test('tool call accepts optional title as plain text; invalid is discarded and the call continues to be valid',()=>{
  const turn=(title:unknown)=>parseTurn(JSON.stringify({toolCalls:[{name:'run_sql',title,arguments:{sql:'SELECT 1'}}]})) as any;
  assert.equal(turn('  Count   orders ').toolCalls[0].title,'Count orders');
  for(const bad of ['<b>x</b>','a'.repeat(81),'',7,'senha: segredo-impublicavel']){const t=turn(bad);assert.equal(t.toolCalls[0].title,undefined);assert.deepEqual(Object.keys(t.toolCalls[0]),['name','arguments']);}
  assert.throws(()=>parseTurn('{"toolCalls":[{"name":"run_sql","title":"t","extra":1,"arguments":{"sql":"SELECT 1"}}]}'));
  assert.equal(validCall({name:'run_sql',title:'ok',arguments:{sql:'SELECT 1'}}),true);
  assert.equal(validCall({name:'run_sql',title:'<x>',arguments:{sql:'SELECT 1'}}),false);
});

test('safeText does not mutilate UUID (20.000 random) and continues writing secret glued to it', async () => {
  const { randomUUID } = await import('node:crypto');
  const { safeText } = await import('../../src/protocol.ts');
  for (let n = 0; n < 20000; n++) { const id = randomUUID(); assert.equal(safeText(id), id); assert.equal(safeText(JSON.stringify({ id })), JSON.stringify({ id })); }
  const id = '18584594-1417-4837-a118-9fa6c37de25b';
  for (const text of [`4111111111111111 ${id}`, `${id} cpf 123.456.789-00`]) assert.notEqual(safeText(text), text, text);
});
test('JSON wrapped in block ```json with code blocks within the answer is accepted; find_tables accepts empty name',()=>{
  const body=JSON.stringify({answer:'Exemplo:\n```sql\nSELECT 1\n```\nFim.',citations:[]});
  assert.deepEqual(parseTurn('```json\n'+body+'\n```'),{answer:'Exemplo:\n```sql\nSELECT 1\n```\nFim.',citations:[]});
  assert.throws(()=>parseTurn('Aqui está:\n```sql\nSELECT 1\n```'));
  assert.ok(validCall({name:'find_tables',arguments:{query:''}}));
  assert.ok(!validCall({name:'policy_search',arguments:{query:''}}));
});
