// The list received derives from live grants and from the native reading of the consumer. It is not an administrative list disguised.
import {createHmac} from 'node:crypto';
import {digest,Refusal} from '@datacube/contracts-ts';
import type {OpenSharingReceived,OpenSharingReceivedPage} from '@datacube/contracts-ts';
import {openSharingReadState} from '@datacube/policy';
import {signCursor,verifyCursor} from '@datacube/search';
import type {CatalogService} from './index.ts';
import type {OpenSharingContext,OpenSharingQuery} from './open-sharing.ts';
import {sharingAudit} from './open-sharing.ts';
import {Denied,hidden} from './outcome.ts';
interface Row {workspace_id:string;share_id:string;name:string;description:string;owner_subject_id:string;owner_kind:'human'|'service';revision:number;created_at:Date;updated_at:Date;
 asset_id:string;dataset_id:string;catalog_id:string;public_name:string;schema_name:string;table_name:string;policy_id:string;allowed_columns:string[]}
export async function openSharingReceived(c:OpenSharingContext,catalog:Pick<CatalogService,'tableAccess'>,q:OpenSharingQuery):Promise<OpenSharingReceivedPage|Denied>{
 const s=c.session,p=c.identity.principal,limit=q.limit??25,search=q.q??'';
 const deadline=c.deadline??Date.now()+20000;
 if(p.tenantId!==s.tenantId||c.identity.delegate||p.delegatedSubjectId)return hidden();
 if(!Number.isSafeInteger(limit)||limit<1||limit>100||search.length>256||/[\u0000-\u001f\u007f]/.test(search))throw new Refusal(400,'invalid_schema',[{field:'query',reason:'invalid'}]);
 const rows=(await s.query<Row>(`SELECT sh.*,a.asset_id,a.dataset_id,a.catalog_id,a.allowed_columns,ca.public_name,n.schema_name,n.table_name,g.policy_id
  FROM dados.open_share_recipients r JOIN dados.open_share_assignments ar ON ar.tenant_id=r.tenant_id AND ar.workspace_id=r.workspace_id AND ar.recipient_id=r.recipient_id AND ar.active
  JOIN dados.open_shares sh ON sh.tenant_id=ar.tenant_id AND sh.workspace_id=ar.workspace_id AND sh.share_id=ar.share_id AND sh.state='active'
  JOIN dados.open_share_assets a ON a.tenant_id=sh.tenant_id AND a.workspace_id=sh.workspace_id AND a.share_id=sh.share_id AND a.active
  JOIN dados.open_share_grants g ON g.tenant_id=sh.tenant_id AND g.workspace_id=sh.workspace_id AND g.share_id=sh.share_id AND g.recipient_id=r.recipient_id AND g.asset_id=a.asset_id AND g.resource_kind='dataset' AND g.active
  JOIN dados.catalogs ca ON ca.tenant_id=a.tenant_id AND ca.workspace_id=a.source_workspace_id AND ca.catalog_id=a.catalog_id
  JOIN dados.table_names n ON n.tenant_id=a.tenant_id AND n.workspace_id=a.source_workspace_id AND n.dataset_id=a.dataset_id AND n.catalog_name=ca.catalog_name
  WHERE r.tenant_id=$1 AND r.consumer_workspace_id=$2 AND r.subject_id=$3 AND r.subject_kind=$4 AND r.revoked_at IS NULL
  AND (r.authentication_type='local' OR EXISTS(SELECT 1 FROM dados.metastores sharing_meta WHERE sharing_meta.tenant_id=r.tenant_id AND sharing_meta.external_sharing_enabled)) AND strpos(lower(sh.name),lower($5))>0
  AND ($6::text IS NULL OR r.recipient_id=$6 AND r.workspace_id=$7)
  ORDER BY sh.name,sh.workspace_id,sh.share_id,a.asset_id,g.policy_id LIMIT 501`,[s.tenantId,p.workspaceId,p.subjectId,p.subjectKind,search,c.recipientBinding?.recipientId??null,c.recipientBinding?.publisherWorkspaceId??null])).rows;
 if(rows.length>500)throw new Refusal(429,'quota_exceeded');
 const items=new Map<string,OpenSharingReceived>(),visibility:unknown[]=[];
 for(const r of rows){
  if(Date.now()>=deadline)throw new Refusal(429,'quota_exceeded');
  const live=await openSharingReadState(s,c.identity,r.workspace_id,{policyIds:[r.policy_id]});
  if(!live.policies.has(r.policy_id))continue;
  const table=await catalog.tableAccess(s,c.identity,{catalog:r.public_name,schema:r.schema_name,table:r.table_name},{requestId:c.requestId});
  if(table instanceof Denied||table.datasetId!==r.dataset_id)continue;
  const access=table.access;
  const columns=r.allowed_columns.filter(v=>access.decision.allowedColumns.includes(v)).sort();if(!columns.length)continue;
  visibility.push([r.workspace_id,r.share_id,r.revision,r.asset_id,live.stamp,access.decision.policyVersion,columns,access.decision.rowFilterDigest,access.governance?.digest]);
  const key=r.workspace_id+'\n'+r.share_id;
  let item=items.get(key);if(!item){item={share:{id:r.share_id,publisherWorkspaceId:r.workspace_id,name:r.name,description:r.description,ownerSubjectId:r.owner_subject_id,ownerKind:r.owner_kind,revision:r.revision,createdAt:r.created_at.toISOString(),updatedAt:r.updated_at.toISOString()},assets:[]};items.set(key,item);}
  if(!item.assets.some(a=>a.dataset.id===r.dataset_id))item.assets.push({dataset:{tenantId:s.tenantId,workspaceId:r.workspace_id,kind:'dataset',id:r.dataset_id,version:'current'},catalog:r.public_name,schema:r.schema_name,table:r.table_name,columns});
 }
 const list=[...items.values()],scope={tenant:s.tenantId,workspace:p.workspaceId,subject:p.subjectId,kind:p.subjectKind,purpose:p.purpose,binding:digest(c.recipientBinding??null),query:digest({search,limit}),visibility:digest(visibility)};
 const key=createHmac('sha256',c.policy.versionKey).update('datacube/open-sharing/received/v1').digest();
 const offset=q.cursor?verifyCursor(key,'workspace-cursor',q.cursor,scope,Date.now(),{staleKeys:['visibility']}):0;
 await sharingAudit(c,'share','received.list','collection',true);
 return {items:list.slice(offset,offset+limit),nextCursor:list.length>offset+limit?signCursor(key,'workspace-cursor',scope,offset+limit,Date.now()+600000):null};
}
