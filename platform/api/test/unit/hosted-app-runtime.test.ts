// Real HTTP border of tickets/cookies/Origin; explicit authorization port, without additional product PostgreSQL.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {connect} from 'node:net';
import Fastify from 'fastify';
import {Refusal} from '@datacube/contracts-ts';
import type {Principal} from '@datacube/contracts-ts';
import {createAppsOrigin} from '@datacube/installation';
import {createAppAccess} from '../../src/hosted-apps/access.ts';
import {registerAppHttpRuntime} from '../../src/hosted-apps/runtime.ts';
const id='12345678-1234-5678-9012-123456789abc',hex=id.replaceAll('-','');
const principal:Principal={tenantId:'own',workspaceId:'default',subjectId:'viewer',subjectKind:'human',groups:[],purpose:'interactive',sessionExpiresAt:new Date(Date.now()+3_600_000).toISOString()};
async function fixture(isolated:boolean,responseCookies?:string[]){
 let connections=0,headers:http.IncomingHttpHeaders={};
 const backend=http.createServer((req,res)=>{headers=req.headers;res.setHeader('content-type','text/plain');if(responseCookies)res.setHeader('set-cookie',responseCookies);res.end('APP '+req.url);});
 await new Promise<void>(resolve=>backend.listen(0,'127.0.0.1',resolve));
 const port=(backend.address() as {port:number}).port,origins=isolated?createAppsOrigin('http://127.0.0.1:8470'):null;
 const access=createAppAccess(Buffer.alloc(32,4),async v=>v.id===id&&v.principal.workspaceId==='default'&&v.deployment==='deployment');
 const app=Fastify();app.setErrorHandler((error,_r,reply)=>reply.code(error instanceof Refusal?error.status:500).send({error:'refused'}));
 registerAppHttpRuntime(app,access,origins,{info:async()=>{throw Error('unused');},connect:async target=>{connections++;assert.deepEqual(target,{tenant:'own',workspace:'default',app:id,deployment:'deployment'});return connect(port,'127.0.0.1');}});
 return {app,access,origins,connections:()=>connections,headers:()=>headers,async close(){await app.close();await new Promise<void>((resolve,reject)=>backend.close(error=>error?reject(error):resolve()));}};
}
test('Apps: unique and unique bootstrap; host-only cookie; HTTP absolute maintains authority and ambiguous Origin/cookie refusal',async()=>{
 const f=await fixture(true),origin=f.origins!,host=origin.host(id),prefix=origin.prefix(id);
 try{
  const issued=f.access.issue(principal,'own-app',id,'deployment'),ticket=issued.ticket;
  const enter=await f.app.inject({url:'/apps-runtime/enter?ticket='+ticket,headers:{host:'127.0.0.1:8470'}});
  assert.equal(enter.statusCode,303);assert.ok(enter.headers.location===origin.origin(id)+'/_dc/bootstrap?ticket='+ticket);assert.equal(enter.headers['set-cookie'],undefined);
  for(const path of ['/_dc%2fbootstrap','/%5fdc/bootstrap'])assert.equal((await f.app.inject({url:prefix+path+'?ticket='+ticket,headers:{host}})).statusCode,404);
  assert.equal((await f.app.inject({url:prefix+'/_dc/bootstrap?ticket='+ticket,headers:{host:'127.0.0.1:8470'}})).statusCode,404);
  const boot=await f.app.inject({url:prefix+'/_dc/bootstrap?ticket='+ticket,headers:{host}});
  assert.equal(boot.statusCode,303);assert.equal(boot.headers.location,'/');assert.equal(boot.headers['referrer-policy'],'no-referrer');
  const setCookie=String(boot.headers['set-cookie']);assert.match(setCookie,/; Path=\/; HttpOnly; SameSite=Lax; Max-Age=[1-9]/);assert.ok(!/Domain=/i.test(setCookie));
  const cookie=setCookie.split(';')[0]!;
  assert.equal((await f.app.inject({url:prefix+'/_dc/bootstrap?ticket='+ticket,headers:{host}})).statusCode,404);
  for(const path of ['/assets/main.js','/v1/private','/auth/state']){
   const result=await f.app.inject({url:prefix+path,headers:{host,cookie:cookie+'; dc_session_8470=private',authorization:'Bearer private'}});
   assert.equal(result.statusCode,200);assert.equal(result.body,'APP '+path);assert.match(String(result.headers['content-security-policy']),/allow-same-origin/);assert.equal(f.headers().cookie,undefined);assert.equal(f.headers().authorization,undefined);
  }
  const calls=f.connections();
  for(const headers of [{cookie:cookie+'; '+cookie},{cookie,origin:'null'},{cookie,origin:'http://127.0.0.1:8470'},{cookie:''}])assert.equal((await f.app.inject({url:prefix+'/',headers:{host,...headers}})).statusCode,404);
  assert.equal((await f.app.inject({method:'POST',url:prefix+'/callback',headers:{host,cookie}})).statusCode,404);
  assert.equal(f.connections(),calls);
  assert.equal((await f.app.inject({method:'POST',url:prefix+'/callback',headers:{host,cookie,origin:origin.origin(id)}})).statusCode,200);
 }finally{await f.close();}
});

test('Insulated Apps: XSRF and own cookie work without transporting private session or accepting cookie between hosts',async()=>{
 const f=await fixture(true,['_streamlit_xsrf=own-xsrf; Path=/; SameSite=Lax','own=state; Path=/; HttpOnly; SameSite=Strict','dc_session_8470=bad; Path=/','DC_APP_other=bad; Path=/','injected=bad; Domain=localhost; Path=/','scoped=bad; Path=/other','cross=bad; SameSite=None; Secure','__Host-invalid=bad; Path=/','malformed=bad; Priority=High']);
 try{
  const origins=f.origins!,issued=f.access.issue(principal,'own-app',id,'deployment');
  const session=await f.access.redeem(issued.ticket,'origin',hex,'own-proof');
  const cookie=origins.cookieName(id)+'='+session.token;
  const result=await f.app.inject({method:'POST',url:origins.prefix(id)+'/upload',payload:'own-file',headers:{host:origins.host(id),origin:origins.origin(id),cookie:cookie+'; dc_session_8470=private; DC_CSRF=private; _streamlit_xsrf=own-xsrf; own=state','x-xsrftoken':'own-xsrf','content-type':'text/plain',authorization:'Bearer private','x-datacube-csrf':'private','x-forwarded-host':'private'}});
  assert.equal(result.statusCode,200);assert.equal(f.headers().host,origins.host(id));assert.equal(f.headers().origin,origins.origin(id));
  assert.equal(f.headers().cookie,'_streamlit_xsrf=own-xsrf; own=state');assert.equal(f.headers()['x-xsrftoken'],'own-xsrf');
  for(const name of ['authorization','x-datacube-csrf','x-forwarded-host'])assert.equal(f.headers()[name],undefined);
  assert.deepEqual(result.headers['set-cookie'],['_streamlit_xsrf=own-xsrf; Path=/; SameSite=Lax','own=state; Path=/; SameSite=Strict; HttpOnly']);
  const before=f.connections();
  assert.equal((await f.app.inject({method:'POST',url:origins.prefix(id)+'/upload',headers:{host:origins.host(id),origin:'http://127.0.0.1:8470',cookie}})).statusCode,404);assert.equal(f.connections(),before);
 }finally{await f.close();}
});
test('Apps: legacy path keeps opaque session and CORS null, separated from source mode',async()=>{
 const f=await fixture(false);
 try{
  const issued=f.access.issue(principal,'own-app',id,'deployment');
  const enter=await f.app.inject('/apps-runtime/enter?ticket='+issued.ticket);
  assert.equal(enter.statusCode,303);assert.match(String(enter.headers.location),/^\/apps-runtime\/s\/[A-Za-z0-9_-]{43}\/$/);
  const result=await f.app.inject({url:String(enter.headers.location),headers:{origin:'null'}});
  assert.equal(result.statusCode,200);assert.equal(result.headers['access-control-allow-origin'],'null');assert.ok(!String(result.headers['content-security-policy']).includes('allow-same-origin'));
 }finally{await f.close();}
});
