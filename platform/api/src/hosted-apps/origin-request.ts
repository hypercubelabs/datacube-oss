import type {IncomingHttpHeaders} from 'node:http';
import {Refusal} from '@datacube/contracts-ts';
import type {createAppsOrigin} from '@datacube/installation';
const refused=()=>new Refusal(404,'not_found');
export function checkedAppPath(path:string){
 if(!path.startsWith('/')||path.startsWith('//')||/[\x00-\x20\x7f\\]/.test(path)||path.length>4096)throw refused();
 let normalized:string;
 try{normalized=decodeURIComponent(new URL(path,'http://app.invalid/').pathname);}catch{throw refused();}
 if(/[\x00-\x1f\x7f\\]/.test(normalized)||normalized.startsWith('//'))throw refused();
 return normalized;
}
/** Same border to HTTP and Upgrade; never authorize arbitrary Host or namespace in the main host. */
export function isolatedAppTarget(origins:NonNullable<ReturnType<typeof createAppsOrigin>>,headers:IncomingHttpHeaders,url:string){
 const id=origins.idFromHost(headers.host);if(!id)throw refused();
 const prefix=origins.prefix(id);if(!url.startsWith(prefix+'/'))throw refused();
 const path=url.slice(prefix.length),normalized=checkedAppPath(path);
 return {id,path,normalized,host:origins.host(id),origin:origins.origin(id)};
}
export function checkAppOrigin(method:string,origin:string|undefined,ownOrigin:string,required=false){
 if(origin!==undefined&&origin!==ownOrigin||(required||!['GET','HEAD'].includes(method))&&origin!==ownOrigin)throw refused();
}
export function appSessionToken(cookie:string|undefined,name:string){
 const values=(cookie??'').split(';').map(v=>v.trim()).filter(v=>v.startsWith(name+'='));
 return values.length===1?values[0]!.slice(name.length+1):'';
}
