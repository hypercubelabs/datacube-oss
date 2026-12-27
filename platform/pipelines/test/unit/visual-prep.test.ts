import test from 'node:test';
import assert from 'node:assert/strict';
import {compileVisual,validateVisual,sampleSql,sampleSchema} from '../../src/visual-prep-model.ts';
import type {VisualDocument} from '../../src/visual-prep-model.ts';
const node=(id:string,type:string,config:Record<string,unknown>)=>({id,type,name:id,position:{x:0,y:0},config});
const doc:VisualDocument={nodes:[node('source','source',{sample:'local-sample'}),node('filter','filter',{column:'category',operator:'equals',value:"x'); DROP TABLE secret; --"}),node('result','select',{columns:['id','category']})],edges:[{id:'e1',source:'source',target:'filter'},{id:'e2',source:'filter',target:'result'}]};
test('closed compiler preserves text as literal and schema, refuses colunas/ciclos/destino',()=>{
 const compiled=compileVisual(doc,new Map([['source',{sql:sampleSql,schema:sampleSchema}]]));
 assert.deepEqual(compiled.at(-1)!.schema.columns.map(c=>c.name),['id','category']);
 assert.ok(compiled.at(-1)!.sql.includes("'x''); DROP TABLE secret; --'"));
 for(const invalid of [
  {...doc,edges:[...doc.edges,{id:'cycle',source:'result',target:'source'}]},
  {...doc,nodes:[...doc.nodes,node('result','limit',{count:1})]},
  {...doc,nodes:[doc.nodes[0]!,node('result','output',{destination:'workspace.default.x; DROP TABLE y'})]},
 ])assert.throws(()=>validateVisual(invalid,true));
 assert.throws(()=>compileVisual({...doc,nodes:[doc.nodes[0]!,node('result','select',{columns:['secret']})],edges:[{id:'e1',source:'source',target:'result'}]},new Map([['source',{sql:sampleSql,schema:sampleSchema}]])));
});
test('DAT-344: operator without table or column is valid in draft and does not rotate; refusal says which missing',()=>{
 const blank=(type:string,config:Record<string,unknown>)=>({nodes:[node('x',type,config)],edges:[]});
 for(const [type,config] of [['source',{sample:''}],['filter',{column:'',operator:'equals',value:''}],['select',{columns:[]}],['rename',{from:'',to:''}],['sort',{column:'',direction:'asc'}],['aggregate',{groupBy:[],operation:'count',column:'',as:'total'}],['join',{joinType:'inner',leftKeys:[],rightKeys:[],matchCase:false}]] as const){
  assert.doesNotThrow(()=>validateVisual(blank(type,config)),type);
  assert.throws(()=>validateVisual(blank(type,config),true),(e:any)=>/ x\.$/.test(e.extras?.message??''),type);
 }
 assert.throws(()=>validateVisual(blank('source',{sample:'so um nome'})));
 assert.throws(()=>validateVisual(blank('filter',{column:'a b',operator:'equals',value:''})));
});
