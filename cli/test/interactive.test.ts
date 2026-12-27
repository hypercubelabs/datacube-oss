import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { createElement as h } from 'react';
import { render } from 'ink-testing-library';
import { run, registry } from '../src/main.ts';
import { App } from '../src/interactive/app.ts';
import { Session, completeHost, findLocalInstallation, unreachableMessage } from '../src/interactive/session.ts';
import { classifyLine, filterPalette, paletteEntries, paletteQuery, resultCsv, splitArgs } from '../src/interactive/input.ts';
import { canLeaveThink, halfBlocks, rasterTess, tessPose, TIMING } from '../src/interactive/tess-raster.ts';
import { encodeSixel, expandMarkers, parseReplies, placeImage, allocSlot } from '../src/interactive/terminal-image.ts';
import { shimmer } from '../src/interactive/app.ts';
import { prefersReducedMotion } from '../src/interactive/index.ts';
import { startFakeServer, json, problem, TOKEN } from '../../sdk/test/fake-server.ts';

const session = { principal: { tenantId: 't1', workspaceId: 'ws1', subjectId: 'ana', subjectKind: 'human', groups: ['g'], purpose: 'p', sessionExpiresAt: '2030-01-01T00:00:00.000Z' }, policyVersion: 'v1', authentication: 'api-token', issuer: 'https://x' };
const ref = (id: string) => ({ kind: 'query', id, version: '1' });
const page = {
  run: { kind: 'run', id: 'r1' }, schema: { columns: [{ name: 'status', type: 'string' }, { name: 'pedidos', type: 'int64' }] },
  rows: [[{ type: 'string', value: 'entregue' }, { type: 'int64', value: 1284 }], [{ type: 'string', value: 'atrasado, "x"' }, { type: 'null' }]],
  page: { nextCursor: null }, policyVersion: 'v1', snapshot: { id: 's' }, expiresAt: '2030-01-01T00:00:00Z', byteLimit: 1,
};
const tmp = () => mkdtempSync(join(tmpdir(), 'dc-int-'));
const strip = (s: string | undefined) => (s ?? '').replace(/\x1b\[[0-9;]*m/g, '');

let current: (() => string) | undefined;
async function until(check: () => boolean, what: string, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`esperei demais por: ${what}\n--- tela ---\n${current?.() ?? ''}`);
    await new Promise(r => setTimeout(r, 15));
  }
}

/** False server with session, SQL and Tess. `auth` decides if the token is valid. */
async function fakeDatacube(delayConversation?:Promise<void>) {
  return startFakeServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return json(res, 401, problem(401, 'unauthenticated'));
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/v1/session') return json(res, 200, session);
    if (url.pathname === '/v1/principals' && url.searchParams.get('q') === 'ana') return json(res, 200, { items: [{ kind: 'human', id: 'ana', displayName: 'ana@empresa.com' }] });
    if (url.pathname === '/v1/search') return json(res,200,{items:Array.from({length:10},(_,i)=>({resource:{tenantId:'t1',workspaceId:'ws1',kind:'notebook',id:`n${i}`,version:'1'},title:`Pedido ${i}`,snippet:'PRIVATE CONTENT NOT ATTACHED',kind:'notebook'})),page:{nextCursor:null},policyVersion:'p1'});
    if (url.pathname === '/v1/queries:save') return json(res, 201, { ref: ref(JSON.parse(req.body).queryId), sql: JSON.parse(req.body).sql });
    if (url.pathname === '/v1/queries') return json(res, 202, { ref: { kind: 'run', id: 'r1' }, state: 'running' });
    if (url.pathname === '/v1/runs/r1') return json(res, 200, { ref: { kind: 'run', id: 'r1' }, state: 'succeeded' });
    if (url.pathname === '/v1/results/r1') return json(res, 200, page);
    if (url.pathname === '/v1/tess-agents' && req.method === 'GET') return json(res, 200, { items: [{ ref: { kind: 'tess_agent', id: 'ag1' }, revision: 3, definition: { name: 'Operações' } }], nextCursor: null });
    if (url.pathname === '/v1/tess-agents/ag1') return json(res, 200, { ref: { tenantId:'t1',workspaceId:'ws1',kind: 'tess_agent', id: 'ag1' }, revision: 3, definition: { name: 'Operações' } }, { etag: '"3"' });
    if (url.pathname === '/v1/tess-agents/ag1/conversations' && req.method === 'POST') return json(res, 201, { id: 'c1', revision: 1 });
    const cref=(id:string,kind='conversation')=>({tenantId:'t1',workspaceId:'ws1',kind,id,version:'1'});
    if (url.pathname === '/v1/tess/agent') return json(res,200,{agent:cref('tess','agent'),effort:['auto','low'],approvalMode:'ask'});
    if (url.pathname === '/v1/conversations' && req.method === 'GET') return json(res,200,{items:[{ref:cref('c1'),title:'Fundação antiga',summary:null,pinned:false,running:false,createdAt:'2030-01-01T00:00:00Z',updatedAt:'2030-01-01T00:00:00Z'}],nextCursor:null});
    if (url.pathname === '/v1/conversations' && req.method === 'POST') return json(res,201,{ref:cref('cf1'),agent:cref('tess','agent'),subjectId:'ana',messages:[],state:'active',revision:1},{etag:'"1"'});
    if (url.pathname === '/v1/conversations/cf1') return json(res,200,{ref:cref('cf1'),agent:cref('tess','agent'),subjectId:'ana',messages:[],state:'active',revision:1},{etag:'"1"'});
    if (url.pathname === '/v1/conversations/c1') {
      const send=()=>json(res,200,{ref:cref('c1'),agent:cref('tess','agent'),subjectId:'ana',title:'Fundação antiga',messages:[{id:'u',role:'user',content:'OLD_PRIVATE_PROMPT',invocation:null,sources:[]},{id:'a',role:'assistant',content:'OLD_PRIVATE_ANSWER',invocation:null,sources:[]}],state:'active',revision:2},{etag:'"2"'});
      if(delayConversation)void delayConversation.then(send);else send();return;
    }
    if (url.pathname === '/v1/agents/tess/invocations' && req.method === 'POST') return json(res,202,{ref:cref('inv1','agent_invocation'),agent:cref('tess','agent'),conversation:cref('c1'),mode:'ask',state:'queued',attempt:1,version:1,currentStep:0,queuedAt:'2030-01-01T00:00:00Z',startedAt:null,finishedAt:null,error:null});
    if (url.pathname === '/v1/agent-invocations/inv1') return json(res,200,{ref:cref('inv1','agent_invocation'),state:'succeeded',version:3,result:{answer:'7 dos 12 pedidos atrasados são do fornecedor Alfa.',sources:[{resource:cref('9aec76d4-5f6d-46c7-92a3-bf3be9242783','dataset'),kind:'dataset',locator:'workspace.default.p2_plans'},{resource:cref('1b2c3d4e-0000-0000-0000-000000000000','memory'),kind:'memory',locator:'1b2c3d4e-0000-0000-0000-000000000000'}],steps:[],proposal:null,citations:[]}});
    if (url.pathname === '/v1/agent-invocations/inv1/cancel' && req.method === 'POST') return json(res,200,{ref:cref('inv1','agent_invocation'),state:'cancelled',version:4});
    if (url.pathname === '/v1/agent-invocations/inv1/steps') return json(res,200,{invocation:cref('inv1','agent_invocation'),state:'succeeded',items:[{kind:'tool',title:'Ran a query',state:'done',toolName:'run_sql',input:JSON.stringify({sql:'SELECT count(*) FROM pedidos'}),startedAt:'2030-01-01T00:00:00Z',durationMs:5,sources:[],found:['main.vendas.pedidos']}],nextAfter:1});
    if (url.pathname === '/v1/tess-agents/ag1/conversations/c1' && req.method === 'GET') return json(res, 200, { id: 'c1', revision: 2 }, { etag: '"2"' });
    if (url.pathname === '/v1/tess-agents/ag1/conversations/c1/messages') return json(res, 201, { id: 'm1', prompt: JSON.parse(req.body).prompt, answer: '7 dos 12 pedidos atrasados são do fornecedor Alfa.', sql: 'SELECT count(*) FROM pedidos', queryId: null, run: null, result: null, feedback: null, createdAt: '2030-01-01T00:00:00Z' });
    if (url.pathname === '/v1/catalogs') return json(res, 200, { items: [{ name: 'main', comment: 'principal' }], nextCursor: null });
    return json(res, 404, problem(404, 'not_found'));
  });
}

function mount(env: Record<string, string | undefined>,resume=false) {
  const s = new Session(env, run);
  const view = render(h(App, { session: s, registry, reduceMotion: true,resume }));
  const frame = () => strip(view.lastFrame());
  current = frame;
  const all = () => strip(view.frames.join('\n'));
  const type = async (text: string) => { for (const ch of text) { view.stdin.write(ch); await new Promise(r => setTimeout(r, 2)); } };
  const enter = async () => { view.stdin.write('\r'); await new Promise(r => setTimeout(r, 10)); };
  return { s, view, frame, all, type, enter };
}

test('footer shows the new version notice fixed to the right, before where the person is, and nothing enters the history',async()=>{
 const srv=await fakeDatacube(),dir=tmp(),root=tmp();
 writeFileSync(join(root,'update-check.json'),JSON.stringify({at:new Date().toISOString(),latest:'9.9.9',cli:'9.9.9'}));
 const m=mount({DATACUBE_HOST:srv.url,DATACUBE_TOKEN:TOKEN,DATACUBE_CONFIG_FILE:join(dir,'cfg'),DATACUBE_HISTORY_FILE:join(dir,'hist'),DATACUBE_ROOT:root,DATACUBE_RELEASES_URL:'https://releases.example',DATACUBE_RELEASES_TOKEN:'k'});
 try{
  await until(()=>m.frame().includes('Update available: 9.9.9 · run datacube update'),'aviso no rodapé');
  const line=m.frame().split(String.fromCharCode(10)).find(l=>l.includes('Update available'))!;
  assert.ok(line.indexOf('Update available')>line.length/3,'to the right');
  assert.ok(!m.frame().includes('● Update available'));
 }finally{m.view.unmount();await srv.close();}
});

// --- Parts without canvas --------------------------------------------------------------------------------

test('Open conversation slowly preserves draft typed during check',async()=>{
 let release:()=>void=()=>{};const held=new Promise<void>(r=>{release=r;}),srv=await fakeDatacube(held),dir=tmp(),m=mount({DATACUBE_HOST:srv.url,DATACUBE_TOKEN:TOKEN,DATACUBE_CONFIG_FILE:join(dir,'cfg'),DATACUBE_HISTORY_FILE:join(dir,'hist')},true);
 try{
  await until(()=>m.frame().includes('RECENT CONVERSATIONS'),'lista');await m.enter();await until(()=>srv.seen.some(x=>x.url==='/v1/conversations/c1'),'GET pendente');
  await m.type('keep this draft');release();await until(()=>m.frame().includes('OLD_PRIVATE_ANSWER'),'retomada');assert.ok(m.frame().includes('keep this draft'));assert.ok(srv.seen.every(x=>x.method==='GET'));
 }finally{release();m.view.unmount();await srv.close();}
});

test('resumes restore only after choice, does not record history/restore fictitious duration and continues same conversation',async()=>{
 const srv=await fakeDatacube(),dir=tmp(),hist=join(dir,'hist'),m=mount({DATACUBE_HOST:srv.url,DATACUBE_TOKEN:TOKEN,DATACUBE_CONFIG_FILE:join(dir,'cfg'),DATACUBE_HISTORY_FILE:hist},true);
 try{
  await until(()=>m.frame().includes('RECENT CONVERSATIONS'),'lista');assert.ok(!m.all().includes('OLD_PRIVATE_PROMPT'));
  await m.enter();await until(()=>m.frame().includes('OLD_PRIVATE_ANSWER'),'transcrição');
  assert.equal(m.s.conversationId,'c1');assert.equal(existsSync(hist),false);assert.ok(!m.frame().includes('0,00 s'));assert.ok(srv.seen.every(x=>x.method==='GET'));
  await m.type('continue a pergunta');await m.enter();await until(()=>m.frame().includes('fornecedor Alfa.'),'continuação');
  assert.equal(srv.seen.filter(x=>x.url==='/v1/conversations'&&x.method==='POST').length,0);
  assert.equal(srv.seen.filter(x=>x.url==='/v1/agents/tess/invocations').length,1);assert.equal(srv.seen.filter(x=>x.url.startsWith('/v1/tess-agents')).length,0);assert.ok(!readFileSync(hist,'utf8').includes('OLD_PRIVATE'));
 }finally{m.view.unmount();await srv.close();}
});

test('Tab confirms the reference and inserts its ID without sending the question or content',async()=>{
 const srv=await fakeDatacube(),dir=tmp(),m=mount({DATACUBE_HOST:srv.url,DATACUBE_TOKEN:TOKEN,DATACUBE_CONFIG_FILE:join(dir,'cfg'),DATACUBE_HISTORY_FILE:join(dir,'hist')});
 try{
  await until(()=>m.frame().includes('Ask Tess'),'início');await m.s.chooseAgent('ag1');await m.type('Compare @ped');
  await until(()=>m.frame().includes('Pedido 0'),'referências');
  for(let i=0;i<7;i++){m.view.stdin.write('\x1b[B');await new Promise(r=>setTimeout(r,15));}
  assert.match(m.frame(),/❯ notebook · Pedido 7/);
  m.view.stdin.write('\t');await until(()=>m.frame().includes('@[notebook:n7]'),'inserção');
  assert.equal(srv.seen.filter(x=>x.url.startsWith('/v1/search')).length,2,'search and reconference');
  assert.equal(srv.seen.filter(x=>x.url.endsWith('/messages')).length,0);
  assert.ok(!m.all().includes('PRIVATE CONTENT NOT ATTACHED'));
  await m.enter();await until(()=>m.frame().includes('fornecedor Alfa.'),'resposta');
  const sent=srv.seen.find(x=>x.url.endsWith('/messages'))!;
  assert.equal(JSON.parse(sent.body).prompt,'Compare @[notebook:n7]');assert.ok(!sent.body.includes('PRIVATE CONTENT NOT ATTACHED'));assert.ok(!sent.body.includes('Pedido 7'));
 }finally{m.view.unmount();await srv.close();}
});

test('old question does not change agente/conversa after new selection or cancellation on setup',async()=>{
 const srv=await fakeDatacube();
 try{
  const s=new Session({DATACUBE_HOST:srv.url,DATACUBE_TOKEN:TOKEN,DATACUBE_CONFIG_FILE:join(tmp(),'cfg')},run);await s.connect();
  let release:()=>void=()=>{};let held=new Promise<void>(r=>{release=r;});
  const fake={tessAgents:{get:async(id:string)=>({ref:{id},definition:{name:'New'}})},
   apiClient:{do:async()=>{await held;return {agent:{id:'tess'},ref:{id:'x'}};}},config:{host:srv.url,token:TOKEN}};
  s.client=()=>fake as never;
  const first=s.askTess('old');await s.chooseAgent('new');s.conversationId='new-conversation';release();await assert.rejects(first,{name:'AbortError'});
  assert.equal(s.agent?.id,'new');assert.equal(s.conversationId,'new-conversation');
  // A late setup after Esc also does not install old conversation in the session.
  s.agent=undefined;s.conversationId=undefined;held=new Promise<void>(r=>{release=r;});const controller=new AbortController();
  const canceled=s.askTess('old',{signal:controller.signal});controller.abort();await s.chooseAgent('newer');s.conversationId='latest';release();await assert.rejects(canceled,{name:'AbortError'});
  assert.equal((s.agent as {id:string}|undefined)?.id,'newer');assert.equal(s.conversationId,'latest');
 }finally{await srv.close();}
});

test('without CLI agent chosen conversation with Tess complete: /v1/tess/agent and invocation, never /v1/tess-agents',async()=>{
 const srv=await fakeDatacube();
 try{
  const s=new Session({DATACUBE_HOST:srv.url,DATACUBE_TOKEN:TOKEN,DATACUBE_CONFIG_FILE:join(tmp(),'cfg')},run);await s.connect();
  const stages:string[]=[];
  const out=await s.askTess('O que você consegue fazer?',{onProgress:x=>{stages.push(x);}});
  assert.equal(srv.seen.filter(x=>x.url==='/v1/tess/agent').length,1);
  assert.equal(srv.seen.filter(x=>x.url==='/v1/conversations'&&x.method==='POST').length,1);
  assert.equal(srv.seen.filter(x=>x.url==='/v1/agents/tess/invocations'&&x.method==='POST').length,1);
  assert.equal(srv.seen.filter(x=>x.url.startsWith('/v1/tess-agents')).length,0);
  assert.equal(s.agent,undefined);assert.equal(s.conversationId,'cf1');
  assert.match(out.answer,/fornecedor Alfa\./);assert.match(out.answer,/Sources: main\.vendas\.pedidos/);assert.equal(out.sql,'SELECT count(*) FROM pedidos');assert.ok(stages.includes('context_validated'));
 }finally{await srv.close();}
});

test('Esc on full Tess cancels server invocation',async()=>{
 const srv=await fakeDatacube();
 try{
  const s=new Session({DATACUBE_HOST:srv.url,DATACUBE_TOKEN:TOKEN,DATACUBE_CONFIG_FILE:join(tmp(),'cfg')},run);await s.connect();
  const controller=new AbortController();
  const asked=s.askTess('pergunta',{signal:controller.signal,onProgress:()=>{}});
  await until(()=>srv.seen.some(x=>x.url==='/v1/agents/tess/invocations'),'invocação aceita');controller.abort();
  await assert.rejects(asked,{name:'AbortError'});
  await until(()=>srv.seen.some(x=>x.url==='/v1/agent-invocations/inv1/cancel'&&x.method==='POST'),'cancelamento enviado');
 }finally{await srv.close();}
});

/** Front of the fake server that responds 502 to the first `fails[caminho]` calls from each route and passes the rest. */
async function flakyFront(fails: Record<string, number>) {
  const inner = await fakeDatacube();
  const front = await startFakeServer((req, res) => {
    const key = `${req.method} ${new URL(req.url, 'http://x').pathname}`;
    if ((fails[key] ?? 0) > 0) { fails[key]!--; return json(res, 502, problem(502, 'bad_gateway')); }
    void fetch(inner.url + req.url, { method: req.method, headers: { authorization: String(req.headers.authorization), 'content-type': 'application/json', ...(req.headers['idempotency-key'] ? { 'idempotency-key': String(req.headers['idempotency-key']) } : {}) }, ...(req.method === 'GET' ? {} : { body: req.body }) })
      .then(async r => { res.writeHead(r.status, { 'content-type': r.headers.get('content-type') ?? 'application/json', ...(r.headers.get('etag') ? { etag: r.headers.get('etag')! } : {}) }); res.end(await r.text()); });
  });
  return { inner, front, close: async () => { await front.close(); await inner.close(); } };
}

test('reconnection in the opening: busy turns wait and connects when installation returns',async()=>{
 const f=await flakyFront({'GET /v1/session':2});
 try{
  const s=new Session({DATACUBE_HOST:f.front.url,DATACUBE_TOKEN:TOKEN,DATACUBE_CONFIG_FILE:join(tmp(),'cfg')},run);s.reconnectIntervalMs=20;
  const first=await s.connect();assert.ok(first.status==='busy'||first.status==='unreachable');
  const r=await s.reconnect(first);assert.equal(r.status,'ready');assert.equal(s.connected,true);
 }finally{await f.close();}
});

test('reconnect in the opening: it is 5 minutes and returns the busy message',async()=>{
 const f=await flakyFront({'GET /v1/session':1000});
 try{
  const s=new Session({DATACUBE_HOST:f.front.url,DATACUBE_TOKEN:TOKEN,DATACUBE_CONFIG_FILE:join(tmp(),'cfg')},run);s.reconnectIntervalMs=10;s.reconnectLimitMs=100;
  const r=await s.reconnect(await s.connect());assert.ok(r.status==='busy'||r.status==='unreachable');
 }finally{await f.close();}
});

test('Tess complete: failure before invocation waits to return and repeats only the step, without second invocation',async()=>{
 const f=await flakyFront({'POST /v1/conversations':1,'POST /v1/agents/tess/invocations':1});
 try{
  const s=new Session({DATACUBE_HOST:f.front.url,DATACUBE_TOKEN:TOKEN,DATACUBE_CONFIG_FILE:join(tmp(),'cfg')},run);s.reconnectIntervalMs=20;await s.connect();
  let waits=0;
  const out=await s.askTess('pergunta',{onReconnect:()=>{waits++;}});
  assert.match(out.answer,/fornecedor Alfa/);assert.equal(waits,2);
  assert.equal(f.inner.seen.filter(x=>x.url==='/v1/agents/tess/invocations'&&x.method==='POST').length,1);
 }finally{await f.close();}
});

test('Tess complete: Invocation already created, the fall in polling continues the same invocation',async()=>{
 const f=await flakyFront({'GET /v1/agent-invocations/inv1':2});
 try{
  const s=new Session({DATACUBE_HOST:f.front.url,DATACUBE_TOKEN:TOKEN,DATACUBE_CONFIG_FILE:join(tmp(),'cfg')},run);s.reconnectIntervalMs=20;await s.connect();
  let waits=0;
  const out=await s.askTess('pergunta',{onReconnect:()=>{waits++;}});
  assert.match(out.answer,/fornecedor Alfa/);assert.ok(waits>=1);
  assert.equal(f.inner.seen.filter(x=>x.url==='/v1/agents/tess/invocations'&&x.method==='POST').length,1);
 }finally{await f.close();}
});

test('classifyLine: bar is command, SQL wheel, the rest goes to Tess', () => {
  assert.deepEqual(classifyLine('  '), { kind: 'empty' });
  assert.deepEqual(classifyLine('/catalogs list'), { kind: 'slash', text: 'catalogs list' });
  assert.deepEqual(classifyLine('select 1;'), { kind: 'sql', sql: 'select 1' });
  assert.deepEqual(classifyLine('WITH a AS (SELECT 1) SELECT * FROM a'), { kind: 'sql', sql: 'WITH a AS (SELECT 1) SELECT * FROM a' });
  assert.deepEqual(classifyLine('quais pedidos estão atrasados?'), { kind: 'tess', prompt: 'quais pedidos estão atrasados?' });
  assert.equal(classifyLine('selecione os pedidos').kind, 'tess');
});

test('splitArgs: quotes group and escape', () => {
  assert.deepEqual(splitArgs('sql execute "SELECT 1 AS \\"a\\"" -o json'), ['sql', 'execute', 'SELECT 1 AS "a"', '-o', 'json']);
  assert.deepEqual(splitArgs(`schemas get 'main.vendas'  ""`), ['schemas', 'get', 'main.vendas', '']);
  assert.throws(() => splitArgs('a "b'), /quotation mark/);
});

test('palette: session commands first, then all record; filter by start of name', () => {
  const entries = paletteEntries(registry);
  assert.equal(entries[0]!.name, 'login');
  for (const c of registry) assert.ok(entries.some(e => e.name === c.path.join(' ')), `faltou ${c.path.join(' ')}`);
  const cat = filterPalette(entries, 'cat');
  assert.equal(cat[0]!.name, 'catalogs list');
  assert.ok(cat.slice(0, 4).every(e => e.name.startsWith('catalogs')));
  assert.equal(entries.find(e => e.name === 'catalogs get')!.needsArgs, true);
  assert.equal(paletteQuery('/cat', entries), 'cat');
  assert.equal(paletteQuery('/catalogs get main', entries), null);
  assert.equal(paletteQuery('select', entries), null);
});

test('resultCsv: header, quotation marks and null empty', () => {
  assert.equal(resultCsv(page as never), 'status,pedidos\r\nentregue,1284\r\n"atrasado, ""x""",\r\n');
});

test('Tess cube: image of the mark in pixels; rotate changes the drawing; does not exit in the middle of the spin', () => {
  const lime = 0xC7FF9F;
  const idle = rasterTess(tessPose('idle', 0), 35, 40);
  assert.equal(idle.data.length, 35 * 40);
  assert.ok(idle.data.some(v => v < 0), 'outside the cube: transparent');
  assert.ok(!idle.data.includes(lime), 'stopped: no green');
  assert.ok(rasterTess(tessPose('answer', 1), 35, 40).data.includes(lime), 'respondeu: topo verde');
  assert.ok(rasterTess(tessPose('idle', 0), 35, 40, { background: 0x0C0C0C }).data.every(v => v >= 0), 'with known background: opaque');
  const mid = rasterTess(tessPose('think', TIMING.turn / 2), 35, 40);
  assert.notDeepEqual(mid.data, rasterTess(tessPose('think', 0), 35, 40).data);
  assert.deepEqual(tessPose('think', 0.3, true), tessPose('think', 0, true), 'movimento reduzido: parado');
  assert.equal(tessPose('answer', 0.25).lift > 2, true, 'answer: the cube rises');
  assert.equal(tessPose('tesseract', 1).mode, 'tesseract');
  const rows = halfBlocks(rasterTess(tessPose('answer', 1), 6, 6, { pixel: true }));
  assert.equal(rows.length, 3);
  for (const row of rows) assert.equal(row.map(s => s.text).join('').length, 6);
  assert.equal(canLeaveThink(0.3, false), false);
  assert.equal(canLeaveThink(0.8, false), true);
  assert.equal(canLeaveThink(0.3, true), true);
});

test('pixel: header, palette and tracks; markers have seen image in the last row of the box', () => {
  const six = encodeSixel(rasterTess(tessPose('answer', 1), 35, 40));
  assert.match(six, /^\x1bP0;1;0q"1;1;35;40#0;2;/);
  assert.ok(six.endsWith('\x1b\\'));
  assert.equal(six.split('-').length, 7, '40 lines = 7 tracks of 6');
  const slot = allocSlot();
  const lines = placeImage(slot, 'IMG', 4, 2);
  assert.equal(lines.length, 2);
  assert.ok(lines.every(l => l.length === 4));
  const out = expandMarkers(`a${lines[0]}b\nc${lines[1]}d`);
  assert.equal(out, 'a\x1b[4Cb\nc\x1b7\x1b[1AIMG\x1b8\x1b[4Cd');
  assert.equal(expandMarkers('sem imagem'), 'sem imagem');
});

test('terminal discovery: DA1 with 4 is pixel; cell and background come from responses', () => {
  assert.deepEqual(parseReplies('\x1b[6;20;10t\x1b]11;rgb:0c0c/0c0c/0c0c\x1b\\\x1b[?61;4;6;7c'), { sixel: true, cellHeight: 20, cellWidth: 10, background: 0x0C0C0C });
  assert.deepEqual(parseReplies('\x1b[?1;2c'), { sixel: false });
});

test('step brightness: sweep the text; reduced movement stays in a single color', () => {
  const a = shimmer('Waiting for the model', 0.5, false), b = shimmer('Waiting for the model', 1.2, false);
  assert.equal(a.map(s => s.text).join(''), 'Waiting for the model');
  assert.notDeepEqual(a.map(s => s.color), b.map(s => s.color));
  assert.equal(shimmer('x', 1, true).length, 1);
});

test('reduced movement with NO_COLOR, TERM=dumb or DATACUBE_REDUCE_MOTION', () => {
  assert.equal(prefersReducedMotion({}), false);
  assert.equal(prefersReducedMotion({ NO_COLOR: '' }), true);
  assert.equal(prefersReducedMotion({ TERM: 'dumb' }), true);
  assert.equal(prefersReducedMotion({ DATACUBE_REDUCE_MOTION: '1' }), true);
});

// --- Screen ----------------------------------------------------------------------------------------------------------

test('connected start: box with profile, user and tip; palette "/" filters and runs a record command', async () => {
  const srv = await fakeDatacube();
  const dir = tmp();
  const m = mount({ DATACUBE_HOST: srv.url, DATACUBE_TOKEN: TOKEN, DATACUBE_CONFIG_FILE: join(dir, 'cfg'), DATACUBE_HISTORY_FILE: join(dir, 'hist') });
  try {
    await until(() => m.frame().includes('Ask Tess'), 'tela inicial');
    const f = m.frame();
    assert.match(f, /Datacube CLI v/);
    assert.match(f, /Tess · workspace ws1/);
    assert.match(f, /ana@empresa\.com · http:\/\/127\.0\.0\.1/);
    assert.ok(f.includes(srv.url));
    assert.match(f, /[▀▄]/, 'Tess cube drawn');
    await m.type('/cat');
    await until(() => m.frame().includes('❯ /catalogs list'), 'paleta filtrada');
    assert.match(m.frame(), /Tab completes/);
    await m.enter();
    await until(() => /main\s+-/.test(m.frame()), 'saída de catalogs list');
    assert.ok(!m.frame().includes('Tab completa'), 'paleta fechou');
    assert.equal(JSON.parse(readFileSync(join(dir, 'hist'), 'utf8').trim()), '/catalogs list');
  } finally { m.view.unmount(); await srv.close(); }
});

test('Enter in a command that asks for full argument instead of spinning; Esc closes the palette', async () => {
  const srv = await fakeDatacube();
  const dir = tmp();
  const m = mount({ DATACUBE_HOST: srv.url, DATACUBE_TOKEN: TOKEN, DATACUBE_CONFIG_FILE: join(dir, 'cfg'), DATACUBE_HISTORY_FILE: join(dir, 'hist') });
  try {
    await until(() => m.frame().includes('Ask Tess'), 'tela inicial');
    await m.type('/schemas g');
    await until(() => m.frame().includes('❯ /schemas get'), 'paleta');
    await m.enter();
    await until(() => /^❯ \/schemas get\s*$/m.test(m.frame()), 'linha completada');
    m.view.stdin.write('\x1b');
    await until(() => m.frame().includes('? shortcuts'), 'rodapé de volta');
  } finally { m.view.unmount(); await srv.close(); }
});

test('SQL typed turns table with lines and time; /export csv saves result', async () => {
  const srv = await fakeDatacube();
  const dir = tmp();
  const m = mount({ DATACUBE_HOST: srv.url, DATACUBE_TOKEN: TOKEN, DATACUBE_CONFIG_FILE: join(dir, 'cfg'), DATACUBE_HISTORY_FILE: join(dir, 'hist') });
  try {
    await until(() => m.frame().includes('Ask Tess'), 'tela inicial');
    await m.type('SELECT status, count(*) AS pedidos FROM main.vendas.pedidos GROUP BY status');
    await m.enter();
    await until(() => m.frame().includes('2 rows'), 'resultado');
    assert.match(m.frame(), /entregue\s+1284/);
    assert.match(m.frame(), /NULL/);
    const save = srv.seen.find(r => r.url === '/v1/queries:save')!;
    assert.match(JSON.parse(save.body).sql, /FROM main\.vendas\.pedidos/);
    const file = join(dir, 'r.csv');
    await m.type(`/export csv ${file}`);
    await m.enter();
    await until(() => existsSync(file), 'csv gravado');
    assert.match(readFileSync(file, 'utf8'), /^status,pedidos\r\n/);
  } finally { m.view.unmount(); await srv.close(); }
});

test('free text goes to Tess: first agent, open conversation once, response with SQL', async () => {
  const srv = await fakeDatacube();
  const dir = tmp();
  const m = mount({ DATACUBE_HOST: srv.url, DATACUBE_TOKEN: TOKEN, DATACUBE_CONFIG_FILE: join(dir, 'cfg'), DATACUBE_HISTORY_FILE: join(dir, 'hist') });
  try {
    await until(() => m.frame().includes('Ask Tess'), 'tela inicial');
    await m.s.chooseAgent('ag1');
    await m.type('quais pedidos atrasados dependem do fornecedor Alfa?');
    await m.enter();
    await until(() => m.frame().includes('fornecedor Alfa.'), 'resposta da Tess');
    assert.match(m.frame(), /Tess · Operações/);
    assert.match(m.frame(), /sql/);assert.match(m.frame(), /SELECT count\(\*\) FROM pedidos/);
    await m.type('e da semana passada?');
    await m.enter();
    await until(() => srv.seen.filter(r => r.url.endsWith('/messages')).length === 2, 'segunda pergunta');
    assert.equal(srv.seen.filter(r => r.url === '/v1/tess-agents/ag1/conversations' && r.method === 'POST').length, 1, 'a conversa continua');
    await until(() => (m.frame().match(/Tess · Operações/g) ?? []).length === 2, 'segunda resposta');
    // Only the last answer takes the cube (3 lines of drawing); in full screen the header has already rolled out of the 24 lines window.
    await until(() => m.frame().split('\n').filter(l => /[▀▄]/.test(l)).length === 3, 'cubo só na última resposta');
  } finally { m.view.unmount(); await srv.close(); }
});

test('without profile: login asks address and token (masked), validates on the server and saves the profile', async () => {
  const srv = await fakeDatacube();
  const dir = tmp();
  const cfg = join(dir, 'cfg');
  const m = mount({ DATACUBE_CONFIG_FILE: cfg, DATACUBE_HISTORY_FILE: join(dir, 'hist'), HOME: dir, DATACUBE_PORT: '9' });
  try {
    await until(() => m.frame().includes('No profile configured'), 'tela de login');
    assert.match(m.frame(), /❯ 1\. In the browser/);
    m.view.stdin.write('2');
    await until(() => m.frame().includes('Installation address'), 'pergunta do endereço');
    for (let i = 0; i < 40; i++) m.view.stdin.write('\x7f');
    await m.type(srv.url);
    await m.enter();
    await until(() => m.frame().includes('Personal token'), 'pergunta do token');
    m.view.stdin.write(`\x1b[200~${'x'.repeat(120)}\r\n\x1b[201~`);
    await until(() => m.frame().includes('120 characters'), 'token colado mascarado numa linha');
    for (let i = 0; i < 130; i++) m.view.stdin.write('\x7f');
    await m.type('errado');
    await m.enter();
    await until(() => m.frame().includes('token rejected'), 'token rejected');
    await m.type(TOKEN);
    await until(() => m.frame().includes(`${TOKEN.length} characters`), 'token mascarado');
    assert.ok(!m.all().includes(TOKEN), 'token never appears on screen');
    await m.enter();
    await until(() => m.frame().includes('Signed in as ana@empresa.com'), 'login feito');
    const saved = readFileSync(cfg, 'utf8');
    assert.ok(saved.includes(`host = ${srv.url}`) && saved.includes(TOKEN));
    assert.match(m.frame(), /DEFAULT/);assert.match(m.frame(), /ws1/);
    assert.match(m.frame(), /Tess · workspace ws1\s+▀+\s+ana@empresa\.com · http/, 'after login the new header shows the connected state');
  } finally { m.view.unmount(); await srv.close(); }
});

test('installation out of the air: shows error and opens login; Esc cancels and commands ask /login', async () => {
  const dir = tmp();
  const cfg = join(dir, 'cfg');
  writeFileSync(cfg, '[DEFAULT]\nhost = http://127.0.0.1:9\ntoken = dcpat.x.y.z\n');
  const m = mount({ DATACUBE_CONFIG_FILE: cfg, DATACUBE_HISTORY_FILE: join(dir, 'hist') });
  m.s.reconnectIntervalMs = 20; m.s.reconnectLimitMs = 100; // the waiting 5 minutes is short on the test
  try {
    await until(() => m.frame().includes('How would you like to sign in?'), 'login após falha', 15000);
    assert.match(m.all(), /installation is unreachable/);
    m.view.stdin.write('\x1b');
    await until(() => m.frame().includes('Login cancelled'), 'cancelado');
    await m.type('select 1');
    await m.enter();
    await until(() => m.frame().includes('Use /login'), 'pede login');
  } finally { m.view.unmount(); }
});

test('completeHost: completes the schematic and refuses what is not address', () => {
  assert.equal(completeHost('datacube.empresa.com'), 'https://datacube.empresa.com');
  assert.equal(completeHost('127.0.0.1:8470'), 'http://127.0.0.1:8470');
  assert.equal(completeHost('localhost:8470/'), 'http://localhost:8470');
  assert.equal(completeHost('http://10.0.0.5:8470'), 'http://10.0.0.5:8470');
  assert.equal(completeHost('https://a:b@x.com'), undefined);
  assert.equal(completeHost('ftp://x.com'), undefined);
  assert.equal(completeHost(''), undefined);
});

test('installation on this computer: found by /readyz local port and suggested in login', async () => {
  const srv = await startFakeServer((req, res) => (req.url === '/readyz' ? json(res, 200, { ok: true }) : json(res, 404, problem(404, 'not_found'))));
  const port = new URL(srv.url).port;
  try {
    assert.equal(await findLocalInstallation({ DATACUBE_PORT: port }), srv.url);
    assert.equal(await findLocalInstallation({ DATACUBE_PORT: '9' }), null);
    // Installation by Datacube Setup on another port: the port comes from the state.json of the installation folder.
    const root = tmp();
    writeFileSync(join(root, 'state.json'), JSON.stringify({ schema: 1, version: '0.3.0', port: Number(port), project: `datacube-${port}`, installedAt: new Date(0).toISOString() }));
    assert.equal(await findLocalInstallation({ DATACUBE_ROOT: root }), srv.url);
    assert.equal(await findLocalInstallation({ DATACUBE_ROOT: root, DATACUBE_PORT: '9' }), null, 'DATACUBE_PORT vence');
    const dir = tmp();
    const m = mount({ DATACUBE_CONFIG_FILE: join(dir, 'cfg'), DATACUBE_HISTORY_FILE: join(dir, 'hist'), HOME: dir, DATACUBE_PORT: port });
    try {
      await until(() => m.frame().includes(`Found an installation on this computer: ${srv.url}`), 'sugestão da instalação local');
      m.view.stdin.write('2');
      await until(() => m.frame().includes(`❯ ${srv.url}`), 'endereço já preenchido');
    } finally { m.view.unmount(); }
  } finally { await srv.close(); }
});

test('login by browser: OIDC with PKCE on your own installation, create a personal token and record in profile', async () => {
  let authorize: URL | undefined;
  let created: Record<string, unknown> | undefined;
  const srv = await startFakeServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const origin = `http://${req.headers.host}`;
    if (url.pathname === '/auth/identity/.well-known/openid-configuration') return json(res, 200, { issuer: `${origin}/auth/identity`, authorization_endpoint: `${origin}/auth/identity/auth`, token_endpoint: `${origin}/auth/identity/token` });
    if (url.pathname === '/auth/identity/auth') {
      authorize = url;
      const back = new URL(url.searchParams.get('redirect_uri')!);
      back.search = new URLSearchParams({ code: 'codigo-1', state: url.searchParams.get('state')! }).toString();
      res.writeHead(302, { location: back.toString() }); res.end(); return;
    }
    if (url.pathname === '/auth/identity/token') {
      const form = new URLSearchParams(req.body);
      assert.equal(form.get('client_id'), 'datacube-cli');
      assert.equal(form.get('code'), 'codigo-1');
      const challenge = createHash('sha256').update(form.get('code_verifier')!).digest('base64url');
      assert.equal(challenge, authorize!.searchParams.get('code_challenge'), 'PKCE confere');
      const payload = Buffer.from(JSON.stringify({ nonce: authorize!.searchParams.get('nonce'), azp: 'datacube-cli' })).toString('base64url');
      return json(res, 200, { id_token: `h.${payload}.s` });
    }
    if (url.pathname === '/v1/access-tokens' && req.method === 'POST') {
      assert.equal(req.headers.authorization, `Bearer h.${Buffer.from(JSON.stringify({ nonce: authorize!.searchParams.get('nonce'), azp: 'datacube-cli' })).toString('base64url')}.s`);
      assert.ok(req.headers['idempotency-key']);
      created = JSON.parse(req.body);
      return json(res, 201, { token: { id: 't1' }, secret: TOKEN, replayed: false });
    }
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return json(res, 401, problem(401, 'unauthenticated'));
    if (url.pathname === '/v1/session') return json(res, 200, session);
    return json(res, 404, problem(404, 'not_found'));
  });
  const dir = tmp();
  const cfg = join(dir, 'cfg');
  const m = mount({ DATACUBE_CONFIG_FILE: cfg, DATACUBE_HISTORY_FILE: join(dir, 'hist'), HOME: dir, DATACUBE_PORT: '9' });
  // Fake browser: follows the redirection of the login screen to the local CLI port.
  let opened = '';
  m.s.open = url => { opened = url; void fetch(url).then(r => r.text()); };
  try {
    await until(() => m.frame().includes('How would you like to sign in?'), 'escolha do login');
    await m.enter();
    await until(() => m.frame().includes('Installation address'), 'pergunta do endereço');
    await m.type(srv.url.replace('http://', ''));
    await m.enter();
    await until(() => m.frame().includes('Signed in as ana.'), 'login pelo navegador (sem diretório de nomes, fica o código)', 10000);
    assert.equal(authorize!.searchParams.get('client_id'), 'datacube-cli');
    assert.match(authorize!.searchParams.get('redirect_uri')!, /^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    assert.equal(authorize!.searchParams.get('code_challenge_method'), 'S256');
    assert.match(String(created!.name), /^Datacube CLI · /);
    assert.equal((created!.scopes as unknown[]).length, 8);
    assert.ok(readFileSync(cfg, 'utf8').includes(TOKEN));
    assert.ok(!m.all().includes(TOKEN), 'token never appears on screen');
    assert.match(opened, /^http:\/\/127\.0\.0\.1:\d+\/login\/[\w-]+$/, 'browser gets a short link');
  } finally { m.view.unmount(); await srv.close(); }
});

/** False installation (only `fetch`): `/auth/state` with or without `cliLogin` and `/v1/session` that only accepts the given token. */
function oneClickHost(opts: { cliLogin?: boolean; accept?: string } = {}) {
  const calls: string[] = [];
  const fake = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input)); calls.push(url.pathname);
    if (url.pathname === '/auth/state') return new Response(JSON.stringify({ authenticated: false, ...(opts.cliLogin === false ? {} : { cliLogin: true }) }), { status: 200 });
    if (url.pathname === '/v1/session') return new Response('{}', { status: (init?.headers as Record<string, string>)?.authorization === `Bearer ${opts.accept ?? TOKEN}` ? 200 : 401 });
    return new Response('', { status: 404 });
  }) as typeof fetch;
  return { fake, calls };
}
/** Fake browser: Follow the short link to `#/cli-login` and return the parameters that the screen would receive. */
async function openedParams(url: string): Promise<{ port: string; state: string; computer: string }> {
  const r = await fetch(url, { redirect: 'manual' });
  const target = new URL(r.headers.get('location')!);
  assert.equal(target.origin, 'http://dc.test');
  assert.match(target.hash, /^#\/cli-login\?/);
  const q = new URLSearchParams(target.hash.split('?')[1]);
  return { port: q.get('port')!, state: q.get('state')!, computer: q.get('computer')! };
}
const postForm = (port: string, fields: Record<string, string>) =>
  fetch(`http://127.0.0.1:${port}/callback`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields) });

test('One-click login: wrong state is refused, the right delivers the token once', async () => {
  const { browserLogin } = await import('../src/interactive/browser-login.ts');
  const { fake, calls } = oneClickHost();
  let params!: Awaited<ReturnType<typeof openedParams>>;
  const done = browserLogin('http://dc.test', { fetch: fake, open: url => { void openedParams(url).then(p => { params = p; }); } });
  await until(() => Boolean(params), 'link aberto');
  assert.ok(params.computer.length <= 64);
  assert.equal((await postForm(params.port, { state: 'x'.repeat(43), token: TOKEN })).status, 400, 'state errado');
  const ok = await postForm(params.port, { state: params.state, token: TOKEN, name: 'Datacube CLI · pc', expiresAt: '2030-01-01T00:00:00.000Z' });
  assert.equal(ok.status, 200);
  assert.match(await ok.text(), /Ready/);
  assert.deepEqual(await done, { token: TOKEN, name: 'Datacube CLI · pc', expiresAt: '2030-01-01T00:00:00.000Z' });
  assert.ok(!calls.includes('/auth/identity/.well-known/openid-configuration'), 'did not use OIDC');
  await postForm(params.port, { state: params.state, token: TOKEN }).then(r => assert.equal(r.status, 400, 'segundo POST'), () => { /* door already closed: also worth */ });
});

test('One-click login: access_denied ends with refusal', async () => {
  const { browserLogin } = await import('../src/interactive/browser-login.ts');
  const { fake } = oneClickHost();
  let params!: Awaited<ReturnType<typeof openedParams>>;
  const done = browserLogin('http://dc.test', { fetch: fake, open: url => { void openedParams(url).then(p => { params = p; }); } });
  const refused = assert.rejects(done, /sign-in was refused.*access_denied/i);
  await until(() => Boolean(params), 'link aberto');
  assert.equal((await postForm(params.port, { state: params.state, error: 'access_denied' })).status, 400);
  await refused;
});

test('One-click login: token that /v1/session refuses is not accepted', async () => {
  const { browserLogin } = await import('../src/interactive/browser-login.ts');
  const { fake } = oneClickHost({ accept: 'outro-token' });
  let params!: Awaited<ReturnType<typeof openedParams>>;
  const done = browserLogin('http://dc.test', { fetch: fake, open: url => { void openedParams(url).then(p => { params = p; }); } });
  const refused = assert.rejects(done, /did not accept the token/);
  await until(() => Boolean(params), 'link aberto');
  assert.equal((await postForm(params.port, { state: params.state, token: TOKEN })).status, 400);
  await refused;
});

test('installation without cliLogin falls on OIDC reserve', async () => {
  const { browserLogin } = await import('../src/interactive/browser-login.ts');
  const { fake, calls } = oneClickHost({ cliLogin: false });
  await assert.rejects(browserLogin('http://dc.test', { fetch: fake, open: () => assert.fail('não pode abrir o navegador') }), /Could not find installation login/i);
  assert.ok(calls.includes('/auth/identity/.well-known/openid-configuration'));
});

test('installation that doesn\'t know CLI: warns and doesn\'t open the browser', async () => {
  const { browserLogin } = await import('../src/interactive/browser-login.ts');
  const srv = await startFakeServer((req, res) => {
    const origin = `http://${req.headers.host}`;
    if (req.url.startsWith('/auth/identity/.well-known')) return json(res, 200, { authorization_endpoint: `${origin}/auth/identity/auth`, token_endpoint: `${origin}/auth/identity/token` });
    res.writeHead(400, { 'content-type': 'text/html' }); res.end('Sign-in could not be completed');
  });
  try {
    await assert.rejects(browserLogin(srv.url, { open: () => assert.fail('não pode abrir o navegador') }), /does not support CLI browser sign-in.*option 2/);
  } finally { await srv.close(); }
});

test('login by browser refuses installation whose login points to another server', async () => {
  const { browserLogin } = await import('../src/interactive/browser-login.ts');
  const srv = await startFakeServer((_req, res) => json(res, 200, { authorization_endpoint: 'https://outro.exemplo/auth', token_endpoint: 'https://outro.exemplo/token' }));
  try {
    await assert.rejects(browserLogin(srv.url, { open: () => assert.fail('não pode abrir o navegador') }), /another server/);
  } finally { await srv.close(); }
});

test('out of the air or slow: message in English, with what to do', () => {
  assert.match(unreachableMessage('http://127.0.0.1:8470', new Error('http://127.0.0.1:8470: connection failure The operation was aborted due to timeout')), /did not respond within 30 seconds.*\/login again/);
  assert.match(unreachableMessage('http://127.0.0.1:8470', new Error('connect ECONNREFUSED 127.0.0.1:8470')), /No response from http:\/\/127\.0\.0\.1:8470.*datacube up/);
});

test('Slow installation: the conference waits more than 8 s (up to 30 s) and connects', { timeout: 30_000 }, async () => {
  const srv = await startFakeServer((req, res) => {
    if (req.url === '/v1/session') { setTimeout(() => json(res, 200, session), 9_000); return; }
    json(res, 404, problem(404, 'not_found'));
  });
  try {
    const s = new Session({ DATACUBE_HOST: srv.url, DATACUBE_TOKEN: TOKEN, DATACUBE_CONFIG_FILE: join(tmp(), 'cfg') }, run);
    const r = await s.connect();
    assert.equal(r.status, 'ready');
  } finally { await srv.close(); }
});

test('Tess delaying: the question is not cut in 8 s or 30 s; Esc stops waiting', { timeout: 30_000 }, async () => {
  const { TESS_TIMEOUT_MS } = await import('../src/interactive/session.ts');
  assert.ok(TESS_TIMEOUT_MS >= 5 * 60_000);
  let asked = 0;
  const srv = await startFakeServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return json(res, 401, problem(401, 'unauthenticated'));
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/v1/session') return json(res, 200, session);
    if (url.pathname === '/v1/tess-agents' && req.method === 'GET') return json(res, 200, { items: [{ ref: { kind: 'tess_agent', id: 'ag1' }, revision: 3, definition: { name: 'Operações' } }], nextCursor: null });
    if (url.pathname === '/v1/tess-agents/ag1') return json(res, 200, { ref: { id: 'ag1' }, revision: 3 }, { etag: '"3"' });
    if (url.pathname === '/v1/tess-agents/ag1/conversations' && req.method === 'POST') return json(res, 201, { id: 'c1' });
    if (url.pathname === '/v1/tess-agents/ag1/conversations/c1') return json(res, 200, { id: 'c1' }, { etag: '"1"' });
    if (url.pathname.endsWith('/messages')) { asked++; return; }   // never responds
    json(res, 404, problem(404, 'not_found'));
  });
  const dir = tmp();
  const m = mount({ DATACUBE_HOST: srv.url, DATACUBE_TOKEN: TOKEN, DATACUBE_CONFIG_FILE: join(dir, 'cfg'), DATACUBE_HISTORY_FILE: join(dir, 'hist') });
  try {
    await until(() => m.frame().includes('Ask Tess'), 'tela inicial');
    await m.s.chooseAgent('ag1');
    await m.type('quantos pedidos?');
    await m.enter();
    await until(() => m.frame().includes('Tess is preparing') && asked === 1, 'Tess pensando');
    assert.match(m.frame(), /esc to interrupt/);
    m.view.stdin.write('\x1b');
    await until(() => m.frame().includes('requested cancellation'), 'Esc');
    assert.equal(asked, 1, 'the question was not repeated');
  } finally { m.view.unmount(); await srv.close(); }
});

test('installation restarting (503): turns busy, does not request login or says token refused', async () => {
  const srv = await startFakeServer((req, res) => { json(res, 503, problem(503, 'unavailable')); });
  try {
    const dir = tmp();
    const cfg = join(dir, 'cfg');
    writeFileSync(cfg, `[DEFAULT]\nhost = ${srv.url}\ntoken = dcpat.x.y.z\n`);
    const s = new Session({ DATACUBE_CONFIG_FILE: cfg }, run);
    assert.equal((await s.connect()).status, 'busy');
    const m = mount({ DATACUBE_CONFIG_FILE: cfg, DATACUBE_HISTORY_FILE: join(dir, 'hist') });
    m.s.reconnectIntervalMs = 20; m.s.reconnectLimitMs = 100;
    try {
      await until(() => m.all().includes('Datacube is restarting · reconnecting…'), 'status de reconexão');
      await until(() => m.frame().includes('restarting or busy. Try again in a few seconds'), 'aviso de reinício', 15000);
      assert.ok(!m.all().includes('token rejected'));
      assert.ok(!m.all().includes('How would you like to sign in?'));
    } finally { m.view.unmount(); }
  } finally { await srv.close(); }
});
