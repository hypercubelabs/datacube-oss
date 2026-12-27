import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from '../../../node_modules/typescript/lib/typescript.js';
import { createServer } from 'node:http';
import * as prompts from '../src/index.ts';
import { toolSpecs } from '../src/tools.ts';
import { chatBody } from '../../router/src/chat.ts';

const baseline=JSON.parse(readFileSync(new URL('./baseline.json',import.meta.url),'utf8'));
function load(source,bindings={}) {
 const context={exports:{},...bindings};
 vm.runInNewContext(ts.transpile(source,{module:ts.ModuleKind.CommonJS}),context);
 return context.exports;
}
const notebook=load(baseline.notebook),automation=load(baseline.automation);
const oldTools=load(baseline.tools.replace(/^import .*;\r?\n/gm,''),{maxSqlChars:8000,names:Object.keys(toolSpecs)});
const oldGlobal=load(baseline.global),oldProtocol=load(baseline.protocol);
const oldAssistant=load('export function instructions(operation:string,input:any,stored:any){'+baseline.assistant+';return instructions;}',{notebookInstructions:notebook.notebookInstructions,automationInstructions:automation.automationInstructions});
const pairs=[['protocol',oldProtocol.systemProtocol,prompts.systemProtocol],['default',oldGlobal.defaultInstructions,prompts.defaultInstructions],['legacy',oldGlobal.legacyDefaultInstructions,prompts.legacyDefaultInstructions],['memory',load('export const body='+baseline.memory).body,prompts.memoryInstructions],['automation',automation.automationInstructions,prompts.automationInstructions]];
for(const language of ['python','sql'])pairs.push(['notebook.'+language,notebook.notebookInstructions(language),prompts.notebookInstructions(language)]);
for(const tools of [[],Object.keys(toolSpecs).map(name=>({name,maxCalls:4}))])pairs.push(['tools.'+tools.length,oldTools.toolGuide(tools),prompts.toolGuide(tools)]);
for(const operation of ['sql.generate','sql.fix','sql.explain','notebook.generate','catalog.ask','catalog.describe','dashboard.widget','automation.describe'])for(const language of ['python','sql','pt-BR','en'])for(const auto of [true,false])pairs.push([operation+'.'+language+'.'+auto,oldAssistant.instructions(operation,{language},{auto}),prompts.assistantInstructions(operation,{language},auto)]);

// Intentional changes of 01/11/2026 (response language): the ancient base is explicitly transformed; any other difference continues to fail.
const intended=[['Responda em português do Brasil, de forma direta.','Responda no idioma da pessoa (o da pergunta, salvo se ela pedir outro), de forma direta.'],['em português, em até 300','no idioma da fala da pessoa, em até 300'],['Resposta em português, em Markdown simples','Resposta no idioma da pessoa, em Markdown simples'],["Use antes de run_sql quando não souber o nome exato.","Use antes de run_sql quando não souber o nome exato. Com query vazia (\"\") LISTA as tabelas que a pessoa pode ver (até 50, por catálogo e esquema, com aviso se houver mais): use para \"quais tabelas você tem\" ou \"liste as tabelas\"."],["\"query\":{\"type\":\"string\",\"minLength\":1,\"maxLength\":256,\"description\":\"Nome ou parte do nome da tabela\"}","\"query\":{\"type\":\"string\",\"maxLength\":256,\"description\":\"Nome ou parte do nome da tabela; vazio lista as tabelas visíveis\"}"],["resultados das ferramentas); nunca invente","resultados das ferramentas); nunca invente. Cite só a fonte de que a resposta realmente depende; numa pergunta geral ou conceitual (sem dado lido agora) a lista fica vazia, sem citar fontes de falas anteriores. Resposta com dado lido por ferramenta nesta fala sempre cita a fonte"]];
const expected=(id,text)=>id==='legacy'?text:intended.reduce((out,[from,to])=>out.replaceAll(from,to),text);
test('corpos HTTP capturados pelo modelo sintético são iguais à base 5ebb30e3, byte a byte',async()=>{
 const captured=[];
 const server=createServer(async(req,res)=>{const chunks=[];for await(const chunk of req)chunks.push(chunk);captured.push(Buffer.concat(chunks));res.setHeader('content-type','application/json');res.end(JSON.stringify({choices:[{message:{content:'{"answer":"ok","citations":[]}'}}]}));});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 try {
  for(const [id,before,after] of pairs){
   for(const content of [expected(id,before),after])await fetch(`http://127.0.0.1:${server.address().port}/v1/chat/completions`,{method:'POST',body:chatBody({model:'synthetic',messages:[{role:'system',content},{role:'user',content:'Pergunta de teste'}],maxOutputTokens:512})});
   assert.deepEqual(captured.at(-2),captured.at(-1),id);
   const stamp=prompts.promptStamp(id,after);assert.equal(stamp.version,1);assert.match(stamp.digest,/^sha256:[a-f0-9]{64}$/);
  }
 }finally{await new Promise(resolve=>server.close(resolve));}
});
