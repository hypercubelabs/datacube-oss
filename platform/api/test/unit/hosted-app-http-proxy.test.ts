// Wire privacy: small HTTP fixture, no additional product API/dispatcher/PostgreSQL.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {connect} from 'node:net';
import Fastify from 'fastify';
import {Refusal} from '@datacube/contracts-ts';
import {proxyAppHttp} from '../../src/hosted-apps/http-proxy.ts';

test('HTTP Apps: Private headers do not reach the process; cookies/politic/external process redirect do not reach the browser',async()=>{
 let received:http.IncomingHttpHeaders={},body='',receivedPath='';
 const backend=http.createServer(async(req,res)=>{
  received=req.headers;receivedPath=req.url??'';body='';for await(const part of req)body+=part;
  const location=req.url==='/external'?'https://example.invalid/':req.url==='/broken'?'http://[':req.url==='/redirect'?'/assets/main.js':undefined;
  res.writeHead(location?302:200,{'content-type':'text/plain','set-cookie':'injected=bad; Domain=localhost','content-security-policy':"default-src *",'access-control-allow-origin':'*',...(location?{location}:{})});res.end('own response');
 });
 await new Promise<void>(resolve=>backend.listen(0,'127.0.0.1',resolve));
 const port=(backend.address() as {port:number}).port,app=Fastify();
 app.removeAllContentTypeParsers();app.addContentTypeParser('*',{parseAs:'buffer'},(_r,b,done)=>done(null,b));
 app.setErrorHandler((error,_r,reply)=>reply.code(error instanceof Refusal?error.status:500).send({error:'refused'}));
 app.all('/proxy/*',async(r,reply)=>{
  const socket=connect(port,'127.0.0.1');
  try{await proxyAppHttp(r,reply,socket,r.url.slice('/proxy'.length),'');return reply;}catch(error){socket.destroy();throw error;}
 });
 try{
  const response=await app.inject({method:'POST',url:'/proxy/assets/own.js?x=1',payload:'own payload',headers:{'content-type':'text/plain',accept:'text/plain',cookie:'dc_app_8470_own=private','authorization':'Bearer private','x-datacube-csrf':'private','x-forwarded-host':'127.0.0.1:8470',origin:'http://127.0.0.1:8470'}});
  assert.equal(response.statusCode,200);assert.equal(response.body,'own response');assert.equal(body,'own payload');assert.equal(receivedPath,'/assets/own.js?x=1');
  assert.equal(received.host,'app.local');assert.equal(received.accept,'text/plain');
  for(const name of ['cookie','authorization','x-datacube-csrf','x-forwarded-host','origin'])assert.equal(received[name],undefined);
  for(const name of ['set-cookie','content-security-policy','access-control-allow-origin'])assert.equal(response.headers[name],undefined);
  assert.equal((await app.inject('/proxy/redirect')).headers.location,'/assets/main.js');
  for(const path of ['/external','/broken']){const denied=await app.inject('/proxy'+path);assert.equal(denied.statusCode,503);assert.equal(denied.headers.location,undefined);}
 }finally{await app.close();await new Promise<void>((resolve,reject)=>backend.close(error=>error?reject(error):resolve()));}
});
