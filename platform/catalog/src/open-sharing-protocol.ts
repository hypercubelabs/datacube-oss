// Adapter of the open protocol: the catalogue received and the origin of the share remain the authority.
import {digest,Refusal} from '@datacube/contracts-ts';
import type {OpenSharingReceivedAsset,OpenSharingShare} from '@datacube/contracts-ts';
import {openSharingReadState} from '@datacube/policy';
import {withWorkspaceScope} from '@datacube/db';
import type {TenantSession} from '@datacube/db';
import type {CatalogService,DatasetAccess,OpenSharingContext} from './index.ts';
import {Denied} from './outcome.ts';
import {openSharingReceived} from './open-sharing-received.ts';

export interface ProtocolAsset {share:OpenSharingShare;asset:OpenSharingReceivedAsset;access:DatasetAccess;stamp:string}
export const protocolIdentity=(c:OpenSharingContext)=>digest({tenant:c.session.tenantId,workspace:c.identity.principal.workspaceId,subject:c.identity.principal.subjectId,kind:c.identity.principal.subjectKind,purpose:c.identity.principal.purpose,recipient:c.recipientBinding??null});
/**
 * * External storage (ACC-07/CAT-19): The table schema may have managed location within an external location. The protocol delivers the data
 * only by the signed capacity of Datacube (60 s, only the table file); the URL and location credentials never go to the recipient. Location or
 * removed credentials removes the share table; their revision enters the stamp, and an exchange invalidates the capabilities already issued.
 */
async function externalStorageState(s:TenantSession,publisher:string,asset:OpenSharingReceivedAsset):Promise<'managed'|'gone'|{locationId:string;locationRevision:number;credentialRevision:number}>{
 const row=(await withWorkspaceScope(s,publisher,()=>s.query<{location_id:string|null;location_revision:number|null;credential_revision:number|null}>(`SELECT sc.storage_location_id AS location_id,l.revision AS location_revision,cr.revision AS credential_revision
  FROM dados.catalogs ca JOIN dados.table_names n ON n.tenant_id=ca.tenant_id AND n.workspace_id=ca.workspace_id AND n.catalog_name=ca.catalog_name
  LEFT JOIN dados.schemas sc ON sc.tenant_id=n.tenant_id AND sc.workspace_id=n.workspace_id AND sc.catalog_name=n.catalog_name AND sc.schema_name=n.schema_name
  LEFT JOIN dados.external_locations l ON l.tenant_id=sc.tenant_id AND l.workspace_id=sc.workspace_id AND l.location_id=sc.storage_location_id AND l.deleted_at IS NULL
  LEFT JOIN dados.storage_credentials cr ON cr.tenant_id=l.tenant_id AND cr.workspace_id=l.workspace_id AND cr.credential_id=l.credential_id AND cr.deleted_at IS NULL
  WHERE ca.tenant_id=$1 AND ca.workspace_id=$2 AND ca.public_name=$4 AND n.dataset_id=$3 AND n.schema_name=$5 AND n.table_name=$6`,[s.tenantId,publisher,asset.dataset.id,asset.catalog,asset.schema,asset.table]))).rows[0];
 if(!row)return 'gone';
 // No managed location (standard scheme or no registered schema): Managed storage of the installation.
 if(row.location_id===null)return 'managed';
 if(row.location_revision===null||row.credential_revision===null)return 'gone';
 return {locationId:row.location_id,locationRevision:row.location_revision,credentialRevision:row.credential_revision};
}
export async function openSharingProtocolAssets(c:OpenSharingContext,catalog:CatalogService,publisher:string):Promise<ProtocolAsset[]>{
 const received:Awaited<ReturnType<typeof openSharingReceived>>[]=[];let cursor:string|undefined;
 do{const page=await openSharingReceived(c,catalog,{limit:100,cursor});if(page instanceof Denied)throw new Refusal(404,'not_found');received.push(page);cursor=page.nextCursor??undefined;if(received.length>5)throw new Refusal(429,'quota_exceeded');}while(cursor);
 const result:ProtocolAsset[]=[];
 for(const item of received.flatMap(p=>p instanceof Denied?[]:p.items).filter(v=>v.share.publisherWorkspaceId===publisher))for(const asset of item.assets){
  if(c.deadline!==undefined&&Date.now()>=c.deadline)throw new Refusal(429,'quota_exceeded');
  const table=await catalog.tableAccess(c.session,c.identity,{catalog:asset.catalog,schema:asset.schema,table:asset.table},{requestId:c.requestId});
  if(table instanceof Denied||table.datasetId!==asset.dataset.id)continue;
  const ids=(await c.session.query<{policy_id:string}>(`SELECT g.policy_id FROM dados.open_share_grants g JOIN dados.open_share_recipients r ON r.tenant_id=g.tenant_id AND r.workspace_id=g.workspace_id AND r.recipient_id=g.recipient_id
   WHERE g.tenant_id=$1 AND g.workspace_id=$2 AND g.share_id=$3 AND g.resource_kind='dataset' AND g.resource_id=$4 AND r.consumer_workspace_id=$5 AND r.subject_id=$6 AND r.subject_kind=$7 ORDER BY g.policy_id`,[c.session.tenantId,publisher,item.share.id,asset.dataset.id,c.identity.principal.workspaceId,c.identity.principal.subjectId,c.identity.principal.subjectKind])).rows.map(r=>r.policy_id);
  const live=await openSharingReadState(c.session,c.identity,publisher,{policyIds:ids});if(!live.policies.size)continue;
  const columns=asset.columns.filter(name=>table.access.decision.allowedColumns.includes(name));if(!columns.length)continue;
  const storage=await externalStorageState(c.session,publisher,asset);if(storage==='gone')continue;
  result.push({share:item.share,asset:{...asset,columns},access:table.access,stamp:digest({identity:protocolIdentity(c),share:item.share,asset:{...asset,columns},live:live.stamp,decision:table.access.decision.policyVersion,snapshot:table.access.snapshot,filter:table.access.rowFilter,governance:table.access.governance?.digest,storage})});
 }
 return result;
}
