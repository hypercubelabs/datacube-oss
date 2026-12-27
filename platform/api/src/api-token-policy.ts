import { Refusal } from '@datacube/contracts-ts';
import type { ApiCredential } from '../../identity/src/api-tokens.ts';
import { apiTokenRoutes } from './api-token-routes.ts';
import { userScopeAllowsRoute } from './hosted-apps/user-scopes.ts';
const families=new Set(['fundacao','dados','transformacao','ontologia','acoes','aplicacoes','tess','operacao']);
const compiled=apiTokenRoutes.map(([method,path,family])=>({method,path,family,re:new RegExp('^'+path.split(/(\{[^}]+\})/).map(part=>part.startsWith('{')?'[^/]+':part.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('')+'$')}));
// The HS2 envelope only opens the transport; sqlRpcRoutes requires the canonical scope of each RPC.
const readPost=new Set(['/v1/objects/{id}/time-series/{property}/query','/v1/objects:query','/v1/objects:aggregate','/v1/objects:graph','/v1/objects:path','/v1/objects:geo','/v1/queries','/v1/memories:recall','/v1/routing-decisions','/v1/compute-pools/{id}/sql']);
// Accredital issued to the Open recipient does not authenticate the general APIs, even if the service receives other groups later.
const openSharingRoutes=new Set([
 'GET /v1/open-sharing/protocol/{publisher}/shares',
 'GET /v1/open-sharing/protocol/{publisher}/shares/{share}',
 'GET /v1/open-sharing/protocol/{publisher}/shares/{share}/schemas',
 'GET /v1/open-sharing/protocol/{publisher}/shares/{share}/all-tables',
 'GET /v1/open-sharing/protocol/{publisher}/shares/{share}/notebooks',
 'GET /v1/open-sharing/protocol/{publisher}/shares/{share}/notebooks/{alias}',
 'GET /v1/open-sharing/protocol/{publisher}/shares/{share}/volumes',
 'GET /v1/open-sharing/protocol/{publisher}/shares/{share}/volumes/{alias}/entries',
 'GET /v1/open-sharing/protocol/{publisher}/shares/{share}/volumes/{alias}/files',
 'GET /v1/open-sharing/protocol/{publisher}/shares/{share}/models',
 'GET /v1/open-sharing/protocol/{publisher}/shares/{share}/models/{alias}/versions/{version}/artifact',
 'GET /v1/open-sharing/protocol/{publisher}/shares/{share}/schemas/{schema}/tables',
 'GET /v1/open-sharing/protocol/{publisher}/shares/{share}/schemas/{schema}/tables/{table}/version',
 'GET /v1/open-sharing/protocol/{publisher}/shares/{share}/schemas/{schema}/tables/{table}/metadata',
 'POST /v1/open-sharing/protocol/{publisher}/shares/{share}/schemas/{schema}/tables/{table}/query',
]);
export function apiRouteAccess(method:string,url:string):{family:string;access:'read'|'write'}|null{
 let path:string;try{path=decodeURI(url.split('?')[0]!);}catch{return null;}
 const route=compiled.find(r=>r.method===(method==='HEAD'?'GET':method)&&r.re.test(path));
 if(!route||!families.has(route.family))return null;
 return {family:route.family,access:method==='GET'||method==='HEAD'||method==='POST'&&(readPost.has(route.path)||route.path.endsWith('/widgets/{widgetId}:read')||route.path==='/v1/open-sharing/protocol/{publisher}/shares/{share}/schemas/{schema}/tables/{table}/query')?'read':'write'};
}
export function assertApiRoute(c:ApiCredential,method:string,url:string){
 let path:string;try{path=decodeURI(url.split('?')[0]!);}catch{throw new Refusal(403,'forbidden');}
 if(c.accessMode==='open-sharing'){
  const route=compiled.find(r=>r.method===(method==='HEAD'?'GET':method)&&r.re.test(path));
  if(!route||!openSharingRoutes.has(route.method+' '+route.path))throw new Refusal(403,'forbidden');
 }
 // Token OBO App (authorization on behalf of the user): only the routes of the scopes accepted by the person and still declared by the App; any other is 403.
 // It is valid before the general borders and the person remains under normal authorization within the route released.
 if(c.accessMode==='app-user'){
  const route=compiled.find(r=>r.method===(method==='HEAD'?'GET':method)&&r.re.test(path));
  if(!route||!userScopeAllowsRoute(c.userScopes??[],route.method,route.path))throw new Refusal(403,'forbidden');
  return;
 }
 // Human session, administration of identity, delegation and issuing credentials are explicit borders.
 if(path.includes('/internal/')||/\/action-proposals\/[^/]+\/approval$/.test(path)||method==='POST'&&path==='/v1/action-invocations'||/\/memories\/[^/]+\/(approve|reject)$/.test(path)||/\/tess\/mcp-calls\/[^/]+\/(approve|reconcile)$/.test(path)||/^\/v1\/account(\/|$)/.test(path)||/^\/v1\/installation\/update/.test(path)||/^\/v1\/workspace-(users|groups|invitations|support-access)(\/|$)/.test(path)||method!=='GET'&&method!=='HEAD'&&/^\/v1\/(access-tokens|service-principals|api-credentials|oauth-clients)(\/|$)/.test(path))throw new Refusal(403,'forbidden');
 const needed=apiRouteAccess(method,url);
 if(!needed||!c.scopes.some(s=>s.family===needed.family&&(s.access==='write'||s.access===needed.access)))throw new Refusal(403,'forbidden');
}
