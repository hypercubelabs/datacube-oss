// File capability with a 60-second lifetime and no PAT, proof or session. The credential owner revalidates the reference.
// `credential` is the id of PAT Open or `oidc:<recipient>` for the federated recipient (without Datacube credential; the living bond is re-conceived).
// Table: schema/table (without `kind`). Share volume (CAT-07): `kind:'volume'`, aliases and path. Model: `kind:'model'`, aliases and version. Each route reads only its type.
import {createHmac,timingSafeEqual} from 'node:crypto';
import {Refusal} from '@datacube/contracts-ts';
interface TicketBase {v:1;tenant:string;credential:string;publisher:string;share:string;identity:string;stamp:string;hash:string;size:number;exp:number}
export interface SharingTicket extends TicketBase {schema:string;table:string}
export interface SharingVolumeTicket extends TicketBase {kind:'volume';alias:string;path:string}
export interface SharingModelTicket extends TicketBase {kind:'model';alias:string;version:number}
const denied=()=>new Refusal(401,'unauthenticated');
const key=(secret:Uint8Array)=>createHmac('sha256',secret).update('datacube/open-sharing/file/v1').digest();
const idPattern=/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
/** Logical path of volume, such as assertVolumePath: relative, without `.`/`..`, no inverted bar, no control. */
const validPath=(v:unknown)=>typeof v==='string'&&v.length>=1&&v.length<=1024&&!v.startsWith('/')&&!v.endsWith('/')&&!v.includes('\\')&&!/[%\x00-\x1f\x7f]/.test(v)&&v.split('/').every(seg=>seg&&seg!=='.'&&seg!=='..');
export function signSharingTicket(secret:Uint8Array,input:Omit<SharingTicket,'v'|'exp'>|Omit<SharingVolumeTicket,'v'|'exp'>|Omit<SharingModelTicket,'v'|'exp'>,now=Date.now()){
 const data=Buffer.from(JSON.stringify({...input,v:1,exp:now+60000})).toString('base64url');
 return 'dcsf1.'+data+'.'+createHmac('sha256',key(secret)).update(data).digest('base64url');
}
function parse(secret:Uint8Array,raw:string,now:number):Record<string,unknown>{
 const match=/^dcsf1\.([A-Za-z0-9_-]{1,3500})\.([A-Za-z0-9_-]{43})$/.exec(raw);if(!match)throw denied();
 const expected=createHmac('sha256',key(secret)).update(match[1]!).digest(),supplied=Buffer.from(match[2]!,'base64url');
 if(supplied.length!==expected.length||!timingSafeEqual(supplied,expected))throw denied();
 let value:Record<string,unknown>;try{value=JSON.parse(Buffer.from(match[1]!,'base64url').toString());}catch{throw denied();}
 if(!value||typeof value!=='object'||Array.isArray(value))throw denied();
 const exp=value.exp,size=value.size;
 if(value.v!==1||!Number.isSafeInteger(exp)||(exp as number)<=now||(exp as number)>now+60000||!Number.isSafeInteger(size)||(size as number)<1||(size as number)>16777216)throw denied();
 if(![value.tenant,value.publisher,value.share].every(v=>typeof v==='string'&&idPattern.test(v)))throw denied();
 if(typeof value.credential!=='string'||!/^(?:oidc:)?[a-f0-9-]{36}$/.test(value.credential)||![value.identity,value.stamp,value.hash].every(v=>typeof v==='string'&&/^sha256:[a-f0-9]{64}$/.test(v)))throw denied();
 return value;
}
/** Table file capacity; a volume capacity does not open here. */
export function readSharingTicket(secret:Uint8Array,raw:string,now=Date.now()):SharingTicket{
 const value=parse(secret,raw,now);
 if(Object.keys(value).length!==12||'kind' in value||![value.schema,value.table].every(v=>typeof v==='string'&&idPattern.test(v)))throw denied();
 return value as unknown as SharingTicket;
}
/** Share volume file capacity; a table capability does not open here. */
export function readSharingVolumeTicket(secret:Uint8Array,raw:string,now=Date.now()):SharingVolumeTicket{
 const value=parse(secret,raw,now);
 if(Object.keys(value).length!==13||value.kind!=='volume'||typeof value.alias!=='string'||!/^[a-z0-9][a-z0-9_-]{0,62}$/.test(value.alias)||!validPath(value.path))throw denied();
 return value as unknown as SharingVolumeTicket;
}
/** Share model artifact capability; table or volume capabilities do not open here. */
export function readSharingModelTicket(secret:Uint8Array,raw:string,now=Date.now()):SharingModelTicket{
 const value=parse(secret,raw,now);
 if(Object.keys(value).length!==13||value.kind!=='model'||typeof value.alias!=='string'||!/^[a-z0-9][a-z0-9_-]{0,62}$/.test(value.alias)||!Number.isSafeInteger(value.version)||(value.version as number)<1||(value.version as number)>999999999)throw denied();
 return value as unknown as SharingModelTicket;
}
