import { digest, Refusal } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from './service.ts';

/** Receipt is explicitly designed by the owner. Never serialize result containing secret. */
export async function apiWrite<T>(s:TenantSession,i:ResolvedIdentity,operation:string,key:string,body:unknown,run:()=>Promise<T>,receipt:(result:T)=>unknown,replay:(stored:any)=>Promise<T>):Promise<T>{
 if(!/^[A-Za-z0-9._:-]{1,128}$/.test(key))throw new Refusal(400,'invalid_schema');
 const p=i.principal,op='developer.'+digest([p.workspaceId,operation]).slice(7),pd=digest(body);
 await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`${s.tenantId}\n${p.subjectId}\n${op}\n${key}`]);
 const old=(await s.query<{payload_digest:string;receipt:any}>('SELECT payload_digest,receipt FROM fundacao.idempotency WHERE tenant_id=$1 AND subject_id=$2 AND operation=$3 AND key=$4',[s.tenantId,p.subjectId,op,key])).rows[0];
 // Deliberately unpurgated retention in this module: a key never reminds a secret.
 if(old){if(old.payload_digest!==pd)throw new Refusal(409,'idempotency_conflict');return replay(old.receipt);}
 const result=await run();
 await s.query(`INSERT INTO fundacao.idempotency(tenant_id,subject_id,operation,key,payload_digest,receipt,expires_at) VALUES($1,$2,$3,$4,$5,$6,clock_timestamp()+interval '366 days')`,[s.tenantId,p.subjectId,op,key,pd,JSON.stringify(receipt(result))]);
 return result;
}
export function requireMatch(actual:string,expected:unknown){
 if(typeof expected!=='string'||!/^"[a-f0-9]{64}"$/.test(expected))throw new Refusal(400,'invalid_schema',[{field:'if-match',reason:'required'}]);
 if(actual!==expected)throw new Refusal(409,'revision_conflict');
}
