import { Refusal } from '@datacube/contracts-ts';

/** Installation origin, never Host/X-Forwarded-Host of the client. HTTP outside loopback only when the operator has chosen this public
 * address for installation (DATACUBE_PUBLIC_URL, e.g. home network or Tailscale): SQL source is the same as the browser. */
export function sqlGatewayFromEnvironment(env:NodeJS.ProcessEnv):{origin:string}|undefined {
  if(!env.DATACUBE_SQL_GATEWAY_ORIGIN)return undefined;
  const u=new URL(env.DATACUBE_SQL_GATEWAY_ORIGIN);
  const loopback=u.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(u.hostname);
  const chosen=u.protocol==='http:'&&typeof env.DATACUBE_BROWSER_ORIGIN==='string'&&safeOrigin(env.DATACUBE_BROWSER_ORIGIN)===u.origin;
  if(u.username||u.password||u.search||u.hash||u.pathname!=='/'||
    (u.protocol!=='https:'&&!loopback&&!chosen))throw new Error('DATACUBE_SQL_GATEWAY_ORIGIN requires HTTPS, HTTP loopback or public installation address without caminho/credenciais');
  return {origin:u.origin};
}
const safeOrigin=(value:string)=>{try{return new URL(value).origin;}catch{return null;}};
export function connectionDetails(config:{origin:string}|undefined,poolId:string) {
  if(!config)throw new Refusal(422,'capability_unsupported',[{field:'connection',reason:'unsupported'}]);
  const u=new URL(config.origin),port=Number(u.port|| (u.protocol==='https:'?'443':'80'));
  const httpPath=`v1/compute-pools/${encodeURIComponent(poolId)}/sql`;
  return {protocol:'hive-server2-http',serverHostname:u.hostname,port,httpPath:'/'+httpPath,
    jdbcUrl:`jdbc:hive2://${u.hostname}:${port}/default;transportMode=http;httpPath=${httpPath};cookieAuth=false${u.protocol==='https:'?';ssl=true':''}`,
    // It does not announce OAuth/ODBC not implemented or drivers not yet verified.
    oauthUrl:null,odbcUrl:null,authentication:['personal_access_token'],canConnect:true};
}
