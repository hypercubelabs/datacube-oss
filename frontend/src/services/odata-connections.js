import {tabularConnections,HOST,passwordBody} from './database-connections.js';
import {t} from '../core/i18n.js';

export function odataConnectionBody(fields) {
  const name=String(fields.name??'').trim(),username=String(fields.username??'').trim();
  let endpoint;
  try {endpoint=new URL(fields.endpoint);} catch {throw new Error(t('ingestion.odata.invalidEndpoint'));}
  if(!['http:','https:'].includes(endpoint.protocol)||endpoint.username||endpoint.password||endpoint.search||endpoint.hash||!HOST.test(endpoint.hostname)||!endpoint.pathname.endsWith('/'))throw new Error(t('ingestion.odata.invalidEndpoint'));
  if(!name||name.length>256||!username||username.length>128)throw new Error(t('ingestion.odata.invalidConnection'));
  return {name,host:endpoint.hostname,port:Number(endpoint.port||(endpoint.protocol==='https:'?443:80)),path:endpoint.pathname,tls:endpoint.protocol==='https:',username,...passwordBody(fields.password)};
}
const mapRow=body=>({id:body.ref.id,ref:body.ref,name:body.name,driver:'odata',host:body.host,port:body.port,database:body.path,username:body.username,secret:body.password,revision:body.revision,createdAt:body.createdAt});
export const odataConnections=tabularConnections('odata',{mapRow,bodyOf:odataConnectionBody});
