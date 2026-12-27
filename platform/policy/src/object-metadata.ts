// Shared presentation metadata. Owner validates existence and policy decides access to each operation.
import { record } from '@datacube/audit';
import { digest, Refusal } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { currentPolicyVersion, decideCatalogAndAudit,catalogBindingAccess,markingsAllow,checkpointStatus,checkpointActionOf } from './index.ts';
import type { DecideOptions } from './index.ts';
import { ownsPermissionTargetAt } from './permissions.ts';
import type { PermissionTarget } from './permissions.ts';

export type MetadataSection = 'tags' | 'access-request-destinations' | 'classification' | 'workspaces';
export type MetadataTarget = PermissionTarget & { id?: string; storageId?:string; storageKind?:string; requiredColumn?: string; tagParents?: Array<{kind:string;id:string}>;
  lockTags?:()=>Promise<void>; projectTags?:(tags:string[],actor:ResolvedIdentity['principal'],at:Date)=>Promise<void>;
  validateTags?:(i:ResolvedIdentity,tags:Array<{key:string;value?:string}>,policy:DecideOptions,ctx:{requestId:string})=>Promise<void> };
export type MetadataTargetPort = (s: TenantSession, ws: string, kind: string, id: string) => Promise<MetadataTarget | null>;
const invalid = () => new Refusal(400, 'invalid_schema');
export function createObjectMetadataService(policy: DecideOptions, target: MetadataTargetPort) {
  async function authorize(s: TenantSession, i: ResolvedIdentity, kind: string, id: string, write: boolean, ctx: { requestId: string }, section?: MetadataSection,sourceWorkspaceId?:string) {
    if (i.principal.tenantId !== s.tenantId) throw new Refusal(404,'not_found');
    if(sourceWorkspaceId&&sourceWorkspaceId!==i.principal.workspaceId&&!['catalog','schema','dataset','column','volume'].includes(kind))throw new Refusal(404,'not_found');
    const item = await target(s, sourceWorkspaceId??i.principal.workspaceId, kind, id);
    if (!item) throw new Refusal(404, 'not_found');
    const ws=item.workspaceId??i.principal.workspaceId;
    const ref={tenantId:s.tenantId,workspaceId:ws,kind:item.resourceKind,id:item.id??id,version:item.revision};
    if(!await catalogBindingAccess(s,i,ref,'read'))throw new Refusal(404,'not_found');
    // Same criteria as the permission service: computer authorship does not grant power.
    const own = !['compute_pool','notification_destination'].includes(item.resourceKind) && await ownsPermissionTargetAt(s,i,item);
    // As in the reference, APPLY TAG plus USE CATALOG and USE SCHEMA are enough to apply tag: does not require reading the data. Visibility comes from USE in the parents (below).
    const applyTag = write && section === 'tags' && ['catalog','schema','dataset','column','volume','view','function','model'].includes(kind);
    for (const operation of applyTag ? ['apply_tag'] : write ? ['read','write'] : ['read']) {
      // DAT-248 (6a): read_only link refuses writing with 403 after confirming the reading (who does not read continues with 404), including for the owner.
      if(operation!=='read'&&!await catalogBindingAccess(s,i,ref,'write'))throw new Refusal(403,'forbidden');
      if (own) {
        await record(s,{principal:i.principal,operation:`metadata.${operation}`,resource:{kind:item.resourceKind,id:item.id??id},decision:'allowed',policyVersion:await currentPolicyVersion(s,ws,policy.versionKey),requestId:ctx.requestId,payload:{owner:true,storageWorkspaceId:ws}});
        continue;
      }
      let { decision } = await decideCatalogAndAudit(s, i, { resource: { tenantId: s.tenantId, workspaceId: ws, kind: item.resourceKind, id: item.id ?? id, version: item.revision }, operation, purpose: i.principal.purpose }, ctx, policy);
      // APPLY TAG granted in the scheme or catalog is valid for tables and columns below, as in the reference. Only operation apply_tag inherits: nothing here grants reading.
      if (!decision.allow && operation === 'apply_tag') for (const parent of [...(item.tagParents ?? [])].reverse()) {
        const inherited = (await decideCatalogAndAudit(s, i, { resource: { tenantId: s.tenantId, workspaceId: ws, ...parent, version: 'current' }, operation, purpose: i.principal.purpose }, ctx, policy)).decision;
        if (!inherited.allow) continue;
        // Marks and checkpoints are from the table itself: the inheritance only grants APPLY TAG, never dispenses these controls (view checkpoint included, not to reveal tags and revision).
        const kind = item.resourceKind, rid = item.id ?? id, action = checkpointActionOf(kind, 'read');
        if (!await markingsAllow(s, i, ws, kind, rid) || action && !(await checkpointStatus(s, i, ws, kind, rid, action, policy.now?.() ?? new Date())).satisfied) break;
        decision = inherited; break;
      }
      if (!decision.allow || write && decision.rowFilterDigest !== null || operation === 'read' && item.requiredColumn && !decision.allowedColumns.includes(item.requiredColumn)) {
        await record(s,{principal:i.principal,operation:'metadata.access',resource:{kind:item.resourceKind,id:item.id??id},decision:'denied',policyVersion:decision.policyVersion,requestId:ctx.requestId,payload:{operation}});
        throw new Refusal(404,'not_found');
      }
    }
    if (write && section === 'tags' && !own) for (const parent of item.tagParents ?? []) {
      const {decision} = await decideCatalogAndAudit(s,i,{resource:{tenantId:s.tenantId,workspaceId:ws,...parent,version:'current'},operation:parent.kind==='catalog'?'use_catalog':'use_schema',purpose:i.principal.purpose},ctx,policy);
      if (!decision.allow) throw new Refusal(404,'not_found');
    }
    return item;
  }
  async function read<T extends object>(s: TenantSession, i: ResolvedIdentity, section: MetadataSection, kind: string, id: string, fallback: T,ws=i.principal.workspaceId) {
    const row = (await s.query<{value: T; revision: number}>('SELECT value,revision FROM fundacao.object_metadata WHERE tenant_id=$1 AND workspace_id=$2 AND resource_kind=$3 AND resource_id=$4 AND section=$5', [s.tenantId,ws,kind,id,section])).rows[0];
    return { ...(row?.value ?? fallback), revision: row?.revision ?? 1 };
  }
  return {
    authorize,
    async get<T extends object>(s: TenantSession, i: ResolvedIdentity, section: MetadataSection, kind: string, id: string, fallback: T, ctx: {requestId: string},sourceWorkspaceId?:string) {
      const item=await authorize(s,i,kind,id,false,ctx,undefined,sourceWorkspaceId);
      return read(s,i,section,item.storageKind??kind,item.storageId??id,fallback,item.workspaceId??i.principal.workspaceId);
    },
    /** Current tags read by those who will write them: the same authorization of writing (APPLY TAG does not require reading the data). */
    async tagsForWrite(s: TenantSession, i: ResolvedIdentity, kind: string, id: string, ctx: {requestId: string}) {
      const item=await authorize(s,i,kind,id,true,ctx,'tags');
      return read(s,i,'tags',item.storageKind??kind,item.storageId??id,{tags:[]},item.workspaceId??i.principal.workspaceId);
    },
    async put(s: TenantSession, i: ResolvedIdentity, section: MetadataSection, kind: string, id: string, value: object, expected: number, key: string, ctx: {requestId: string}) {
      if (!Number.isSafeInteger(expected) || expected < 1 || !/^[\x21-\x7e]{1,128}$/.test(key)) throw invalid();
      await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`policies\n${s.tenantId}\nmetastore`]);
      const item=await authorize(s,i,kind,id,true,ctx,section);
      const ws=item.workspaceId??i.principal.workspaceId;
      await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`policies\n${s.tenantId}\n${ws}`]);
      if(section==='tags')await item.validateTags?.(i,(value as {tags:Array<{key:string;value?:string}>}).tags,policy,ctx);
      if(section==='tags')await item.lockTags?.();
      kind=item.storageKind??kind;id=item.storageId??id;
      const operation = `metadata.${section}.${digest({ws,kind,id}).slice(7,39)}`;
      await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`${s.tenantId}/${ws}/${kind}/${id}/${section}`]);
      const hash = digest({value,expected,...(ws!==i.principal.workspaceId?{consumerWorkspaceId:i.principal.workspaceId}:{})});
      const receipt = (await s.query<{payload_digest: string; receipt: {result: object}}>('SELECT payload_digest,receipt FROM fundacao.idempotency WHERE tenant_id=$1 AND subject_id=$2 AND operation=$3 AND key=$4 AND expires_at>clock_timestamp()',[s.tenantId,i.principal.subjectId,operation,key])).rows[0];
      if (receipt) { if (receipt.payload_digest !== hash) throw new Refusal(409,'idempotency_conflict'); return receipt.receipt.result; }
      if (section === 'tags' && kind === 'column') {
        const table = id.split('#')[0]!;
        await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`column-tags/${s.tenantId}/${ws}/${table}`]);
        const count = (await s.query<{n:string}>(`SELECT coalesce(sum(jsonb_array_length(value->'tags')),0)::text AS n FROM fundacao.object_metadata
          WHERE tenant_id=$1 AND workspace_id=$2 AND resource_kind='column' AND section='tags' AND resource_id<>$3 AND starts_with(resource_id,$4)`,[s.tenantId,ws,id,table+'#'])).rows[0]!;
        if (Number(count.n)+(value as {tags:unknown[]}).tags.length>1000) throw new Refusal(400,'invalid_schema',[{field:'tags',reason:'invalid'}]);
      }
      const before = await read(s,i,section,kind,id,{},ws);
      if (before.revision !== expected) throw new Refusal(409,'revision_conflict');
      if(section==='tags')await item.projectTags?.((value as {tags:Array<{key:string}>}).tags.filter(tag=>!tag.key.startsWith('system.')).map(tag=>tag.key),i.principal,policy.now?.()??new Date());
      const result = {...value,revision:expected+1};
      await s.query(`INSERT INTO fundacao.object_metadata(tenant_id,workspace_id,resource_kind,resource_id,section,value,revision,updated_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8)
        ON CONFLICT(tenant_id,workspace_id,resource_kind,resource_id,section) DO UPDATE SET value=EXCLUDED.value,revision=EXCLUDED.revision,updated_by=EXCLUDED.updated_by,updated_at=clock_timestamp()`,[s.tenantId,ws,kind,id,section,JSON.stringify(value),result.revision,i.principal.subjectId]);
      await record(s,{principal:i.principal,operation:`metadata.${section}.write`,resource:{kind:item.resourceKind,id:item.id??id},decision:'allowed',policyVersion:await currentPolicyVersion(s,ws,policy.versionKey),requestId:ctx.requestId,payload:{digest:hash,revision:result.revision}});
      await s.query('DELETE FROM fundacao.idempotency WHERE tenant_id=$1 AND subject_id=$2 AND operation=$3 AND key=$4 AND expires_at<=clock_timestamp()',[s.tenantId,i.principal.subjectId,operation,key]);
      await s.query(`INSERT INTO fundacao.idempotency(tenant_id,subject_id,operation,key,payload_digest,receipt,expires_at) VALUES($1,$2,$3,$4,$5,$6,clock_timestamp()+interval '24 hours')`,[s.tenantId,i.principal.subjectId,operation,key,hash,JSON.stringify({result})]);
      return result;
    },
    async keys(s: TenantSession, i: ResolvedIdentity, prefix: string, ctx: {requestId:string},valuePrefix?:string) {
      if(typeof prefix!=='string'||prefix.length>256||prefix.includes('\u0000')||valuePrefix!==undefined&&(typeof valuePrefix!=='string'||valuePrefix.length>256||valuePrefix.includes('\u0000')))throw invalid();
      const keys = new Map<string,Set<string>>();
      let after=['',''];
      for(let batch=0;batch<50;batch++){
      const rows = (await s.query<{resource_kind:string;resource_id:string;value:{tags:Array<{key:string}>}}>(`SELECT resource_kind,resource_id,value FROM fundacao.object_metadata WHERE tenant_id=$1 AND workspace_id=$2 AND section='tags'
        AND (resource_kind,resource_id)>($3,$4) AND EXISTS(SELECT 1 FROM jsonb_array_elements(value->'tags') tag WHERE starts_with(tag->>'key',$5) AND ($6::text IS NULL OR starts_with(tag->>'value',$6)))
        ORDER BY resource_kind,resource_id LIMIT 100`,[s.tenantId,i.principal.workspaceId,...after,prefix,valuePrefix??null])).rows;
      for (const row of rows) {
        after=[row.resource_kind,row.resource_id];
        try { await authorize(s,i,row.resource_kind,row.resource_id,false,ctx); }
        catch (e) { if (e instanceof Refusal && e.status===404) continue; throw e; }
        for (const tag of row.value.tags as Array<{key:string;value?:string}>) if (tag.key.startsWith(prefix)&&(valuePrefix===undefined||tag.value!==undefined&&tag.value.startsWith(valuePrefix))) {
          const values = keys.get(tag.key) ?? new Set<string>(); if(tag.value!==undefined)values.add(tag.value);keys.set(tag.key,values);
        }
      }
      if(rows.length<100||keys.size>=200)break;
      }
      return {items:[...keys].sort(([a],[b])=>a.localeCompare(b)).slice(0,200).map(([key,values])=>({key,values:[...values].sort().slice(0,100)}))};
    },
  };
}
