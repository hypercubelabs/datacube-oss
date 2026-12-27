import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {Session} from '../src/interactive/session.ts';
import {run} from '../src/main.ts';
import {startFakeServer,json,problem,TOKEN} from '../../sdk/test/fake-server.ts';
const principal={tenantId:'t1',workspaceId:'ws1',subjectId:'ana',subjectKind:'human',groups:[],purpose:'p',sessionExpiresAt:'2030-01-01T00:00:00Z'};
const summary={id:'c1',agentId:'a1',agentName:'Analyst',title:'Foundation',revision:2,messageCount:1,createdAt:'2030-01-01T00:00:00Z',updatedAt:'2030-01-01T00:00:00Z'};
test('resumes in script list summary; refusal does not turn empty list or leak token',async()=>{
 let denied=false;
 const server=await startFakeServer((req,res)=>{assert.equal(req.method,'GET');assert.ok(req.url.startsWith('/v1/tess-conversations'));return denied?json(res,403,{...problem(403,'forbidden'),message:TOKEN}):json(res,200,{items:[summary],nextCursor:null});});
 const invoke=async()=>{let stdout='',stderr='';const code=await run(['resume','--output','json'],{stdout:t=>{stdout+=t;},stderr:t=>{stderr+=t;},env:{DATACUBE_HOST:server.url,DATACUBE_TOKEN:TOKEN,DATACUBE_CONFIG_FILE:'missing-config'},stdin:Readable.from([])});return {stdout,stderr,code};};
 try{const result=await invoke();assert.equal(result.code,0,result.stderr);assert.deepEqual(JSON.parse(result.stdout),[summary]);assert.ok(!result.stdout.includes('messages'));denied=true;const refusal=await invoke();assert.equal(refusal.code,1);assert.equal(refusal.stdout,'');assert.ok(!refusal.stderr.includes(TOKEN));}
 finally{await server.close();}
});
test('delayed selection does not install history/conversation after agent change',async()=>{
 let release:()=>void=()=>{},received:()=>void=()=>{};const held=new Promise<void>(r=>{release=r;}),ready=new Promise<void>(r=>{received=r;});
 const server=await startFakeServer((req,res)=>{
  if(req.url==='/v1/session')return json(res,200,{principal});
  if(req.url.startsWith('/v1/principals'))return json(res,200,{items:[]});
  if(req.url==='/v1/tess-agents/a1/conversations/c1'){received();void held.then(()=>json(res,200,{...summary,subjectId:'ana',messages:[{prompt:'PRIVATE',answer:'PRIVATE'}]}));return;}
  const id=req.url.split('/').at(-1)!;return json(res,200,{ref:{tenantId:'t1',workspaceId:'ws1',kind:'tess_agent',id,version:'1'},definition:{name:id}});
 });
 try{
  const s=new Session({DATACUBE_HOST:server.url,DATACUBE_TOKEN:TOKEN,DATACUBE_CONFIG_FILE:'missing-config'},run);await s.connect();
  const pending=s.resumeConversation(summary);await ready;await s.chooseAgent('a2');release();await assert.rejects(pending,/session changed/);
  assert.equal(s.agent!.id,'a2');assert.equal(s.conversationId,undefined);assert.ok(server.seen.every(x=>x.method==='GET'));
 }finally{release();await server.close();}
});
