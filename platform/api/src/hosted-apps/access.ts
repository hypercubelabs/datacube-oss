import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import {Refusal} from '@datacube/contracts-ts';
import type {Principal} from '@datacube/contracts-ts';

export interface AppViewer {principal:Principal;name:string;id:string;deployment:string;expiry:number}
export type AppSessionMode='path'|'origin';
const format=/^[A-Za-z0-9_-]{43}$/;
const refused=()=>new Refusal(404,'not_found');
/** Short capacity and atomic rescue before any await. Living authorization remains of canonical service. */
export function createAppAccess(key:Uint8Array,live:(viewer:AppViewer,requestId:string)=>Promise<boolean>,now=Date.now){
 const tickets=new Map<string,AppViewer>(),sessions=new Map<string,{viewer:AppViewer;mode:AppSessionMode}>();
 let pendingSessions=0;
 const mac=(value:string)=>createHmac('sha256',key).update('datacube/apps-ticket/v1\0'+value).digest();
 function purge(){
  const time=now();
  for(const [id,v]of tickets)if(v.expiry<=time)tickets.delete(id);
  for(const [id,{viewer:v}]of sessions)if(v.expiry<=time)sessions.delete(id);
 }
 function ticket(value:string){
  purge();
  const match=/^([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{43})$/.exec(value);
  if(!match)throw refused();
  const signature=Buffer.from(match[2]!,'base64url');
  if(signature.length!==32||signature.toString('base64url')!==match[2]||!timingSafeEqual(mac(match[1]!),signature))throw refused();
  const viewer=tickets.get(match[1]!);
  if(!viewer)throw refused();
  return {token:match[1]!,viewer};
 }
 async function allowed(viewer:AppViewer,requestId:string){if(!await live(viewer,requestId))throw refused();}
 return {
  issue(principal:Principal,name:string,id:string,deployment:string){
   purge();
   if(tickets.size>=1024)throw new Refusal(429,'quota_exceeded');
   const expiry=Math.min(now()+60_000,Date.parse(principal.sessionExpiresAt));
   if(!Number.isFinite(expiry)||expiry<=now())throw refused();
   const token=randomBytes(32).toString('base64url');
   tickets.set(token,{principal,name,id,deployment,expiry});
   return {ticket:token+'.'+mac(token).toString('base64url'),expiresAt:new Date(expiry).toISOString()};
  },
  async inspect(value:string,requestId:string){const found=ticket(value);await allowed(found.viewer,requestId);return found.viewer;},
  async redeem(value:string,mode:AppSessionMode,appId:string|undefined,requestId:string){
   const {token,viewer}=ticket(value);
   if(appId!==undefined&&viewer.id.replaceAll('-','')!==appId)throw refused();
   // Quota does not consume ticket. Book before await also closes the race between different tickets.
   if(sessions.size+pendingSessions>=1024)throw new Refusal(429,'quota_exceeded');
   pendingSessions++;tickets.delete(token);
   try{
    await allowed(viewer,requestId);
    const expiry=Math.min(now()+3_600_000,Date.parse(viewer.principal.sessionExpiresAt));
    if(!Number.isFinite(expiry)||expiry<=now())throw refused();
    const id=randomBytes(32).toString('base64url'),session={...viewer,expiry};
    sessions.set(id,{viewer:session,mode});return {token:id,viewer:session};
   }finally{pendingSessions--;}
  },
  async read(token:string,mode:AppSessionMode,appId:string|undefined,requestId:string){
   purge();const session=format.test(token)?sessions.get(token):undefined;
   if(!session||session.mode!==mode||appId!==undefined&&session.viewer.id.replaceAll('-','')!==appId)throw refused();
   try{await allowed(session.viewer,requestId);return session.viewer;}catch(error){if(error instanceof Refusal&&error.status===404)sessions.delete(token);throw error;}
  },
 };
}
