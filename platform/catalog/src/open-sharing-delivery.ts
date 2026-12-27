// Local delivery: Policy continues authorization owner; these tables only record the provenance.
import {digest,isValid,Refusal} from '@datacube/contracts-ts';
import type {OpenSharingDelivery,OpenSharingDeliveryRequest} from '@datacube/contracts-ts';
import {findMemberships} from '@datacube/identity';
import {openSharingSourceAuthority,publishPolicy} from '@datacube/policy';
import type {OpenSharingSource} from '@datacube/policy';
import {sharingAudit,sharingCanManage,sharingLock} from './open-sharing.ts';
import type {OpenSharingContext} from './open-sharing.ts';
import {assertIdempotencyKey,beginIdempotent,finishIdempotent} from './idempotency.ts';
import {Denied,hidden} from './outcome.ts';

interface Share {owner_subject_id:string;owner_kind:'human'|'service';revision:number;state:OpenSharingDelivery['state']}
interface Asset extends OpenSharingSource {asset_id:string;catalog_id:string;table_name:string;schema_def:{columns:{name:string}[]}}
interface Recipient {recipient_id:string;consumer_workspace_id:string;subject_id:string;subject_kind:'human'|'service';revoked_at:Date|null;authentication_type:'local'|'open'}
const conflict=()=>new Refusal(409,'revision_conflict');
async function share(c:OpenSharingContext,id:string){return (await c.session.query<Share>('SELECT * FROM dados.open_shares WHERE tenant_id=$1 AND workspace_id=$2 AND share_id=$3',[c.session.tenantId,c.identity.principal.workspaceId,id])).rows[0];}
async function projection(c:OpenSharingContext,id:string,r:Share):Promise<OpenSharingDelivery>{
 const p=[c.session.tenantId,c.identity.principal.workspaceId,id];
 const assets=(await c.session.query<{dataset_id:string;allowed_columns:string[];catalog_name:string;schema_name:string;table_name:string}>('SELECT dataset_id,allowed_columns,catalog_name,schema_name,table_name FROM dados.open_share_assets WHERE tenant_id=$1 AND workspace_id=$2 AND share_id=$3 AND active ORDER BY dataset_id',p)).rows;
 const recipients=(await c.session.query<{recipient_id:string}>('SELECT recipient_id FROM dados.open_share_assignments WHERE tenant_id=$1 AND workspace_id=$2 AND share_id=$3 AND active ORDER BY recipient_id',p)).rows;
 return {shareId:id,revision:r.revision,state:r.state,assets:assets.map(a=>({datasetId:a.dataset_id,columns:a.allowed_columns,catalog:a.catalog_name,schema:a.schema_name,table:a.table_name})),recipientIds:recipients.map(v=>v.recipient_id)};
}
async function source(c:OpenSharingContext,r:Share,dataset:string,columns:string[]):Promise<Asset|Denied>{
 const ws=c.identity.principal.workspaceId;
 const a=(await c.session.query<Asset>(`SELECT f.asset_id,f.owner_subject_id AS publisher_id,coalesce(f.owner_kind,'human') AS publisher_kind,
  f.workspace_id AS source_workspace_id,f.asset_id AS dataset_id,h.schema_def,n.catalog_name,n.schema_name,n.table_name,ca.catalog_id,ca.isolation_mode,
  ca.owner_subject_id AS catalog_owner_id,ca.owner_kind AS catalog_owner_kind,ns.owner_subject_id AS schema_owner_id,ns.owner_kind AS schema_owner_kind,pb.access AS source_access
  FROM fundacao.assets f JOIN LATERAL(SELECT schema_def,superseded_by FROM dados.datasets d WHERE d.tenant_id=f.tenant_id AND d.workspace_id=f.workspace_id AND d.dataset_id=f.asset_id ORDER BY version_no DESC LIMIT 1) h ON h.superseded_by IS NULL
  JOIN dados.table_names n ON n.tenant_id=f.tenant_id AND n.workspace_id=f.workspace_id AND n.dataset_id=f.asset_id
  JOIN dados.catalogs ca ON ca.tenant_id=n.tenant_id AND ca.workspace_id=n.workspace_id AND ca.catalog_name=n.catalog_name
  JOIN dados.schemas ns ON ns.tenant_id=n.tenant_id AND ns.workspace_id=n.workspace_id AND ns.catalog_name=n.catalog_name AND ns.schema_name=n.schema_name
  LEFT JOIN dados.catalog_workspace_bindings pb ON pb.tenant_id=ca.tenant_id AND pb.catalog_id=ca.catalog_id AND pb.consumer_workspace_id=f.workspace_id
  WHERE f.tenant_id=$1 AND f.workspace_id=$2 AND f.asset_id=$3 AND f.kind='dataset' AND f.deleted_at IS NULL
  AND NOT EXISTS(SELECT 1 FROM fundacao.deletion_ledger dl WHERE dl.tenant_id=f.tenant_id AND dl.workspace_id=f.workspace_id AND dl.resource_kind='dataset' AND dl.resource_id=f.asset_id)`,[c.session.tenantId,ws,dataset])).rows[0];
 if(!a||a.publisher_id!==r.owner_subject_id||a.publisher_kind!==r.owner_kind)return hidden();
 a.allowed_columns=[...columns].sort();a.publisher_purpose=c.identity.principal.purpose;
 if(columns.some(v=>!a.schema_def.columns.some(col=>col.name===v)))throw new Refusal(400,'invalid_schema',[{field:'columns',reason:'invalid'}]);
 if(!(await openSharingSourceAuthority(c.session,a)).allowed)return new Denied(403,'forbidden');
 return a;
}
export function createOpenSharingDelivery(){return {
 async get(c:OpenSharingContext,id:string):Promise<OpenSharingDelivery|Denied>{
  const r=await share(c,id);if(!r||!await sharingCanManage(c,r)){await sharingAudit(c,'share','delivery.read',id,false);return hidden();}
  await sharingAudit(c,'share','delivery.read',id,true);return projection(c,id,r);
 },
 async save(c:OpenSharingContext,id:string,raw:unknown,revision:number,key:string):Promise<OpenSharingDelivery|Denied>{
  if(!isValid('OpenSharingDeliveryRequest',raw)||JSON.stringify(raw).includes('\\u0000'))throw new Refusal(400,'invalid_schema',[{field:'body',reason:'invalid'}]);
  const v=raw as OpenSharingDeliveryRequest,p=c.identity.principal,s=c.session;assertIdempotencyKey(key);
  if(new Set(v.assets.map(a=>a.datasetId)).size!==v.assets.length)throw new Refusal(400,'invalid_schema',[{field:'assets',reason:'invalid'}]);
  const targets=(await s.query<Recipient>('SELECT * FROM dados.open_share_recipients WHERE tenant_id=$1 AND workspace_id=$2 AND recipient_id=ANY($3::text[]) ORDER BY recipient_id',[s.tenantId,p.workspaceId,v.recipientIds])).rows;
  await sharingLock(c,targets.map(r=>r.consumer_workspace_id));
  const recipientRows=(await s.query<Recipient>('SELECT * FROM dados.open_share_recipients WHERE tenant_id=$1 AND workspace_id=$2 AND recipient_id=ANY($3::text[]) ORDER BY recipient_id',[s.tenantId,p.workspaceId,v.recipientIds])).rows;
  const r=await share(c,id);if(!r||!await sharingCanManage(c,r)){await sharingAudit(c,'share','delivery.update',id,false);return hidden();}
  if(v.state==='active'&&recipientRows.some(r=>r.revoked_at!==null)){await sharingAudit(c,'share','delivery.update',id,false);return hidden();}
  if(v.state==='active'&&recipientRows.some(r=>r.authentication_type==='open')&&!(await s.query('SELECT 1 FROM dados.metastores WHERE tenant_id=$1 AND external_sharing_enabled',[s.tenantId])).rows.length){await sharingAudit(c,'share','delivery.update',id,false);return hidden();}
  const op='open-sharing.delivery:'+p.workspaceId,hash=digest({id,v,revision});
  const prior=await beginIdempotent<{id:string}>(s,p.subjectId,op,key,hash);
  // A receipt never re-enables concessions or returns the pre-revocation configuration.
  if(prior.replay)return projection(c,id,r);
  if(r.revision!==revision)throw conflict();
  if(r.state==='trashed'&&v.state!=='trashed')throw new Refusal(409,'invalid_transition');
  if(recipientRows.length!==v.recipientIds.length)return hidden();
  for(const recipient of recipientRows)for(const ws of new Set([p.workspaceId,recipient.consumer_workspace_id])){
   if(!(await findMemberships(s,recipient.subject_id,ws)).some(m=>m.state==='active'&&m.subjectKind===recipient.subject_kind)){
    if(v.state==='active')return hidden();
   }
  }
  const assets:Asset[]=[];
  for(const requested of v.assets){
   const current=await source(c,r,requested.datasetId,requested.columns);
   if(current instanceof Denied){await sharingAudit(c,'share','delivery.update',id,false);return current;}
   assets.push(current);
  }
  // Disable does not need font or membership:[] always allows to revoke an orphaned share.
  const args=[s.tenantId,p.workspaceId,id];
  const previous=(await s.query<{policy_id:string;policy_workspace_id:string;resource_kind:string;resource_id:string;subject_id:string;subject_kind:'human'|'service';operations:string[]}>(`SELECT g.*,ep.subject_id,ep.subject_kind,ep.operations FROM dados.open_share_grants g JOIN fundacao.effective_policies ep
   ON ep.tenant_id=g.tenant_id AND ep.workspace_id=g.policy_workspace_id AND ep.policy_id=g.policy_id WHERE g.tenant_id=$1 AND g.workspace_id=$2 AND g.share_id=$3 AND g.active ORDER BY g.policy_id`,args)).rows;
  for(const old of previous)await publishPolicy(s,{actor:p,requestId:c.requestId},{workspaceId:old.policy_workspace_id,policyId:old.policy_id,subject:{kind:old.subject_kind,id:old.subject_id},resource:{kind:old.resource_kind,id:old.resource_id},operations:old.operations,expiresAt:new Date(0)});
  for(const table of ['open_share_grants','open_share_catalog_bindings','open_share_assignments','open_share_assets'])await s.query(`UPDATE dados.${table} SET active=false,revision=revision+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND share_id=$3 AND active`,args);
  for(const a of assets){
   const assetId='asset-'+digest({dataset:a.dataset_id,ws:p.workspaceId}).slice(7);
   await s.query(`INSERT INTO dados.open_share_assets(tenant_id,workspace_id,share_id,asset_id,source_workspace_id,catalog_id,catalog_name,schema_name,table_name,dataset_id,allowed_columns,owner_subject_id,owner_kind,publisher_purpose)
    VALUES($1,$2,$3,$4,$2,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT(tenant_id,workspace_id,share_id,asset_id) DO UPDATE SET active=true,revision=open_share_assets.revision+1,updated_at=clock_timestamp(),
    catalog_id=excluded.catalog_id,catalog_name=excluded.catalog_name,schema_name=excluded.schema_name,table_name=excluded.table_name,allowed_columns=excluded.allowed_columns,publisher_purpose=excluded.publisher_purpose`,[...args,assetId,a.catalog_id,a.catalog_name,a.schema_name,a.table_name,a.dataset_id,a.allowed_columns,r.owner_subject_id,r.owner_kind,a.publisher_purpose]);
   a.asset_id=assetId;
  }
  for(const recipient of recipientRows){
   await s.query(`INSERT INTO dados.open_share_assignments(tenant_id,workspace_id,share_id,recipient_id) VALUES($1,$2,$3,$4) ON CONFLICT(tenant_id,workspace_id,share_id,recipient_id) DO UPDATE SET active=true,revision=open_share_assignments.revision+1,updated_at=clock_timestamp()`,[...args,recipient.recipient_id]);
   if(v.state!=='active')continue;
   for(const a of assets){
    await s.query(`INSERT INTO dados.open_share_catalog_bindings(tenant_id,workspace_id,share_id,recipient_id,catalog_id,consumer_workspace_id) VALUES($1,$2,$3,$4,$5,$6)
     ON CONFLICT(tenant_id,workspace_id,share_id,recipient_id,catalog_id) DO UPDATE SET active=true,revision=open_share_catalog_bindings.revision+1,updated_at=clock_timestamp()`,[...args,recipient.recipient_id,a.catalog_id,recipient.consumer_workspace_id]);
    for(const resource of [{kind:'dataset',id:a.dataset_id,operations:['read','browse','read_metadata'],columns:a.allowed_columns},{kind:'catalog',id:a.catalog_name,operations:['use_catalog'],columns:[]},{kind:'schema',id:a.catalog_name+'.'+a.schema_name,operations:['use_schema'],columns:[]}]){
     const policyId='open-sharing-'+digest({ws:p.workspaceId,share:id,recipient:recipient.recipient_id,asset:a.asset_id,kind:resource.kind}).slice(7);
     await s.query(`INSERT INTO dados.open_share_grants(tenant_id,workspace_id,share_id,recipient_id,asset_id,policy_workspace_id,policy_id,resource_kind,resource_id) VALUES($1,$2,$3,$4,$5,$2,$6,$7,$8)
      ON CONFLICT(tenant_id,policy_workspace_id,policy_id) DO UPDATE SET active=true,revision=open_share_grants.revision+1,updated_at=clock_timestamp(),resource_id=excluded.resource_id`,[...args,recipient.recipient_id,a.asset_id,policyId,resource.kind,resource.id]);
     await publishPolicy(s,{actor:p,requestId:c.requestId},{workspaceId:p.workspaceId,policyId,subject:{kind:recipient.subject_kind,id:recipient.subject_id},resource:{kind:resource.kind,id:resource.id},operations:resource.operations,allowedColumns:resource.columns});
    }
   }
  }
  await s.query('UPDATE dados.open_shares SET state=$4,revision=revision+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND share_id=$3',[...args,v.state]);
  await finishIdempotent(s,p.subjectId,op,key,hash,{id});await sharingAudit(c,'share','delivery.update',id,true);
  return projection(c,id,(await share(c,id))!);
 },
};}
