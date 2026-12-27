import type {Socket} from 'node:net';
import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {Refusal} from '@datacube/contracts-ts';

const maxConnections=64,refreshMs=5000;
/** Long answers keep the authorization alive. Pending work continues to occupy vacancy even without client. */
export function createAppHttpLeases(app:FastifyInstance){
 const leases=new Set<()=>void>();let ending=false,pending=0,active=0;
 app.addHook('preClose',async()=>{ending=true;for(const close of [...leases])close();});
 return {
  reserve(request:FastifyRequest,reply:FastifyReply){
   if(ending||pending>=maxConnections)throw new Refusal(429,'quota_exceeded');
   pending++;let phase:'pending'|'active'='pending';
   let closed=false,working=0,socket:Socket|undefined,authorize:(()=>Promise<unknown>)|undefined;
   let startup:ReturnType<typeof setTimeout>|undefined,expiry:ReturnType<typeof setTimeout>|undefined,refresh:ReturnType<typeof setTimeout>|undefined,deadline:ReturnType<typeof setTimeout>|undefined;
   const release=()=>{if(closed&&working===0&&leases.delete(close)){if(phase==='pending')pending--;else active--;}};
   const finish=(abort=false)=>{
    if(!closed){closed=true;clearTimeout(startup);clearTimeout(expiry);clearTimeout(refresh);clearTimeout(deadline);socket?.destroy();if(abort)reply.raw.destroy();}
    release();
   };
   const close=()=>finish(true);
   leases.add(close);reply.raw.once('close',close);request.raw.once('aborted',close);
   startup=setTimeout(close,20000);
   async function work<T>(operation:()=>Promise<T>,discard?:(value:T)=>void):Promise<T>{
    if(closed)throw new Refusal(404,'not_found');
    working++;
    try{const value=await operation();if(closed){discard?.(value);throw new Refusal(404,'not_found');}return value;}
    finally{working--;release();}
   }
   async function check(){
    const timer=setTimeout(close,refreshMs);deadline=timer;
    try{await work(authorize!);}
    finally{clearTimeout(timer);if(deadline===timer)deadline=undefined;}
   }
   async function renew(){
    if(closed)return;
    try{await check();if(!closed)refresh=setTimeout(()=>void renew(),refreshMs);}
    catch{close();}
   }
   return {
    work,
    check,
    promote(){if(closed)throw new Refusal(404,'not_found');if(phase!=='pending')return;if(active>=maxConnections)throw new Refusal(429,'quota_exceeded');pending--;active++;phase='active';},
    attach(value:Socket){socket=value;if(closed)value.destroy();},
    bind(read:()=>Promise<unknown>,expiresAt:number){authorize=read;expiry=setTimeout(close,Math.max(0,expiresAt-Date.now()));},
    async activate(){await check();clearTimeout(startup);if(!closed)refresh=setTimeout(()=>void renew(),refreshMs);},
    close,
    finish:()=>finish(),
   };
  },
 };
}
export type AppHttpLease=ReturnType<ReturnType<typeof createAppHttpLeases>['reserve']>;
