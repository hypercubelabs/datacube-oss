import type { FastifyReply, FastifyRequest } from 'fastify';
import { problem, Refusal } from '@datacube/contracts-ts';
import type { TessAgentMessageEvent } from '@datacube/contracts-ts';

/** Content can only come from the caller after commit + authorized rereading. */
export function tessMessageStream(request:FastifyRequest,reply:FastifyReply){
 const controller=new AbortController();let started=false;
 const close=()=>{if(!reply.raw.writableEnded)controller.abort(new DOMException('Disconnected','AbortError'));};
 reply.raw.on('close',close);request.raw.on('aborted',close);
 const send=(event:TessAgentMessageEvent)=>{
  controller.signal.throwIfAborted();
  const frame=`data: ${JSON.stringify(event)}\n\n`;
  if(Buffer.byteLength(frame)>1024*1024)throw new Refusal(429,'quota_exceeded');
  if(!started){
   started=true;reply.hijack();
   for(const [name,value] of Object.entries(reply.getHeaders()))if(value!==undefined)reply.raw.setHeader(name,value);
   reply.raw.writeHead(200,{'content-type':'text/event-stream; charset=utf-8','cache-control':'no-store','x-accel-buffering':'no'});
  }
  // There is no more than four progresses + a limited message; never line up tokens or outbound.
  reply.raw.write(frame);
 };
 const heartbeat=setInterval(()=>{if(started&&!reply.raw.destroyed&&!controller.signal.aborted)reply.raw.write(': keep-alive\n\n');},10000);
 heartbeat.unref();
 return {
  signal:controller.signal,
  progress:(stage:Extract<TessAgentMessageEvent,{type:'progress'}>['stage'])=>send({type:'progress',stage}),
  finish:(message:Extract<TessAgentMessageEvent,{type:'message'}>['message'])=>{send({type:'message',message});send({type:'done'});reply.raw.end();},
  fail(error:unknown){
   if(controller.signal.aborted||reply.raw.destroyed)return;
   if(!started)throw error;
   const refusal=error instanceof Refusal?error:new Refusal(503,'dependency_unavailable');
   send({type:'error',problem:problem(refusal.status,refusal.code,request.id)});reply.raw.end();
  },
  dispose(){clearInterval(heartbeat);reply.raw.off('close',close);request.raw.off('aborted',close);},
 };
}
