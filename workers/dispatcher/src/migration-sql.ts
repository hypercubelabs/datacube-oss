import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {setTimeout as delay} from 'node:timers/promises';
import type {Database} from '../../../platform/db/src/index.ts';
import {migrationWorkerOf} from './docker-policy.ts';
import type {DockerClient} from './docker-client.ts';
import {managedMediaSandbox} from './media-extraction.ts';
import type {RuntimeProfile} from './profiles.ts';

interface Job {
  workspace_id:string; migration_id:string; analysis_id:string; source_sql:string;
  source_dialect:string; convert:boolean; deleted_at:Date|null;
}
interface Options {
  db:Database; systemUrl:string; worker:string; client:DockerClient; profiles:RuntimeProfile[];
  reserve(id:string,bytes:number):Promise<boolean>; release(id:string):void;
  gate?:{check():Promise<{open:boolean}>};
}
const memoryBytes=192*1024**2;

export function createMigrationSqlRuntime(o:Options) {
  const profile=o.profiles.find(p=>p.engineId==='migration-sql');
  if(!profile)return undefined;
  const {Pool}=createRequire(new URL('../../../platform/package.json',import.meta.url))('pg');
  const pool=new Pool({connectionString:o.systemUrl,max:1,idleTimeoutMillis:30000,connectionTimeoutMillis:5000,statement_timeout:5000});
  const worker=migrationWorkerOf(o.worker);
  const physical=managedMediaSandbox(o.client,worker);
  async function reconcile(signal:AbortSignal){
    while(!signal.aborted){
      if(await physical.reconcile())return true;
      await delay(2000,undefined,{signal}).catch(()=>{});
    }
    return false;
  }
  return {
    recover:reconcile,
    async run(signal:AbortSignal){
      while(!signal.aborted){
        try{
          if(await physical.reconcile()&&(!o.gate||(await o.gate.check()).open)){
            const tenants=await pool.query(`SELECT DISTINCT tenant_id FROM dados.migration_analyses
              WHERE state='queued' OR (state='running' AND lease_until<=clock_timestamp()) ORDER BY tenant_id`) as {rows:{tenant_id:string}[]};
            for(const {tenant_id:tenant} of tenants.rows){
              if(signal.aborted||o.gate&&!(await o.gate.check()).open)break;
              const lease=randomUUID();
              if(!await o.reserve(lease,memoryBytes))break;
              try{
                const job=await o.db.withTenant(tenant,async s=>{
                  await s.query(`UPDATE dados.migration_analyses SET state='failed',lease_id=NULL,lease_until=NULL,
                    completed_at=clock_timestamp(),result='{"error":"worker_unavailable"}'::jsonb
                    WHERE tenant_id=$1 AND state='running' AND lease_until<=clock_timestamp() AND attempts=3`,[tenant]);
                  return (await s.query<Job>(`WITH next AS (
                    SELECT workspace_id,migration_id,analysis_id FROM dados.migration_analyses
                    WHERE tenant_id=$1 AND attempts<3 AND (state='queued' OR (state='running' AND lease_until<=clock_timestamp()))
                    ORDER BY created_at,analysis_id LIMIT 1 FOR UPDATE SKIP LOCKED
                  ), claimed AS (
                    UPDATE dados.migration_analyses a SET state='running',lease_id=$2,lease_until=clock_timestamp()+interval '90 seconds',attempts=attempts+1
                    FROM next n WHERE a.tenant_id=$1 AND (a.workspace_id,a.migration_id,a.analysis_id)=(n.workspace_id,n.migration_id,n.analysis_id)
                    RETURNING a.*
                  ) SELECT c.workspace_id,c.migration_id,c.analysis_id,c.source_dialect,c.convert,s.source_sql,p.deleted_at
                    FROM claimed c JOIN dados.migrations p USING(tenant_id,workspace_id,migration_id)
                    JOIN dados.migration_sources s USING(tenant_id,workspace_id,migration_id,source_id)`,[tenant,lease])).rows[0];
                });
                if(!job)continue;
                let value:unknown={error:'project_deleted'},succeeded=false;
                if(!job.deleted_at){
                  const result=await physical.runner({profile,attempt:'migration-'+lease,worker,memoryBytes,timeoutMs:15000,cpuSeconds:10,outputBytes:640*1024,signal,
                    job:{source:'migration-sql-v1',entrypoint:'analyze',secrets:{},parameters:{source:job.source_sql,dialect:job.source_dialect,convert:job.convert}}});
                  if(signal.aborted||['infra','lost','canceled'].includes(result.outcome))continue;
                  const report=result.value as {statements?:unknown;issues?:unknown;sql?:unknown}|null;
                  if(result.outcome==='ok'&&Array.isArray(report?.statements)&&Array.isArray(report?.issues)&&(report?.sql===null||typeof report?.sql==='string')){
                    value=report;succeeded=true;
                  }else value={error:result.outcome==='ok'?'invalid_sql':result.outcome};
                }
                await o.db.withTenant(tenant,async s=>{
                  await s.query(`UPDATE dados.migration_analyses SET state=$6,lease_id=NULL,lease_until=NULL,completed_at=clock_timestamp(),result=$7::jsonb
                    WHERE tenant_id=$1 AND workspace_id=$2 AND migration_id=$3 AND analysis_id=$4 AND lease_id=$5 AND lease_until>clock_timestamp()`,
                  [tenant,job.workspace_id,job.migration_id,job.analysis_id,lease,succeeded?'succeeded':'failed',JSON.stringify(value)]);
                });
              }finally{if(await reconcile(signal))o.release(lease);}
            }
          }
        }catch{console.warn('migration_sql_worker_unavailable');}
        await delay(1000,undefined,{signal}).catch(()=>{});
      }
    },
    close:()=>pool.end(),
  };
}
