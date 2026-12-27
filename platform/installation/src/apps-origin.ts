// Local Origins of Apps: public ids in the host; the authority stays in the HttpOnly session, never in the name DNS.
export const appsRuntimePath='/apps-runtime/isolated';
export const appsBootstrapPath='/_dc/bootstrap';
export const appsClosedCsp="sandbox; default-src 'none'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'; form-action 'none'";
// Gradio compiles components with AsyncFunction. Eval is only in the isolated origin of the App; bootstrap remains closed.
export const appsOriginCsp="sandbox allow-scripts allow-forms allow-same-origin; default-src 'none'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; form-action 'self'";
import {installationOrigin,parsePublicOrigin} from './public-origin.ts';
const hexPattern=/^[a-f0-9]{32}$/;
const uuidPattern=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
export const looksLikeAppHost=(host:string)=>/^app-[^.]+\.localhost(?::[0-9]+)?$/i.test(host);
function appHex(id:string){
 if(!hexPattern.test(id)&&!uuidPattern.test(id))throw new Error('invalid app id');
 return id.replaceAll('-','');
}
export function createAppsOrigin(origin:string|undefined){
 if(origin===undefined)return null;
 let fixed;
 try{fixed=parsePublicOrigin(origin);}catch{throw new Error('Apps require the fixed installation origin');}
 // App-insulated source (app-<id>.localhost) only exists in the loopback: another address does not reach the server.
 // Installation opened by public address (DATACUBE_PUBLIC_URL) runs Apps without isolated origin, as without BFF.
 if(!fixed.loopback)return null;
 const port=fixed.port;
 const pattern=new RegExp(`^app-([a-f0-9]{32})\\.localhost:${port}$`);
 const host=(id:string)=>`app-${appHex(id)}.localhost:${port}`;
 return {
  port,host,origin:(id:string)=>'http://'+host(id),
  idFromHost:(value:string|undefined)=>value?pattern.exec(value)?.[1]??null:null,
  hex:appHex,prefix:(id:string)=>appsRuntimePath+'/'+appHex(id),
  cookieName:(id:string)=>`dc_app_${port}_${appHex(id)}`,
  csp:(id:string)=>appsOriginCsp.replace("connect-src 'self';",`connect-src 'self' ws://${host(id)};`),
 };
}
const regexEscape=(value:string)=>value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
/** `publicUrl`: DATACUBE_PUBLIC_URL. Public Host enters the map next to the loopback (CLI and health continue by 127.0.0.1). */
export function gatewayOriginConfiguration(port:number,publicUrl?:string){
 const config=createAppsOrigin(`http://127.0.0.1:${port}`)!;
 const fixed=installationOrigin(port,publicUrl);
 const extra=fixed.loopback&&fixed.host===`127.0.0.1:${config.port}`?'':` ~^${regexEscape(fixed.host)}\\| 1;`;
 return `map "$http_host|$uri" $dc_host_ok { default 0; ~^127\\.0\\.0\\.1:${config.port}\\| 1;${extra} "127.0.0.1:8080|/gateway-health" 1; "gateway:8080|/gateway-health" 1; }\n`
  +`map $http_host $dc_app_id { default ""; "~^app-(?<dc_isolated_app_id>[a-f0-9]{32})\\.localhost:${config.port}$" $dc_isolated_app_id; }\n`
  +`map $uri $dc_app_csp { ${appsBootstrapPath} "${appsClosedCsp}"; default "${appsOriginCsp.replace("connect-src 'self';",`connect-src 'self' ws://app-$dc_app_id.localhost:${config.port};`)}"; }\n`;
}
