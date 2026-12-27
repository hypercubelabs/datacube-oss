import {createRequire} from 'node:module';
import {setTimeout as delay} from 'node:timers/promises';
import type {Database} from '@datacube/db';
import type {createVolumesService} from './service.ts';

interface Scope {tenant_id:string;workspace_id:string;volume_id:string}
interface Options {
  db:Database;
  systemUrl:string;
  owner:Pick<ReturnType<typeof createVolumesService>,'drainCleanup'>;
  gate?:{check():Promise<{open:boolean}>};
  onError?():void;
}

export function createVolumeCleanupReconciler(o:Options){
  const {Pool}=createRequire(new URL('../../package.json',import.meta.url))('pg');
  const system=new Pool({connectionString:o.systemUrl,max:1,connectionTimeoutMillis:5000,statement_timeout:5000,idleTimeoutMillis:30000});
  let cursor:Scope|null=null;
  const open=async(signal:AbortSignal)=>!signal.aborted&&(!o.gate||(await o.gate.check()).open);
  async function tick(signal:AbortSignal){
    if(!await open(signal))return;
    const {rows}=await system.query(`SELECT DISTINCT tenant_id,workspace_id,volume_id FROM dados.volume_cleanup
      WHERE $1::text IS NULL OR (tenant_id,workspace_id,volume_id)>($1::text,$2::text,$3::text)
      ORDER BY tenant_id,workspace_id,volume_id LIMIT 4`,[cursor?.tenant_id??null,cursor?.workspace_id??null,cursor?.volume_id??null]) as {rows:Scope[]};
    if(!rows.length){cursor=null;return;}
    for(const scope of rows){
      if(!await open(signal))return;
      cursor=scope;
      try{
        await o.db.withTenant(scope.tenant_id,s=>o.owner.drainCleanup(s,scope.workspace_id,scope.volume_id,()=>open(signal)));
      }catch{o.onError?.();}
    }
  }
  return {
    tick,
    async run(signal:AbortSignal){
      while(!signal.aborted){
        try{await tick(signal);}catch{o.onError?.();}
        await delay(2000,undefined,{signal}).catch(()=>{});
      }
    },
    close:()=>system.end(),
  };
}
