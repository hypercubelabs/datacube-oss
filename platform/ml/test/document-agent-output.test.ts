import assert from 'node:assert/strict';
import test from 'node:test';
import {documentAgentReply,documentAgentInstructions} from '../src/document-agent-output.ts';

const ie:any={kind:'ie',instructions:'Extract',fields:[{name:'name',type:'string',nullable:false},{name:'total',type:'number',nullable:true},{name:'paid',type:'boolean',nullable:false}]};
const tc:any={kind:'tc',instructions:'Classify',labels:['invoice','receipt']};
const reply=(answer:unknown,state='succeeded'):any=>({state,invocation:{ref:'r',state,provider:'p',model:'m',modelRevision:'1',reproducibility:'x',policyVersion:'1',usage:{},attempts:1,answer}});
const run=(spec:any,answer:unknown)=>documentAgentReply(spec,reply(answer));

test('objeto cru valido',()=>{
 const r=run(ie,'{"name":"Acme","total":12.5,"paid":true}');
 assert.equal(r.state,'succeeded');
 assert.deepEqual(r.output,{kind:'ie',fields:[{name:'name',value:{type:'string',value:'Acme'}},{name:'total',value:{type:'double',value:'12.5'}},{name:'paid',value:{type:'boolean',value:true}}]});
});
test('json fence accepted; free text around rejected (citado/injetado document object never goes)',()=>{
 assert.equal(run(ie,'```json\n{"name":"A {x}","total":null,"paid":false}\n```').state,'succeeded');
 assert.deepEqual(run(tc,'```\n{"label":"receipt"}\n```').output,{kind:'tc',label:'receipt'});
 assert.equal(run(ie,'Here is the result: {"name":"A","total":1,"paid":false} Hope it helps').state,'invalid_output');
 // Injection by document: an object quoted before the real answer cannot be accepted.
 assert.equal(run(tc,'The document says {"label":"receipt"} but it is an invoice. {"label":"invoice"}').state,'invalid_output');
 assert.equal(run(tc,'see [1]\n{"label":"invoice"}').state,'invalid_output');
 // Two blocks of code: ambiguous, denied.
 assert.equal(run(tc,'```json\n{"label":"receipt"}\n```\n```json\n{"label":"invoice"}\n```').state,'invalid_output');
 // No closure: quick refusal, no quadratic scan.
 const t0=Date.now();assert.equal(run(tc,'{'.repeat(99000)).state,'invalid_output');assert.ok(Date.now()-t0<2000);
});
test('list of fields with value turns object when names hit',()=>{
 const list='```json\n[{"name":"name","type":"string","nullable":false,"value":"Acme"},{"name":"total","type":"number","nullable":true,"value":null},{"name":"paid","type":"boolean","nullable":false,"value":true}]\n```';
 assert.equal(run(ie,list).state,'succeeded');
 assert.equal(run(ie,'{"fields":'+list.slice(8,-4)+'}').state,'succeeded');
});
test('invalidos continuam rejeitados',()=>{
 for(const a of ['{"name":"A","total":1,"paid":true,"extra":1}','{"name":"A","total":"1","paid":true}','{"name":"A","paid":true}','{"name":null,"total":1,"paid":true}','sem json','{"name":"A","total":1,"paid":tru',
  '[{"name":"name","value":"A"},{"name":"total","value":1}]','[{"name":"name","value":"A"},{"name":"total","value":1},{"name":"other","value":true}]','[{"name":"name","value":"A"},{"name":"name","value":"B"},{"name":"total","value":1}]','[{"name":"name","value":"A"},{"name":"total","value":"x"},{"name":"paid","value":true}]'])
  assert.equal(run(ie,a).state,'invalid_output',a);
 for(const a of ['{"label":"other"}','{"label":"invoice","x":1}','[{"label":"invoice"}]'])assert.equal(run(tc,a).state,'invalid_output',a);
 assert.equal(run(tc,'[{"name":"label","value":"invoice"}]').state,'invalid_output');
});
test('Transport failure does not turn out to be successful',()=>{
 const r=documentAgentReply(tc,reply(null,'failed'));assert.equal(r.state,'failed');assert.equal(r.output,null);
});
test('instructions ask raw object with example of scheme',()=>{
 const i=documentAgentInstructions(ie);
 assert.match(i,/first character of the reply must be \{/);
 assert.ok(i.includes('{"name":"...","total":0,"paid":false}'));
 assert.ok(documentAgentInstructions(tc).includes('{"label":"invoice"}'));
});
