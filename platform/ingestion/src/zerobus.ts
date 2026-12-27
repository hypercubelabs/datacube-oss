import { createHash, randomUUID } from 'node:crypto';
import { beginIdempotent, Denied, finishIdempotent, hidden } from '@datacube/catalog';
import { digest, Refusal } from '@datacube/contracts-ts';
import type { ResourceRef, TypedValue } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { selectRun, terminalRunStates } from '@datacube/runs';
import { ensureDefinition } from './definitions.ts';
import type { IngestionContext, Runtime } from './runtime.ts';
import { zerobusRows } from './zerobus-records.ts';

export const zerobusScope = (tenantId: string, workspaceId: string, batchId: string) =>
  ({ tenantId, workspaceId, runId: 'zerobus-' + batchId, attemptId: 'upload' });

export interface ZerobusBatch {
  batch_id: string;
  dataset_id: string;
  definition_digest: string;
  staged_key: string | null;
  size_bytes: number;
  sha256: string;
}

export async function zerobusBatchOfRun(s: TenantSession, workspace: string, run: string) {
  return (await s.query<ZerobusBatch>(
    'SELECT * FROM dados.zerobus_batches WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3',
    [s.tenantId,workspace,run],
  )).rows[0];
}

const tablePart = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$/;

async function targetOf(rt:Runtime,s:TenantSession,identity:ResolvedIdentity,name:string,ctx:IngestionContext) {
  if (identity.principal.subjectKind !== 'service' || identity.delegate) throw new Refusal(403,'forbidden');
  const parts = name.split('.');
  if (parts.length !== 3 || parts.some(part => !tablePart.test(part))) throw new Refusal(400, 'invalid_schema');
  const [catalog, schema, table] = parts as [string,string,string];
  return rt.catalog.tableDataset(s, identity, { catalog, schema, table }, 'write', ctx);
}

export async function reserveZerobus(rt:Runtime,s:TenantSession,identity:ResolvedIdentity,name:string,raw:Buffer,ctx:IngestionContext) {
  const workspace=identity.principal.workspaceId;
  const target=await targetOf(rt,s,identity,name,ctx);
  if(target instanceof Denied)return target;
  if(!rt.gateway)throw new Refusal(503,'dependency_unavailable');
  const head=await rt.catalog.datasetHeadDetail(s,workspace,target.datasetId);
  if(!head)return hidden();
  zerobusRows(raw,head.schema);
  const batchId=randomUUID();
  await s.query('INSERT INTO dados.zerobus_batches(tenant_id,workspace_id,batch_id,dataset_id) VALUES($1,$2,$3,$4)',
    [s.tenantId,workspace,batchId,target.datasetId]);
  return batchId;
}

export async function insertZerobus(
  rt: Runtime, s: TenantSession, identity: ResolvedIdentity, name: string, raw: Buffer,
  key: string, ctx: IngestionContext, batchId: string,
): Promise<ResourceRef | Denied> {
  const principal = identity.principal, workspace = principal.workspaceId;
  const target = await targetOf(rt,s,identity,name,ctx);
  if (target instanceof Denied) return target;
  const dataset = target.datasetId;
  const reservation=await s.query('SELECT 1 FROM dados.zerobus_batches WHERE tenant_id=$1 AND workspace_id=$2 AND batch_id=$3 AND dataset_id=$4 AND run_id IS NULL FOR UPDATE',
    [s.tenantId,workspace,batchId,dataset]);
  if(!reservation.rowCount)throw new Refusal(409,'revision_conflict');
  const gateway = rt.gateway;
  if (!gateway) throw new Refusal(503, 'dependency_unavailable');

  await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['zerobus:' + s.tenantId + ':' + workspace + ':' + dataset]);
  const hash = digest({ workspace, dataset, bytes: createHash('sha256').update(raw).digest('hex') });
  const prior = await beginIdempotent<ResourceRef>(s, principal.subjectId, 'zerobus.insert', key, hash);
  if (prior.replay) {
    await s.query('DELETE FROM dados.zerobus_batches WHERE tenant_id=$1 AND workspace_id=$2 AND batch_id=$3',[s.tenantId,workspace,batchId]);
    return prior.replay;
  }
  const head = await rt.catalog.datasetHeadDetail(s, workspace, dataset);
  if (!head) return hidden();
  const active = await s.query(
    `SELECT 1 FROM dados.zerobus_batches b JOIN fundacao.runs r USING(tenant_id,workspace_id,run_id)
     WHERE b.tenant_id=$1 AND b.workspace_id=$2 AND b.dataset_id=$3 AND NOT (r.state=ANY($4::text[])) LIMIT 1`,
    [s.tenantId,workspace,dataset,[...terminalRunStates]],
  );
  if (active.rowCount) throw new Refusal(429, 'quota_exceeded');

  const bytes = Buffer.from(JSON.stringify(zerobusRows(raw, head.schema)));
  if (bytes.length > 1_048_576) throw new Refusal(422, 'quota_exceeded');
  const sha = createHash('sha256').update(bytes).digest('hex');
  const staging = zerobusScope(s.tenantId, workspace, batchId);
  const definition = await ensureDefinition(s, principal, ctx.requestId, {
    prefix:'zerobus-load',entrypoint:'load_zerobus',outputs:[{dataset,schema:head.schema}],
  });
  const parameters: Record<string, TypedValue> = {
    dataset:{type:'string',value:dataset},
    columns:{type:'string',value:JSON.stringify(head.schema.columns)},
  };
  const staged = await gateway.putStaged(staging,'file',bytes,sha);
  try {
    const result = await rt.runs.submit(s,identity,{
      definition,runtime:rt.runtimeRef(s.tenantId,workspace),inputs:[],parameters,
      budget:{cpuMillis:30000,memoryBytes:256*1024**2,timeoutSeconds:60,inputBytes:1_048_576,outputBytes:2_097_152,egressHosts:[],maxCalls:0},
    },{key:'zerobus-'+batchId,requestId:ctx.requestId});
    if (!result.ok) throw result.refusal;
    const run = result.value.run.ref;
    const admitted = await selectRun(s,workspace,run.id);
    if (!admitted) throw new Error('Streaming Ingestion missing');
    await s.query(
      `UPDATE dados.zerobus_batches SET run_id=$4,definition_digest=$5,staged_key=$6,size_bytes=$7,sha256=$8
       WHERE tenant_id=$1 AND workspace_id=$2 AND batch_id=$3`,
      [s.tenantId,workspace,batchId,run.id,admitted.spec.definitionDigest,staged.key,staged.size,staged.sha256],
    );
    await finishIdempotent(s,principal.subjectId,'zerobus.insert',key,hash,run);
    return run;
  } catch (error) {
    await gateway.discardStaging(staging).catch(() => 0);
    throw error;
  }
}


export async function cleanupZerobus(rt: Runtime, s: TenantSession): Promise<number> {
  const gateway = rt.gateway;
  if (!gateway) return 0;
  const terminal = await s.query<{batch_id:string;workspace_id:string;run_id:string|null}>(
    `SELECT b.batch_id,b.workspace_id,b.run_id FROM dados.zerobus_batches b LEFT JOIN fundacao.runs r USING(tenant_id,workspace_id,run_id)
     WHERE b.tenant_id=$1 AND ((b.staged_key IS NOT NULL AND r.state=ANY($2::text[])) OR
       (b.run_id IS NULL AND b.created_at < clock_timestamp()-interval '10 minutes'))
     ORDER BY b.created_at LIMIT 30 FOR UPDATE OF b SKIP LOCKED`,
    [s.tenantId,[...terminalRunStates]],
  );
  let cleaned = 0;
  for (const batch of terminal.rows) {
    try { await gateway.discardStaging(zerobusScope(s.tenantId,batch.workspace_id,batch.batch_id)); }
    catch { continue; }
    await s.query(batch.run_id
      ? 'UPDATE dados.zerobus_batches SET staged_key=NULL WHERE tenant_id=$1 AND workspace_id=$2 AND batch_id=$3'
      : 'DELETE FROM dados.zerobus_batches WHERE tenant_id=$1 AND workspace_id=$2 AND batch_id=$3',
      [s.tenantId,batch.workspace_id,batch.batch_id]);
    cleaned++;
  }
  return cleaned;
}
