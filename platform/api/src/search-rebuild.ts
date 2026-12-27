// Explicit reconstruction of the projection. Each owner reads its storage and uses the common indexer.
import { createDatabase, assertId } from '@datacube/db';
import type { Database, TenantSession } from '@datacube/db';
import { createCatalogService } from '@datacube/catalog';
import type { CatalogService } from '@datacube/catalog';
import { rebuildSearchIndex as alerts } from '@datacube/alerts';
import { rebuildSearchIndex as jobs } from '@datacube/jobs';
import { rebuildSearchIndex as volumes } from '@datacube/volumes';
import { rebuildSearchIndex as actions } from '@datacube/actions';
import { rebuildSearchIndex as ontology } from '@datacube/ontology';
import { rebuildSearchIndex as automations } from '@datacube/automate';
import { rebuildMetricViewsSearch as metricViews } from '@datacube/queries';
import { rebuildModelsSearch as models } from '@datacube/ml';
import { rebuildMigrationProjectsSearch } from './migration/projection.ts';
import { rebuildHostedAppsSearch } from './hosted-apps/projection.ts';
import { readSecret } from '@datacube/installation';

export async function rebuildSearchWorkspace(session: TenantSession, workspaceId: string, catalog: Pick<CatalogService,'rebuildSearchIndex'>) {
  assertId('workspace',workspaceId);
  return { catalog:await catalog.rebuildSearchIndex(session,workspaceId),alerts:await alerts(session,workspaceId),jobs:await jobs(session,workspaceId),volumes:await volumes(session,workspaceId),actions:await actions(session,workspaceId),ontology:await ontology(session,workspaceId),automations:await automations(session,workspaceId),metricViews:await metricViews(session,workspaceId),models:await models(session,workspaceId),migrationProjects:await rebuildMigrationProjectsSearch(session,workspaceId),hostedApps:await rebuildHostedAppsSearch(session,workspaceId) };
}
/**
 * * Search index generation. Go up when an owner goes to index a new type or changes the entry that it records: what existed before would only enter
 * through reconstruction. The API, when rising after the installation update, rebuilds the index once per generation (rebuildSearchOnce). 1:
 * interfaces and automations (#394) and the types that the search started to find in DAT-248. 2:
 * registered models (DAT-248, SRH-02 and GOV-01), which already existed before the owner indexed
 * them. 3: SQL migration projects from DAT-287.
 * 4: Hosted Apps (DAT-248, GOV-01), which already existed before the owner indexed them.
 */
export const searchIndexGeneration = 4;
/**
 * * Rebuilds the index of all the tenant's workspaces if the recorded generation is smaller than that of the code, and saves the new one; otherwise
 * it does nothing. A transaction, with tenant lock: two APIs rising together rebuild once. Returns reconstructed, or null workspaces.
 */
export async function rebuildSearchOnce(db: Pick<Database,'withTenant'>, tenantId: string, catalog: Pick<CatalogService,'rebuildSearchIndex'>, generation = searchIndexGeneration): Promise<{ workspaces: string[] } | null> {
  assertId('tenant',tenantId);
  return db.withTenant(tenantId,async s=>{
    await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`search-rebuild\n${tenantId}`]);
    const current=(await s.query<{generation:number}>('SELECT generation FROM fundacao.search_index_generations WHERE tenant_id=$1',[tenantId])).rows[0]?.generation??0;
    if(current>=generation)return null;
    const workspaces=(await s.query<{workspace_id:string}>('SELECT workspace_id FROM fundacao.memberships WHERE tenant_id=$1 UNION SELECT workspace_id FROM fundacao.assets WHERE tenant_id=$1 ORDER BY 1',[tenantId])).rows.map(r=>r.workspace_id);
    for(const workspace of workspaces)await rebuildSearchWorkspace(s,workspace,catalog);
    await s.query('INSERT INTO fundacao.search_index_generations(tenant_id,generation,rebuilt_at) VALUES($1,$2,clock_timestamp()) ON CONFLICT(tenant_id) DO UPDATE SET generation=EXCLUDED.generation,rebuilt_at=EXCLUDED.rebuilt_at',[tenantId,generation]);
    return {workspaces};
  });
}
if(import.meta.main){
  let db:ReturnType<typeof createDatabase>|undefined;
  try{
    const args=process.argv.slice(2);
    if(args.length!==4||args[0]!=='--tenant'||args[2]!=='--workspace')throw new Error('arguments');
    const tenant=assertId('tenant',args[1]),workspace=assertId('workspace',args[3]);
    const url=readSecret(process.env,'DATACUBE_DATABASE_URL');if(!url)throw new Error('database');
    const cursorKey=Buffer.from(readSecret(process.env,'DATACUBE_CURSOR_KEY')??'','base64'),versionKey=Buffer.from(readSecret(process.env,'DATACUBE_POLICY_KEY')??'','base64');
    const catalog=createCatalogService({cursorKey,policy:{versionKey}});db=createDatabase({connectionString:url,max:1});
    const result=await db.withTenant(tenant,s=>rebuildSearchWorkspace(s,workspace,catalog));console.log(JSON.stringify(result));
  }catch{console.error('Reconstruction refused. Check migrations, application credentials, keys and arguments --tenant ID --workspace ID.');process.exitCode=1;}
  finally{await db?.close();}
}
