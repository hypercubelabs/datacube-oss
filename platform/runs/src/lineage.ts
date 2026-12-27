// S6 projection. The execution SQL is private to this module. No spec, receipt or gross
// reference comes out: root and all tips pass through the owners before DTO.
import { assertValid, isValid } from '@datacube/contracts-ts';
import type { ExecutionSpec, CommitReceipt, LineagePage, LineageItem, ResourceRef, SnapshotRef } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import { sessionScope } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { canAccessRun } from './access.ts';
import { accept, refuse } from './deps.ts';
import type { Deps, Outcome, RequestContext } from './deps.ts';

/** The limit of DTO counts Unicode characters; the suffix also fits the name. */
export const lineageRunName=(name:string|undefined,at:Date)=>{const suffix=` · ${at.toISOString()}`;return [...(name??'Run')].slice(0,4096-[...suffix].length).join('')+suffix;};

export type LineageKind = 'dataset'|'query'|'run'|'notebook'|'job'|'pipeline'|'dashboard';
export type LineageNode = {kind:LineageKind;id:string;name:string;path?:string;resource?:ResourceRef}|{masked:true};
export interface LineageBinding {runId:string;node:LineageNode}
export interface LineageFilter { direction?:'upstream'|'downstream'|'both';type?:LineageKind|'table';since?:string;columns?:string[] }
export interface LineagePorts {
  rootRunIds(root:ResourceRef):Promise<string[]|null>;
  /** Minimal, authorized and current metadata. null is hidden; undefined is deleted internal item. */
  describe(ref:ResourceRef):Promise<Exclude<LineageNode,{masked:true}>|null|undefined>;
  /** Each owner already authorizes its binding, returning public node or only masked. */
  bindings(runIds:string[]):Promise<LineageBinding[]>;
  retained(ref:SnapshotRef,at:Date):Promise<boolean>;
  columns(runId:string,input:SnapshotRef,output:SnapshotRef):Promise<Array<{input:string;output:string}>>;
  /** Execution that only shows a sample to those who read (aba Sample Catalog Date): it is not a lineage fact, as in the reference. */
  preview?(definition:ResourceRef):boolean;
}
interface CapturedRow {run_id:string;workspace_id:string;subject_id:string;spec:ExecutionSpec;receipt:CommitReceipt|null;definition_ref:ResourceRef|null;read_at:Date}
const maxFacts=1000;
const key=(node:LineageNode)=>'masked' in node?'masked':`${node.resource?.workspaceId??''}:${node.kind}:${node.id}`;

/**
 * Select the fact source for an already authorized root using an internal boolean.
 * This check grants no run access and exposes no run existence, name or ID in the public response.
 */
export async function hasLineageRun(s:TenantSession,i:ResolvedIdentity,root:ResourceRef,runId:string,describe:LineagePorts['describe'],runWorkspaceId=i.principal.workspaceId):Promise<boolean> {
  if(root.tenantId!==s.tenantId||root.workspaceId!==i.principal.workspaceId&&root.kind!=='dataset'||!await describe(root))return true;
  return (await s.query('SELECT 1 FROM fundacao.runs WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3',[s.tenantId,runWorkspaceId,runId])).rowCount!==0;
}

/** Runs from each dataset read at once for the same transaction (the global graph asks for lineage of dozens of datasets). */
const prefetchedRuns=new WeakMap<TenantSession,Map<string,CapturedRow[]>>();
const datasetKey=(workspaceId:string,id:string)=>JSON.stringify([workspaceId,id]);
const capturedColumns=`r.run_id,r.workspace_id,r.subject_id,r.spec,r.receipt,r.definition_ref,a.read_at`;
// Cache result has no execution attempt: reading the same tables is valid at the time it was answered.
const readAtJoin=`JOIN LATERAL (SELECT coalesce((SELECT max(issued_at) FROM fundacao.run_attempts a
      WHERE a.tenant_id=r.tenant_id AND a.workspace_id=r.workspace_id AND a.run_id=r.run_id
        AND worker_id IS NOT NULL AND claimed_by IS NOT NULL),
      CASE WHEN r.from_result_cache AND r.state='succeeded' THEN r.finished_at END) AS read_at) a ON a.read_at IS NOT NULL`;
/**
 * * DAT-241: reads in a query only the execution facts of several datasets (the same lines, in the same order and with the same limit
 * as listLineage would read for each). listLineage of the same session uses these lines instead of sweeping executions again.
 */
export async function prefetchDatasetLineage(s:TenantSession,roots:readonly ResourceRef[]):Promise<void> {
  const datasets=roots.filter(r=>r.tenantId===s.tenantId&&r.kind==='dataset');
  if(!datasets.length)return;
  const rows=(await s.query<CapturedRow&{root_workspace_id:string;root_id:string}>(`WITH roots AS (SELECT * FROM unnest($2::text[],$3::text[]) AS o(workspace_id,id)),
    hits AS (SELECT DISTINCT o.workspace_id AS root_workspace_id,o.id AS root_id,r.workspace_id,r.run_id
      FROM fundacao.runs r
      CROSS JOIN LATERAL (SELECT x FROM jsonb_array_elements(r.spec->'inputs') x
        UNION ALL SELECT x FROM jsonb_array_elements(coalesce(r.receipt->'outputs','[]')) x) e
      JOIN roots o ON e.x->'resource'->>'workspaceId'=o.workspace_id AND e.x->'resource'->>'id'=o.id
      WHERE r.tenant_id=$1 AND e.x->'resource'->>'tenantId'=$1),
    ranked AS (SELECT h.root_workspace_id,h.root_id,${capturedColumns},
        row_number() OVER (PARTITION BY h.root_workspace_id,h.root_id ORDER BY a.read_at DESC,r.run_id DESC) AS n
      FROM hits h JOIN fundacao.runs r ON r.tenant_id=$1 AND r.workspace_id=h.workspace_id AND r.run_id=h.run_id
      ${readAtJoin})
    SELECT * FROM ranked WHERE n<=$4 ORDER BY root_workspace_id,root_id,n`,
    [s.tenantId,datasets.map(r=>r.workspaceId),datasets.map(r=>r.id),maxFacts+1])).rows;
  const byRoot=prefetchedRuns.get(sessionScope(s))??new Map<string,CapturedRow[]>();
  for(const r of datasets)byRoot.set(datasetKey(r.workspaceId,r.id),[]);
  for(const {root_workspace_id,root_id,...row} of rows){delete (row as {n?:unknown}).n;byRoot.get(datasetKey(root_workspace_id,root_id))!.push(row);}
  prefetchedRuns.set(sessionScope(s),byRoot);
}

export async function listLineage(deps:Deps,s:TenantSession,i:ResolvedIdentity,root:ResourceRef,q:LineageFilter,ports:LineagePorts,ctx:RequestContext):Promise<Outcome<LineagePage>> {
  if(root.tenantId!==s.tenantId||root.workspaceId!==i.principal.workspaceId&&root.kind!=='dataset')return refuse(404,'not_found');
  // Do not consult facts before root authorization. Absence/port error never releases data.
  const primary=await ports.describe(root);
  if(!primary)return refuse(404,'not_found');
  const rootRunIds=await ports.rootRunIds(root);
  const since=q.since===undefined?null:new Date(q.since);
  if(since!==null&&!Number.isFinite(since.getTime()))return refuse(400,'invalid_schema',[{field:'since',reason:'invalid'}]);
  const prefetched=root.kind==='dataset'&&rootRunIds===null?prefetchedRuns.get(sessionScope(s))?.get(datasetKey(root.workspaceId,root.id)):undefined;
  const rows=prefetched??(await s.query<CapturedRow>(`SELECT ${capturedColumns}
    FROM fundacao.runs r ${readAtJoin}
    WHERE r.tenant_id=$1 AND ($3='dataset' OR r.workspace_id=$2)
      AND ($6::text[] IS NULL OR r.run_id=ANY($6::text[]))
      AND ($3<>'run' OR r.run_id=$4)
      AND ($3<>'query' OR (r.definition_ref->>'kind'='query' AND r.definition_ref->>'id'=$4))
      AND ($3<>'dataset' OR EXISTS(SELECT 1 FROM jsonb_array_elements(r.spec->'inputs') x WHERE x->'resource'->>'tenantId'=$1 AND x->'resource'->>'workspaceId'=$7 AND x->'resource'->>'id'=$4)
        OR EXISTS(SELECT 1 FROM jsonb_array_elements(coalesce(r.receipt->'outputs','[]')) x WHERE x->'resource'->>'tenantId'=$1 AND x->'resource'->>'workspaceId'=$7 AND x->'resource'->>'id'=$4))
    ORDER BY a.read_at DESC,r.run_id DESC LIMIT $5`,[s.tenantId,i.principal.workspaceId,root.kind,root.id,maxFacts+1,rootRunIds,root.workspaceId])).rows;
  const captured=rows.slice(0,maxFacts);
  const bindings=await ports.bindings(captured.filter(r=>r.workspace_id===i.principal.workspaceId).map(r=>r.run_id));
  const byRun=new Map<string,LineageNode[]>();
  for(const b of bindings){if(!captured.some(r=>r.run_id===b.runId))continue;const values=byRun.get(b.runId)??[];values.push(b.node);byRun.set(b.runId,values);}
  const described=new Map<string,LineageNode|undefined>();
  const describe=async(ref:ResourceRef):Promise<LineageNode|undefined>=>{
    if(!isValid('ResourceRef',ref)||ref.tenantId!==s.tenantId||ref.workspaceId!==i.principal.workspaceId&&ref.kind!=='dataset')return {masked:true};
    const k=`${ref.workspaceId}:${ref.kind}:${ref.id}`;
    if(!described.has(k)){const node=await ports.describe(ref);described.set(k,node===null?{masked:true}:node);}
    return described.get(k);
  };
  const result=new Map<string,LineageItem>();
  const add=(a:LineageNode|undefined,b:LineageNode|undefined,at:Date,columns:Array<{input:string;output:string}>=[])=>{
    if(!a||!b||since&&at<since)return;
    const ak=key(a),bk=key(b),rk=key(primary);
    if(ak===bk)return;
    const direction=ak===rk?'downstream':bk===rk?'upstream':null;
    if(!direction||q.direction&&q.direction!=='both'&&q.direction!==direction)return;
    const other=ak===rk?b:a;
    // Never filter by secret type or deliver contagem/data/colunas from it.
    if('masked' in other){result.set(`masked:${direction}`,{masked:true,direction});return;}
    if(q.type&&q.type!==(other.kind==='dataset'?'table':other.kind)&&q.type!==other.kind)return;
    if(q.columns?.length&&!columns.some(p=>q.columns!.includes(direction==='downstream'?p.input:p.output)))return;
    const k=`${key(other)}:${direction}`,old=result.get(k);
    const item:LineageItem={kind:other.kind==='dataset'?'table':other.kind,id:other.id,name:other.name,...(other.path?{path:other.path}:{}),...(other.resource?{resource:other.resource}:{}),direction,lastActivityAt:at.toISOString(),...(columns.length?{columns}:{} )};
    if(!old||'masked' in old||old.lastActivityAt<item.lastActivityAt)result.set(k,item);
  };
  for(const row of captured){
    if(row.definition_ref&&ports.preview?.(row.definition_ref))continue;
    // Run has the own rules of the owner (including delegation); not just rely on callback.
    const runAllowed=row.workspace_id===i.principal.workspaceId&&await canAccessRun(deps,s,i,row,'read',ctx);
    const definition=row.definition_ref?await describe(row.definition_ref):undefined;
    const bindings=row.workspace_id===i.principal.workspaceId?byRun.get(row.run_id)??[]:[];
    const inputs:SnapshotRef[]=[];
    for(const ref of row.spec.inputs){if(isValid('SnapshotRef',ref)&&await ports.retained(ref,row.read_at))inputs.push(ref);}
    const writeAt=row.receipt?new Date(row.receipt.committedAt):null;
    const outputs:SnapshotRef[]=[];
    if(writeAt&&Number.isFinite(writeAt.getTime()))for(const ref of row.receipt!.outputs){if(isValid('SnapshotRef',ref)&&await ports.retained(ref,writeAt))outputs.push(ref);}
    const related:LineageNode[]=[];
    // Only still retained snapshots can name an internal run. Reset removes
    // the label as well, and the owner port continues to authorize the name.
    if(runAllowed)for(const snapshot of [...outputs,...inputs]){
      const node=await describe(snapshot.resource);if(node)related.push(node);
    }
    const named=[...bindings,...(definition?[definition]:[]),...related].find((n):n is Exclude<LineageNode,{masked:true}>=>!('masked' in n));
    const run:LineageNode=runAllowed?{kind:'run',id:row.run_id,name:lineageRunName(named?.name,row.read_at)}:{masked:true};
    const actors=[run,...(definition?[definition]:[]),...bindings];
    for(const input of inputs){const node=await describe(input.resource);for(const actor of actors)add(node,actor,row.read_at);}
    for(const output of outputs){const node=await describe(output.resource);for(const actor of actors)add(actor,node,writeAt!);}
    for(const input of inputs)for(const output of outputs){
      const pairs=inputs.length===1?await ports.columns(row.run_id,input,output):[];
      add(await describe(input.resource),await describe(output.resource),writeAt!,pairs);
    }
  }
  const items=[...result.values()].sort((a,b)=>('masked' in a?1:0)-('masked' in b?1:0)||('masked' in a||'masked' in b?0:b.lastActivityAt.localeCompare(a.lastActivityAt)));
  return accept(assertValid<LineagePage>('LineagePage',{items:items.slice(0,1000),...(rows.length>maxFacts||items.length>1000?{truncated:true}:{})}));
}
