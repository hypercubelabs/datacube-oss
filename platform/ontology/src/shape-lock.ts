import type {TenantSession} from '@datacube/db';
/** Writers share this lock; publishing a type version excludes writers before reading its head. */
export async function lockTypeShape(session:TenantSession,workspace:string,type:string,exclusive=false):Promise<void>{
  await session.query(`SELECT ${exclusive?'pg_advisory_xact_lock':'pg_advisory_xact_lock_shared'}(hashtextextended($1,0))`,[`ontology-type\n${session.tenantId}\n${workspace}\n${type}`]);
}
