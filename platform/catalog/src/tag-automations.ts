// Tag Automations (DAT-102 G2): scope rules + conditions + tag actions, executed by the scheduler as the rule owner.
// Each changed asset passes through the metadata service (ASSIGN in tag, APPLY TAG in object) and leaves the audit itself.
import { randomUUID } from 'node:crypto';
import { record } from '@datacube/audit';
import { digest, isValid, Refusal } from '@datacube/contracts-ts';
import type { Principal, TagAutomation, TagAutomationDryRun, TagAutomationRequest, TagAutomationRun } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { currentPolicyVersion, createObjectMetadataService } from '@datacube/policy';
import type { DecideOptions } from '@datacube/policy';
import { nextOccurrence } from '../../jobs/src/cron.ts';
import { assertIdempotencyKey, beginIdempotent, finishIdempotent } from './idempotency.ts';
import { isMetastoreAdmin } from './governed-tags.ts';
import { validTagKey, validTagValue } from './governed-tag-rules.ts';
import { catalogMetadataTarget } from './metadata-target.ts';
import { loadCatalog } from './namespaces.ts';

type Condition=TagAutomationRequest['conditions'][number];
type AutoAction=TagAutomationRequest['actions'][number];
interface Row{tenant_id:string;workspace_id:string;automation_id:string;name:string;definition:TagAutomationRequest;owner_subject_id:string;owner_kind:'human'|'service';status:'active'|'paused';revision:number;last_run_at:Date|null;assets_targeted:number|null;next_run_at:Date|null;created_at:Date;updated_at:Date;deleted_at:Date|null}
export interface TagAutomationsOptions {policy:DecideOptions;now?:()=>Date;/** Owner execution identity (no delegation); absent = not executed by scheduler. */identityFor?:(s:TenantSession,principal:Principal)=>Promise<ResolvedIdentity|null>}
const invalid=(field='body')=>new Refusal(400,'invalid_schema',[{field,reason:'invalid'}]);
const iso=(d:Date)=>new Date(d).toISOString();
const view=(r:Row):TagAutomation=>({id:r.automation_id,...r.definition,status:r.status,ownerSubjectId:r.owner_subject_id,revision:r.revision,lastRunAt:r.last_run_at?iso(r.last_run_at):null,assetsTargeted:r.assets_targeted,createdAt:iso(r.created_at),updatedAt:iso(r.updated_at)});
const usageTypes=['lastQueriedAt','readQueryCount','writeQueryCount'];
interface Candidate{kind:'dataset'|'volume';id:string;name:string;schema:string;description:string|null;owner:string|null;createdAt:Date;updatedAt:Date;tags:Map<string,string|null>;columnTags:Array<Map<string,string|null>>;usage:{last:Date|null;reads:number;writes:number}}
const sinceOrUntil=(value:string,now:Date):Date=>{const m=/^(\d{1,5})d$/.exec(value);if(m)return new Date(now.getTime()-Number(m[1])*86_400_000);const d=new Date(value);if(Number.isNaN(d.getTime()))throw invalid('conditions');return d;};
const text=(v:string|null,c:Condition)=>{
  const a=(v??'').toLowerCase(),b=(c.value??'').toLowerCase();
  switch(c.op){case 'eq':return a===b;case 'neq':return a!==b;case 'contains':return a.includes(b);case 'startsWith':return a.startsWith(b);case 'exists':return !!v;case 'missing':return !v;default:throw invalid('conditions');}
};
const tagMatch=(tags:Map<string,string|null>,c:Condition)=>{
  if(c.key===undefined)throw invalid('conditions');
  if(c.op==='exists')return tags.has(c.key);if(c.op==='missing')return !tags.has(c.key);
  if(c.op==='eq')return tags.has(c.key)&&(tags.get(c.key)??'')===(c.value??'');
  if(c.op==='neq')return !tags.has(c.key)||(tags.get(c.key)??'')!==(c.value??'');
  throw invalid('conditions');
};
export function matches(x:Candidate,conditions:Condition[],now:Date):boolean{
  return conditions.every(c=>{
    switch(c.type){
      case 'name':return text(x.name,c);
      case 'description':return text(x.description,c);
      case 'owner':return text(x.owner,c);
      case 'createdAt':case 'updatedAt':{const at=c.type==='createdAt'?x.createdAt:x.updatedAt,ref=sinceOrUntil(c.value??'',now);return c.op==='before'?at<ref:c.op==='after'?at>ref:(()=>{throw invalid('conditions');})();}
      case 'tag':case 'tagValue':return tagMatch(x.tags,c);
      case 'columnTag':return c.op==='missing'?x.columnTags.every(t=>tagMatch(t,{...c,op:'missing'})):x.columnTags.some(t=>tagMatch(t,c));
      case 'lastQueriedAt':{if(c.op==='missing')return x.usage.last===null;if(c.op==='exists')return x.usage.last!==null;const ref=sinceOrUntil(c.value??'',now);return c.op==='before'?(x.usage.last===null||x.usage.last<ref):c.op==='after'?(x.usage.last!==null&&x.usage.last>ref):(()=>{throw invalid('conditions');})();}
      case 'readQueryCount':case 'writeQueryCount':{const n=c.type==='readQueryCount'?x.usage.reads:x.usage.writes,v=Number(c.value);if(!Number.isFinite(v))throw invalid('conditions');return c.op==='gt'?n>v:c.op==='lt'?n<v:c.op==='eq'?n===v:c.op==='neq'?n!==v:(()=>{throw invalid('conditions');})();}
    }
  });
}
/** The actions of the rule on current asset tags (executive and Dry run use the same account). */
function applyActions(current:ReadonlyArray<{key:string;value?:string}>,actions:AutoAction[]):Array<{key:string;value?:string}>{
  let tags=[...current];
  for(const a of actions){
    tags=tags.filter(t=>a.op==='remove'&&a.value!==undefined?t.key!==a.key||t.value!==a.value:t.key!==a.key);
    if(a.op==='add')tags.push(a.value!==undefined?{key:a.key,value:a.value}:{key:a.key});
  }
  return tags;
}
export function createTagAutomationsService(o:TagAutomationsOptions){
  const policy=o.policy,now=o.now??(()=>new Date());
  const metadata=createObjectMetadataService(policy,catalogMetadataTarget);
  const canSee=async(s:TenantSession,i:ResolvedIdentity,r:Row)=>!i.delegate&&r.owner_subject_id===i.principal.subjectId&&r.owner_kind===i.principal.subjectKind||await isMetastoreAdmin(s,i);
  async function rowOf(s:TenantSession,ws:string,id:string,lock=false){return (await s.query<Row>(`SELECT * FROM dados.tag_automations WHERE tenant_id=$1 AND workspace_id=$2 AND automation_id=$3 AND deleted_at IS NULL${lock?' FOR UPDATE':''}`,[s.tenantId,ws,id])).rows[0];}
  function validate(raw:unknown):TagAutomationRequest{
    if(!isValid('TagAutomationRequest',raw))throw invalid();
    const b=raw as TagAutomationRequest;
    if(b.schedule.timezone&&b.schedule.timezone.toUpperCase()!=='UTC')throw new Refusal(422,'capability_unsupported',[{field:'schedule.timezone',reason:'unsupported'}],{errorClass:'unsupported_statement',message:'Only UTC schedules are supported.'});
    nextOccurrence(b.schedule.cron,now());
    for(const a of b.actions){if(!validTagKey(a.key)||a.value!==undefined&&!validTagValue(a.value))throw invalid('actions');}
    for(const c of b.conditions){if(c.key!==undefined&&!validTagKey(c.key))throw invalid('conditions');matches({kind:'dataset',id:'x',name:'',schema:'',description:null,owner:null,createdAt:new Date(0),updatedAt:new Date(0),tags:new Map(),columnTags:[],usage:{last:null,reads:0,writes:0}},[c],now());}
    return b;
  }
  async function candidates(s:TenantSession,ws:string,def:TagAutomationRequest):Promise<Candidate[]>{
    const {catalog,schemas,assetType}=def.scope,at=now();void at;
    const out:Candidate[]=[];
    if(assetType==='table'){
      const rows=(await s.query<{dataset_id:string;table_name:string;schema_name:string;description:string|null;created_at:Date;updated_at:Date;owner:string|null}>(`SELECT n.dataset_id,n.table_name,n.schema_name,n.description,
          (SELECT min(d.committed_at) FROM dados.datasets d WHERE d.tenant_id=n.tenant_id AND d.workspace_id=n.workspace_id AND d.dataset_id=n.dataset_id) AS created_at,
          (SELECT max(d.committed_at) FROM dados.datasets d WHERE d.tenant_id=n.tenant_id AND d.workspace_id=n.workspace_id AND d.dataset_id=n.dataset_id) AS updated_at,
          (SELECT a.owner_subject_id FROM fundacao.assets a WHERE a.tenant_id=n.tenant_id AND a.workspace_id=n.workspace_id AND a.asset_id=n.dataset_id) AS owner
        FROM dados.table_names n WHERE n.tenant_id=$1 AND n.workspace_id=$2 AND n.catalog_name=$3 AND ($4::text[] IS NULL OR n.schema_name=ANY($4)) ORDER BY n.schema_name,n.table_name LIMIT 5001`,[s.tenantId,ws,catalog,schemas])).rows;
      if(rows.length>5000)throw new Refusal(429,'quota_exceeded');
      for(const r of rows)out.push({kind:'dataset',id:r.dataset_id,name:r.table_name,schema:r.schema_name,description:r.description,owner:r.owner,createdAt:r.created_at??new Date(0),updatedAt:r.updated_at??new Date(0),tags:new Map(),columnTags:[],usage:{last:null,reads:0,writes:0}});
    }else{
      const rows=(await s.query<{volume_id:string;name:string;schema_name:string;comment:string|null;owner_subject_id:string;created_at:Date;updated_at:Date}>('SELECT volume_id,name,schema_name,comment,owner_subject_id,created_at,updated_at FROM dados.volumes WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND ($4::text[] IS NULL OR schema_name=ANY($4)) AND deleted_at IS NULL ORDER BY name LIMIT 5001',[s.tenantId,ws,catalog,schemas])).rows;
      if(rows.length>5000)throw new Refusal(429,'quota_exceeded');
      for(const r of rows)out.push({kind:'volume',id:r.volume_id,name:r.name,schema:r.schema_name,description:r.comment,owner:r.owner_subject_id,createdAt:r.created_at,updatedAt:r.updated_at,tags:new Map(),columnTags:[],usage:{last:null,reads:0,writes:0}});
    }
    if(!out.length)return out;
    const ids=out.map(x=>x.id);
    const tagRows=(await s.query<{resource_kind:string;resource_id:string;value:{tags:Array<{key:string;value?:string}>}}>("SELECT resource_kind,resource_id,value FROM fundacao.object_metadata WHERE tenant_id=$1 AND workspace_id=$2 AND section='tags' AND (resource_kind=ANY($3::text[]) AND resource_id=ANY($4::text[]) OR resource_kind='column' AND split_part(resource_id,'#',1)=ANY($4::text[]))",[s.tenantId,ws,['dataset','volume'],ids])).rows;
    const byId=new Map(out.map(x=>[x.id,x]));
    for(const r of tagRows){
      const map=new Map(r.value.tags.map(t=>[t.key,t.value??null] as [string,string|null]));
      if(r.resource_kind==='column')byId.get(r.resource_id.split('#')[0]!)?.columnTags.push(map);else{const target=byId.get(r.resource_id);if(target)for(const [k,v] of map)target.tags.set(k,v);}
    }
    if(def.conditions.some(c=>usageTypes.includes(c.type))){
      // Approximate use by the table's reading and writing decision trail.
      const usage=(await s.query<{resource_id:string;last:Date;reads:string;writes:string}>("SELECT resource_id,max(occurred_at) FILTER (WHERE operation='read') AS last,count(*) FILTER (WHERE operation='read')::text AS reads,count(*) FILTER (WHERE operation IN('write','replace_snapshot'))::text AS writes FROM fundacao.audit WHERE tenant_id=$1 AND workspace_id=$2 AND resource_kind=ANY($3::text[]) AND resource_id=ANY($4::text[]) AND decision='allowed' GROUP BY resource_id",[s.tenantId,ws,['dataset','volume'],ids])).rows;
      for(const u of usage){const c=byId.get(u.resource_id);if(c)c.usage={last:u.last,reads:Number(u.reads),writes:Number(u.writes)};}
    }
    return out;
  }
  async function execute(s:TenantSession,i:ResolvedIdentity,row:Row,ctx:{requestId:string}):Promise<TagAutomationRun>{
    const ws=row.workspace_id,started=now(),def=row.definition;
    const targeted=(await candidates(s,ws,def)).filter(c=>matches(c,def.conditions,started));
    let changed=0;
    for(const c of targeted){
      try{
        const before=await metadata.get(s,i,'tags',c.kind,c.id,{tags:[]},ctx) as {tags:Array<{key:string;value?:string}>;revision:number};
        const tags=applyActions(before.tags,def.actions);
        // No difference does not record (dempotent between executions).
        const same=digest([...tags].sort((x,y)=>x.key.localeCompare(y.key)))===digest([...before.tags].sort((x,y)=>x.key.localeCompare(y.key)));
        if(same)continue;
        await metadata.put(s,i,'tags',c.kind,c.id,{tags},before.revision,'tagauto-'+digest({r:row.automation_id,c:c.id,rev:before.revision}).slice(7,40),ctx);
        changed++;
        await record(s,{principal:i.principal,operation:'tag-automation.apply',resource:{kind:c.kind,id:c.id},decision:'allowed',policyVersion:await currentPolicyVersion(s,ws,policy.versionKey),requestId:ctx.requestId,payload:{automation:row.automation_id}});
      }catch(e){if(!(e instanceof Refusal)||e.status>=500)throw e;/* without ASSIGN or APPLY TAG: the asset stays as it is */}
    }
    const finished=now(),id='run-'+randomUUID();
    await s.query('INSERT INTO dados.tag_automation_runs(tenant_id,workspace_id,run_id,automation_id,started_at,finished_at,assets_targeted,assets_changed) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[s.tenantId,ws,id,row.automation_id,started,finished,targeted.length,changed]);
    await s.query('UPDATE dados.tag_automations SET last_run_at=$4,assets_targeted=$5,next_run_at=$6 WHERE tenant_id=$1 AND workspace_id=$2 AND automation_id=$3',[s.tenantId,ws,row.automation_id,finished,targeted.length,row.status==='active'?nextOccurrence(def.schedule.cron,finished):null]);
    return {id,automationId:row.automation_id,startedAt:iso(started),finishedAt:iso(finished),assetsTargeted:targeted.length,assetsChanged:changed};
  }
  return {
    async list(s:TenantSession,i:ResolvedIdentity,ctx:{requestId:string}){
      void ctx;const rows=(await s.query<Row>('SELECT * FROM dados.tag_automations WHERE tenant_id=$1 AND workspace_id=$2 AND deleted_at IS NULL ORDER BY name,automation_id LIMIT 1000',[s.tenantId,i.principal.workspaceId])).rows;
      const items:TagAutomation[]=[];for(const r of rows)if(await canSee(s,i,r))items.push(view(r));return {items};
    },
    async save(s:TenantSession,i:ResolvedIdentity,id:string|null,raw:unknown,expected:number|null,key:string,ctx:{requestId:string}):Promise<TagAutomation>{
      const body=validate(raw);assertIdempotencyKey(key);const ws=i.principal.workspaceId;
      if(!await loadCatalog(s,ws,body.scope.catalog))throw new Refusal(404,'not_found');
      const hash=digest({ws,id,body,expected}),operation='tag-automation.save';
      const receipt=await beginIdempotent<TagAutomation>(s,i.principal.subjectId,operation,key,hash);if(receipt.replay)return receipt.replay;
      const prior=id?await rowOf(s,ws,id,true):undefined;
      if(id&&(!prior||!await canSee(s,i,prior)))throw new Refusal(404,'not_found');
      if((prior?.revision??null)!==expected)throw new Refusal(409,'revision_conflict');
      if(!prior&&(await s.query<{n:number}>('SELECT count(*)::int n FROM dados.tag_automations WHERE tenant_id=$1 AND workspace_id=$2 AND deleted_at IS NULL',[s.tenantId,ws])).rows[0]!.n>=200)throw new Refusal(429,'quota_exceeded');
      const status=body.status??prior?.status??'active',at=now(),next=status==='active'?nextOccurrence(body.schedule.cron,at):null,revision=(prior?.revision??0)+1,automationId=prior?.automation_id??'auto-'+randomUUID();
      const row=(await s.query<Row>(`INSERT INTO dados.tag_automations(tenant_id,workspace_id,automation_id,name,definition,owner_subject_id,owner_kind,status,revision,next_run_at,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11)
        ON CONFLICT(tenant_id,workspace_id,automation_id) DO UPDATE SET name=EXCLUDED.name,definition=EXCLUDED.definition,status=EXCLUDED.status,revision=EXCLUDED.revision,next_run_at=EXCLUDED.next_run_at,updated_at=EXCLUDED.updated_at RETURNING *`,
        [s.tenantId,ws,automationId,body.name,JSON.stringify({...body,status}),prior?.owner_subject_id??i.principal.subjectId,prior?.owner_kind??i.principal.subjectKind,status,revision,next,at])).rows[0]!;
      await record(s,{principal:i.principal,operation:'tag-automation.save',resource:{kind:'tag_automation',id:automationId},decision:'allowed',policyVersion:await currentPolicyVersion(s,ws,policy.versionKey),requestId:ctx.requestId,payload:{revision,digest:hash}});
      const result=view(row);await finishIdempotent(s,i.principal.subjectId,operation,key,hash,result);return result;
    },
    async remove(s:TenantSession,i:ResolvedIdentity,id:string,expected:number,key:string,ctx:{requestId:string}):Promise<TagAutomation>{
      assertIdempotencyKey(key);const ws=i.principal.workspaceId;
      const hash=digest({ws,id,expected}),operation='tag-automation.delete',receipt=await beginIdempotent<TagAutomation>(s,i.principal.subjectId,operation,key,hash);if(receipt.replay)return receipt.replay;
      const prior=await rowOf(s,ws,id,true);if(!prior||!await canSee(s,i,prior))throw new Refusal(404,'not_found');
      if(prior.revision!==expected)throw new Refusal(409,'revision_conflict');
      await s.query('UPDATE dados.tag_automations SET deleted_at=clock_timestamp(),revision=revision+1,next_run_at=NULL WHERE tenant_id=$1 AND workspace_id=$2 AND automation_id=$3',[s.tenantId,ws,id]);
      await record(s,{principal:i.principal,operation:'tag-automation.delete',resource:{kind:'tag_automation',id},decision:'allowed',policyVersion:await currentPolicyVersion(s,ws,policy.versionKey),requestId:ctx.requestId,payload:{}});
      const result=view({...prior,revision:prior.revision+1});await finishIdempotent(s,i.principal.subjectId,operation,key,hash,result);return result;
    },
    /** Dry run (DAT-248, GOV-10): same assets, conditions and execution actions, with the permissions of those who ask and without recording
     * anything. Only the assets whose tags they ask can read enter; up to 100 changes are listed (truncated says if there are more). */
    async dryRun(s:TenantSession,i:ResolvedIdentity,raw:unknown,ctx:{requestId:string}):Promise<TagAutomationDryRun>{
      const body=validate(raw),ws=i.principal.workspaceId,at=now();
      if(!await loadCatalog(s,ws,body.scope.catalog))throw new Refusal(404,'not_found');
      const items:TagAutomationDryRun['items']=[];let targeted=0,changed=0;
      const same=(a:{key:string;value?:string},b:{key:string;value?:string})=>a.key===b.key&&(a.value??null)===(b.value??null);
      for(const c of (await candidates(s,ws,body)).filter(c=>matches(c,body.conditions,at))){
        let before:Array<{key:string;value?:string}>;
        try{before=(await metadata.get(s,i,'tags',c.kind,c.id,{tags:[]},ctx) as {tags:Array<{key:string;value?:string}>}).tags;}catch(e){if(e instanceof Refusal&&e.status<500)continue;throw e;}
        targeted++;
        const after=applyActions(before,body.actions),add=after.filter(t=>!before.some(b=>same(b,t))),remove=before.filter(b=>!after.some(t=>same(b,t)));
        if(!add.length&&!remove.length)continue;
        changed++;
        if(items.length<100)items.push({kind:c.kind,id:c.id,name:c.name,schema:c.schema,add,remove});
      }
      await record(s,{principal:i.principal,operation:'tag-automation.dry-run',resource:{kind:'catalog',id:body.scope.catalog},decision:'allowed',policyVersion:await currentPolicyVersion(s,ws,policy.versionKey),requestId:ctx.requestId,payload:{assetsTargeted:targeted,assetsChanged:changed}});
      return {assetsTargeted:targeted,assetsChanged:changed,truncated:changed>items.length,items};
    },
    /** Manual execution: only the owner (or administrator) with the permissions of the caller itself. */
    async run(s:TenantSession,i:ResolvedIdentity,id:string,key:string,ctx:{requestId:string}):Promise<TagAutomationRun>{
      assertIdempotencyKey(key);const ws=i.principal.workspaceId;
      const row=await rowOf(s,ws,id,true);if(!row||!await canSee(s,i,row))throw new Refusal(404,'not_found');
      // The administrator executes as the owner when the scheduler can mount his identity, but as himself.
      const owner=(row.owner_subject_id===i.principal.subjectId&&row.owner_kind===i.principal.subjectKind)?i:(await o.identityFor?.(s,{...i.principal,subjectId:row.owner_subject_id,subjectKind:row.owner_kind,groups:[]}))??null;
      if(!owner)throw new Refusal(403,'forbidden');
      return execute(s,owner,row,ctx);
    },
    /** Scheduler: executes the expired rules as the owner; unvalid owner pauses the rule. */
    async tick(s:TenantSession,ctx:{requestId:string}):Promise<number>{
      const due=(await s.query<Row>("SELECT * FROM dados.tag_automations WHERE tenant_id=$1 AND status='active' AND deleted_at IS NULL AND next_run_at<=$2 ORDER BY next_run_at LIMIT 5 FOR UPDATE SKIP LOCKED",[s.tenantId,now()])).rows;
      let ran=0;
      for(const row of due){
        const principal:Principal={tenantId:row.tenant_id,workspaceId:row.workspace_id,subjectId:row.owner_subject_id,subjectKind:row.owner_kind,groups:[],purpose:'tag-automation',sessionExpiresAt:new Date(now().getTime()+900_000).toISOString()};
        const identity=await o.identityFor?.(s,principal)??null;
        if(!identity){await s.query("UPDATE dados.tag_automations SET status='paused',next_run_at=NULL WHERE tenant_id=$1 AND workspace_id=$2 AND automation_id=$3",[s.tenantId,row.workspace_id,row.automation_id]);continue;}
        await execute(s,identity,row,ctx);ran++;
      }
      return ran;
    },
  };
}
