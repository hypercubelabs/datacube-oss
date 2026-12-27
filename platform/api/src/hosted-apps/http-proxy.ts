import http from 'node:http';
import {Transform} from 'node:stream';
import {Refusal} from '@datacube/contracts-ts';
import type {FastifyReply,FastifyRequest} from 'fastify';
import {appRequestCookies,appResponseCookies} from './app-cookies.ts';
import type {AppHttpLease} from './http-lease.ts';
const maxReply=16<<20;
const safeRequestHeaders=['accept','accept-language','content-type','if-none-match','if-modified-since','range','last-event-id'] as const;
const safeResponseHeaders=['content-type','content-language','content-encoding','etag','last-modified','accept-ranges','content-range'] as const;
function relativeLocation(value:string,prefix:string){
 let parsed:URL;try{parsed=new URL(value,'http://app.invalid/');}catch{return undefined;}
 if(parsed.origin!=='http://app.invalid'||!parsed.pathname.startsWith('/')||parsed.pathname.startsWith('//'))return undefined;
 return prefix+parsed.pathname+parsed.search+parsed.hash;
}
/** Autoridade/origem checked before channel. In isolated mode only App cookies pass; dc_* stays in API. */
export function proxyAppHttp(r:FastifyRequest,reply:FastifyReply,socket:import('node:net').Socket,path:string,prefix:string,isolated?:{host:string;origin:string},lease?:AppHttpLease,extraHeaders?:Record<string,string>){
 return new Promise<void>((resolve,reject)=>{
  const headers:Record<string,string>={connection:'close',host:isolated?.host??'app.local'};
  for(const name of safeRequestHeaders){const value=r.headers[name];if(typeof value==='string')headers[name]=value;}
  if(isolated){
   const cookie=appRequestCookies(r.headers.cookie);if(cookie)headers.cookie=cookie;
   if(r.headers.origin===isolated.origin)headers.origin=isolated.origin;
   for(const name of ['x-xsrftoken','x-xsrf-token']){const value=r.headers[name];if(typeof value==='string'&&value.length<=4096)headers[name]=value;}
  }
  // Server headers (e.g. token OBO from the App); the client never gets defini-los because only the above secure list is copied.
  if(extraHeaders)Object.assign(headers,extraHeaders);
  const body=Buffer.isBuffer(r.body)?r.body:undefined;
  if(body)headers['content-length']=String(body.length);
  const upstream=http.request({method:r.method,path,headers,createConnection:()=>socket},response=>{response.pause();void(async()=>{
   if(lease)await lease.activate();
   for(const name of safeResponseHeaders){const value=response.headers[name];if(typeof value==='string')reply.header(name,value);}
   if(isolated){const cookies=appResponseCookies(response.headers['set-cookie']);if(cookies.length)reply.header('set-cookie',cookies);}
   const location=typeof response.headers.location==='string'?relativeLocation(response.headers.location,prefix):undefined;
   if(location)reply.header('location',location);
   const code=response.statusCode??502;
   if(code<200||code>=600||code>=300&&code<400&&code!==304&&!location){
    response.destroy();reject(new Refusal(503,'dependency_unavailable'));return;
   }
   let length=0;
   const limited=new Transform({transform(chunk:Buffer,_encoding,done){length+=chunk.length;done(length>maxReply?new Error('app_response_limit'):null,chunk);}});
   response.on('error',error=>limited.destroy(error));
   limited.once('close',()=>response.destroy());
   if(lease&&response.headers['content-type']?.split(';')[0]?.trim().toLowerCase()==='text/event-stream'){
    upstream.setTimeout(0);socket.setTimeout(0);reply.header('x-accel-buffering','no');
    // Fastify fixed connectionTimeout=30s. Only this authorized response uses the leaase instead of idle.
    const downstream=reply.raw.socket,previousTimeout=downstream?.timeout??0;
    downstream?.setTimeout(0);
    reply.raw.once('finish',()=>{if(downstream&&!downstream.destroyed)downstream.setTimeout(previousTimeout);});
   }
   reply.code(code).send(response.pipe(limited));resolve();
  })().catch(error=>{response.destroy();reject(error);});});
  const cancel=()=>upstream.destroy();
  reply.raw.once('close',cancel);
  upstream.on('error',()=>reject(new Refusal(503,'dependency_unavailable')));
  upstream.setTimeout(20000,cancel);upstream.end(body);
 });
}
