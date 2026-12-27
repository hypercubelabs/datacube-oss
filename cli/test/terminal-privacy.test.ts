import test from 'node:test';
import assert from 'node:assert/strict';
import {createElement as h} from 'react';
import {render} from 'ink-testing-library';
import {terminalText,Markdown,CodeBlock} from '../src/interactive/markdown.ts';
import {Session} from '../src/interactive/session.ts';
import {run} from '../src/main.ts';
import {startFakeServer,json,TOKEN} from '../../sdk/test/fake-server.ts';
const textOf=(node:unknown):string=>Array.isArray(node)?node.map(textOf).join(''):typeof node==='string'?node:node&&typeof node==='object'&&'props'in node?textOf((node as {props:{children?:unknown}}).props.children):'';
test('template text does not load terminal/clipboard or HTML executable controls',()=>{
 const hostile='safe\x1b[2J\x1b]52;c;CLIPBOARD\x07\u009b2J\x00\x1b]8;;https://evil.invalid\x07link\x1b]8;;\x07<script>literal</script>';
 const cleaned=terminalText(hostile);assert.ok(!/[\x00-\x1f\x7f-\x9f]/.test(cleaned));assert.ok(!cleaned.includes('CLIPBOARD'));assert.ok(!cleaned.includes('evil.invalid'));
 const view=render(h(Markdown,{source:hostile,width:60}));try{assert.ok(view.lastFrame()!.includes('<script>literal</script>'));assert.ok(!view.lastFrame()!.includes('CLIPBOARD'));}finally{view.unmount();}
});
test('Long malformed Markdown does not block parsing and the table retains all fields and headers',()=>{
 for(const source of ['['.repeat(32000),'[x]('.repeat(8000),'# '+' '.repeat(30000)+'x']){
  const began=performance.now();Markdown({source,width:60});assert.ok(performance.now()-began<1000,'incomplete content must have limited cost');
 }
 for(const source of ['\\"'.repeat(16000),"\\'".repeat(16000)]){const began=performance.now();const tree=CodeBlock({source});assert.ok(performance.now()-began<1000,'Highlight should move forward without revamping incomplete strings');assert.equal(textOf(tree),source);}
 const suffix='FULL_VALUE_SUFFIX',value='long '.repeat(25)+suffix;
 const view=render(h(Markdown,{source:`| Item | Description |\n| --- | --- |\n| a | ${value} |`,width:40}));
 try{assert.ok(view.lastFrame()!.includes(suffix));}finally{view.unmount();}
 const empty=render(h(Markdown,{source:'| CompleteHeader | OtherHeader |\n| --- | --- |',width:20}));
 try{assert.ok(empty.lastFrame()!.includes('CompleteHeader'));assert.ok(empty.lastFrame()!.includes('OtherHeader'));}finally{empty.unmount();}
 assert.equal(terminalText('a\rb\r\nc'),'a\nb\nc');
});
test('response and SQL echoing known token are masked before interface',async()=>{
 const server=await startFakeServer((req,res)=>{
  if(req.url==='/v1/session')return json(res,200,{principal:{tenantId:'t1',workspaceId:'ws1',subjectId:'ana'}});
  if(req.url.startsWith('/v1/principals'))return json(res,200,{items:[]});
  if(req.url==='/v1/tess-agents')return json(res,200,{items:[{ref:{id:'a'},definition:{name:'A'}}],nextCursor:null});
  if(req.url==='/v1/tess-agents/a')return json(res,200,{ref:{id:'a'},revision:1},{etag:'"1"'});
  if(req.url==='/v1/tess-agents/a/conversations')return json(res,201,{id:'c'});
  if(req.url==='/v1/tess-agents/a/conversations/c')return json(res,200,{id:'c',revision:1},{etag:'"1"'});
  return json(res,200,{id:'m',answer:`**${TOKEN}**`,sql:`SELECT '${TOKEN}'`});
 });
 try{const s=new Session({DATACUBE_HOST:server.url,DATACUBE_TOKEN:TOKEN,DATACUBE_CONFIG_FILE:'missing-config'},run);await s.connect();await s.chooseAgent('a');const result=await s.askTess('question');assert.ok(!result.answer.includes(TOKEN));assert.ok(!result.sql!.includes(TOKEN));}
 finally{await server.close();}
});
