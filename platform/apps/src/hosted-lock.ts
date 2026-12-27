import type {TenantSession} from '@datacube/db';
import {lockNamespace} from '@datacube/catalog';

/** Hosted Apps do not belong to the file tree. Owner Estado/cotas/grants use their own lock.
 * Single order for App, SQL and Recovery: Metastore → policy workspace → Apps → capability. */
export async function lockHostedApps(s:TenantSession,workspace:string){
 await lockNamespace(s,workspace);
 await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`hosted-apps\n${s.tenantId}\n${workspace}`]);
}
