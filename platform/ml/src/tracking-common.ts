import {Denied,hidden,beginIdempotent,finishIdempotent,assertIdempotencyKey} from '@datacube/catalog';
import type {CatalogContext} from '@datacube/catalog';
import {Refusal,digest,isValid} from '@datacube/contracts-ts';
import {record} from '@datacube/audit';
import type {TenantSession} from '@datacube/db';
import type {ResolvedIdentity} from '@datacube/identity';
export const trackingInvalid=(field='body')=>new Refusal(400,'invalid_schema',[{field,reason:'invalid'}]);
export const trackingConflict=(field='if-match')=>new Refusal(409,'revision_conflict',[{field,reason:'conflict'}]);
export function trackingInput<T>(name:Parameters<typeof isValid>[0],body:unknown):T{if(!isValid(name,body))throw trackingInvalid();return body as T;}
export function checkTrackingRevision(n:number){if(!Number.isSafeInteger(n)||n<1)throw trackingInvalid('if-match');}
export function checkTrackingName(name:string){if(name!==name.trim()||!name||name.length>128||/[\\/\u0000-\u001f\u007f]/u.test(name))throw trackingInvalid('name');}
export function checkTrackingKeys(rows:Array<{key:string}>,field:string,fold=false){const keys=rows.map(row=>fold?row.key.toLowerCase():row.key);if(new Set(keys).size!==keys.length)throw trackingInvalid(field);}
export const trackingDate=(value:string)=>{const date=new Date(value);if(!Number.isFinite(date.getTime()))throw trackingInvalid('time');return date;};
export const mustTracking=<T>(value:T|Denied):T=>{if(value instanceof Denied)throw value.refusal;return value;};
export async function trackingStart<T>(s:TenantSession,i:ResolvedIdentity,operation:string,key:string,payload:unknown){assertIdempotencyKey(key);const hash=digest({workspaceId:i.principal.workspaceId,...payload as object});return {hash,...await beginIdempotent<T>(s,i.principal.subjectId,operation,key,hash)};}
export async function trackingFinish(s:TenantSession,i:ResolvedIdentity,operation:string,key:string,hash:string,result:unknown,resource:{kind:string;id:string},policyVersion:string,c:CatalogContext){await record(s,{principal:i.principal,operation,resource,decision:'allowed',policyVersion,requestId:c.requestId,payload:{digest:hash}});await finishIdempotent(s,i.principal.subjectId,operation,key,hash,result);}
export async function touchExperiment(s:TenantSession,ws:string,id:string){await s.query('UPDATE tess.experiments SET updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND experiment_id=$3',[s.tenantId,ws,id]);}
export {hidden};
