// OBO Apps: closed list of scopes, routes each releases (and only them), refuses everything else in App token and runtime header.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import {Readable} from 'node:stream';
import {Refusal} from '@datacube/contracts-ts';
import {assertApiRoute} from '../../src/api-token-policy.ts';
import {apiTokenRoutes} from '../../src/api-token-routes.ts';
import {proxyAppHttp} from '../../src/hosted-apps/http-proxy.ts';
import {normalizeUserScopes,userAuthorizationRoutes,userAuthorizationScopes,userScopeAllowsRoute} from '../../src/hosted-apps/user-scopes.ts';

const credential=(userScopes:string[])=>({id:'c',workspaceId:'ws',subjectId:'ana',subjectKind:'human' as const,scopes:[],issuedAt:0,expiresAt:1,accessMode:'app-user' as const,issuerRef:'app',userScopes});
const forbidden=(e:unknown)=>e instanceof Refusal&&e.status===403;

test('OBO: closed and minimal list; any scope outside it is refused',()=>{
 assert.deepEqual([...userAuthorizationScopes],['sql','catalog.read','files.read']);
 assert.deepEqual(normalizeUserScopes(['files.read','sql','sql']),['sql','files.read']);
 for(const bad of [['admin'],['files.write'],['sql','*'],'sql',null,undefined,[1],['sql','catalog.read','files.read','sql']])assert.equal(normalizeUserScopes(bad),null,JSON.stringify(bad));
});
test('OBO: Each scope releases only routes that exist, and catalog and files only read',()=>{
 const known=new Set(apiTokenRoutes.map(([method,path])=>method+' '+path));
 for(const [scope,routes] of Object.entries(userAuthorizationRoutes))for(const route of routes){
  assert.ok(known.has(route),`${scope}: nonexistent route ${route}`);
  if(scope!=='sql')assert.ok(route.startsWith('GET '),`${scope} only reads: ${route}`);
 }
 assert.equal(userScopeAllowsRoute(['sql'],'POST','/v1/queries'),true);
 assert.equal(userScopeAllowsRoute(['catalog.read'],'POST','/v1/queries'),false);
 assert.equal(userScopeAllowsRoute([],'GET','/v1/catalogs'),false);
});
test('OBO: App token only passes through the routes of effective scopes; everything else is 403',()=>{
 const sql=credential(['sql']),cat=credential(['catalog.read']),all=credential([...userAuthorizationScopes]);
 assertApiRoute(sql,'POST','/v1/queries');assertApiRoute(cat,'GET','/v1/catalogs/workspace/schemas?limit=5');assertApiRoute(all,'GET','/v1/volumes/abc/entries');
 for(const [c,method,url] of [
  [sql,'GET','/v1/catalogs'],[cat,'POST','/v1/queries'],[cat,'PUT','/v1/catalogs/workspace'],[cat,'DELETE','/v1/catalogs/workspace'],[all,'POST','/v1/volumes/abc/uploads'],[all,'DELETE','/v1/volumes/abc/entries'],
  [all,'GET','/v1/hosted-apps'],[all,'PUT','/v1/hosted-apps/x/user-authorization/consent'],[all,'GET','/v1/hosted-apps/x/user-authorization'],[all,'POST','/v1/access-tokens'],[all,'GET','/v1/access-tokens'],
  [all,'GET','/v1/service-principals'],[all,'GET','/v1/workspace-users'],[all,'GET','/v1/git-credentials'],[all,'GET','/v1/secret-scopes'],[all,'POST','/v1/sql-commands'],[all,'GET','/v1/internal/x'],
  [all,'GET','/v1/nao-existe'],[all,'GET','/v1/catalogs/%2e%2e/x'],[credential([]),'GET','/v1/catalogs'],[credential(['admin']),'GET','/v1/catalogs'],
 ] as const)assert.throws(()=>assertApiRoute(c,method,url),forbidden,`${method} ${url}`);
});
test('OBO: the token header goes to the App, the client\'s header never',async()=>{
 const seen:http.IncomingHttpHeaders[]=[];
 const server=http.createServer((req,res)=>{seen.push(req.headers);res.writeHead(200,{'content-type':'text/plain'});res.end('ok');});
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const port=(server.address() as net.AddressInfo).port;
 try{
  const run=async(extra?:Record<string,string>)=>{
   const socket=net.connect(port,'127.0.0.1');await new Promise(resolve=>socket.once('connect',resolve));
   const sent:{code?:number}={};
   const reply:any={header(){return reply;},code(code:number){sent.code=code;return reply;},send(stream:Readable){stream.resume();return reply;},raw:{once(){}}};
   const request:any={method:'GET',headers:{accept:'*/*','x-datacube-user-token':'dcpat.forjado','authorization':'Bearer cliente'},body:undefined};
   await proxyAppHttp(request,reply,socket,'/',  '',undefined,undefined,extra);
   socket.destroy();
  };
  await run();
  await run({'x-datacube-user-token':'dcpat.real'});
  assert.equal(seen[0]!['x-datacube-user-token'],undefined,'client does not set header');
  assert.equal(seen[0]!.authorization,undefined,'the client\'s authorization does not pass');
  assert.equal(seen[1]!['x-datacube-user-token'],'dcpat.real');
 }finally{server.close();}
});
