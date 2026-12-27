// Volumes is the only owner of shared files (CAT-07); Catalog delivers only ephemeral capabilities and linked to the session.
// The capture uses native reading with the actual identity of the publisher; the reading by the recipient confers the living state of the volume by the
// authority of Catalog and reads the direct archive of storage, with the same limits, without crossing and without going through the policy of the recipient.
// (which has no concession in the publisher's workspace). External volume responds 422 as in native reading: bytes live in third party bucket.
import {createHash} from 'node:crypto';
import {consumeOpenSharingVolumeClaim,Denied,hidden} from '@datacube/catalog';
import type {OpenSharingContext,OpenSharingVolumeBinding,OpenSharingVolumePort,OpenSharingVolumeClaim,OpenSharingVolumeCapture,OpenSharingVolumeEntriesQuery,OpenSharingVolumeFile} from '@datacube/catalog';
import {assertValid,digest,Refusal} from '@datacube/contracts-ts';
import type {VolumeEntry,VolumeEntryPage} from '@datacube/contracts-ts';
import type {TenantSession} from '@datacube/db';
import {signCursor,verifyCursor} from '@datacube/search';
import type {S3Client} from '@datacube/storage';
import {assertVolumePath,maxFileBytes} from './paths.ts';
import type {createVolumesService} from './service.ts';

type NativeVolumes=Pick<ReturnType<typeof createVolumesService>,'get'>;
type LiveRow={volume_id:string;catalog_name:string|null;schema_name:string|null;name:string;volume_type:'MANAGED'|'EXTERNAL'|null;revision:number;owner_subject_id:string;owner_kind:'human'|'service'|'group';external_location_id:string|null;location_revision:number|null;credential_revision:number|null};
type EntryRow={path:string;entry_kind:'file'|'directory';object_key:string|null;size_bytes:string|null;content_type:string|null;sha256:string|null;updated_at:Date};
const external=()=>new Refusal(422,'capability_unsupported',[{field:'volume',reason:'unsupported'}],{message:'The files of an external volume live in the bucket of its external location; this installation does not read them on behalf of a share recipient.'});
const entryDto=(r:EntryRow):VolumeEntry=>assertValid('VolumeEntry',{path:r.path,kind:r.entry_kind,sizeBytes:r.size_bytes===null?null:Number(r.size_bytes),contentType:r.content_type,updatedAt:r.updated_at.toISOString(),...(r.entry_kind==='file'&&r.sha256?{digest:`sha256:${r.sha256}`}:{})});
async function live(s:TenantSession,ws:string,volumeId:string):Promise<LiveRow|null>{
 return (await s.query<LiveRow>(`SELECT v.volume_id,v.catalog_name,v.schema_name,v.name,v.volume_type,v.revision,v.owner_subject_id,v.owner_kind,v.external_location_id,l.revision AS location_revision,cr.revision AS credential_revision
  FROM dados.volumes v
  LEFT JOIN dados.external_locations l ON l.tenant_id=v.tenant_id AND l.workspace_id=v.workspace_id AND l.location_id=v.external_location_id AND l.deleted_at IS NULL
  LEFT JOIN dados.storage_credentials cr ON cr.tenant_id=l.tenant_id AND cr.workspace_id=l.workspace_id AND cr.credential_id=l.credential_id AND cr.deleted_at IS NULL
  WHERE v.tenant_id=$1 AND v.workspace_id=$2 AND v.volume_id=$3 AND v.deleted_at IS NULL`,[s.tenantId,ws,volumeId])).rows[0]??null;
}
async function entry(s:TenantSession,b:OpenSharingVolumeBinding,path:string){
 return (await s.query<EntryRow>('SELECT path,entry_kind,object_key,size_bytes,content_type,sha256,updated_at FROM dados.volume_entries WHERE tenant_id=$1 AND workspace_id=$2 AND volume_id=$3 AND path=$4',[s.tenantId,b.workspaceId,b.volumeId,path])).rows[0]??null;
}
export function createOpenSharingVolumePort(options:{volumes:NativeVolumes;s3:S3Client;cursorKey:Uint8Array}):OpenSharingVolumePort{
 const {volumes,s3,cursorKey}=options;
 /** The volume needs to be alive in the publisher's workspace; external requires live location and credentials (the same rule of external tables). */
 async function bound(c:OpenSharingContext,proof:OpenSharingVolumeClaim){
  const grant=consumeOpenSharingVolumeClaim(c.session,c.identity,proof);
  if(grant.kind!=='read')throw new Refusal(403,'forbidden');
  const b=grant.binding,row=await live(c.session,b.workspaceId,b.volumeId);
  if(!row||row.volume_type!==b.volumeType||!row.catalog_name||!row.schema_name)return null;
  if(row.volume_type==='EXTERNAL')throw external();
  return b;
 }
 return {
  async capture(c,proof){
   const grant=consumeOpenSharingVolumeClaim(c.session,c.identity,proof);
   if(grant.kind!=='capture'||grant.workspaceId!==c.identity.principal.workspaceId)throw new Refusal(403,'forbidden');
   const v=await volumes.get(c.session,c.identity,grant.request.volumeId,{requestId:c.requestId});
   // Only volume of the publisher's own workspace: catalogue of another workspace does not enter a share of this.
   if(v instanceof Denied||v.ref.workspaceId!==grant.workspaceId||v.ref.tenantId!==c.session.tenantId)return hidden();
   const row=await live(c.session,grant.workspaceId,v.ref.id);if(!row)return hidden();
   const capture:OpenSharingVolumeCapture={volumeId:v.ref.id,catalog:v.catalog,schema:v.schema,name:v.name,volumeType:v.volumeType??'MANAGED',owner:{subjectId:row.owner_subject_id,kind:row.owner_kind}};
   return capture;
  },
  async state(s,b){
   const row=await live(s,b.workspaceId,b.volumeId);
   if(!row||row.volume_type!==b.volumeType||!row.catalog_name||!row.schema_name)return null;
   if(row.volume_type==='EXTERNAL'&&(row.location_revision===null||row.credential_revision===null))return null;
   return {stamp:digest({id:row.volume_id,catalog:row.catalog_name,schema:row.schema_name,name:row.name,type:row.volume_type,revision:row.revision,location:row.external_location_id,locationRevision:row.location_revision,credentialRevision:row.credential_revision}),owner:{subjectId:row.owner_subject_id,kind:row.owner_kind}};
  },
  async entries(c,proof,query):Promise<VolumeEntryPage|Denied>{
   const b=await bound(c,proof);if(!b)return hidden();
   const path=query.path?assertVolumePath(query.path):'',limit=query.limit??50;
   if(!Number.isInteger(limit)||limit<1||limit>200)throw new Refusal(400,'invalid_schema');
   if(path&&(await entry(c.session,b,path))?.entry_kind!=='directory')return hidden();
   const p=c.identity.principal,scope={tenant:c.session.tenantId,workspace:p.workspaceId,subject:p.subjectId,kind:p.subjectKind,purpose:p.purpose,recipient:c.recipientBinding?.recipientId??null,binding:digest(b),path,limit:String(limit),use:'open-sharing-volume-entries'};
   const offset=query.cursor?verifyCursor(cursorKey,'workspace-cursor',query.cursor,scope,Date.now()):0;
   const prefix=path?`${path}/`:'';
   const rows=(await c.session.query<EntryRow>("SELECT path,entry_kind,object_key,size_bytes,content_type,sha256,updated_at FROM dados.volume_entries WHERE tenant_id=$1 AND workspace_id=$2 AND volume_id=$3 AND starts_with(path,$4) AND strpos(substring(path FROM length($4)+1),'/')=0 AND path<>$4 ORDER BY path OFFSET $5 LIMIT $6",[c.session.tenantId,b.workspaceId,b.volumeId,prefix,offset,limit+1])).rows;
   return assertValid('VolumeEntryPage',{items:rows.slice(0,limit).map(entryDto),nextCursor:rows.length>limit?signCursor(cursorKey,'workspace-cursor',scope,offset+limit,Date.now()+300000):null});
  },
  async read(c,proof,path,deadline):Promise<OpenSharingVolumeFile|Denied>{
   const b=await bound(c,proof);if(!b)return hidden();
   assertVolumePath(path);
   const e=await entry(c.session,b,path);
   if(!e||e.entry_kind!=='file'||!e.object_key||!e.sha256)return hidden();
   const bytes=Buffer.from(await s3.getObject(e.object_key,{maxBytes:maxFileBytes,...(deadline===undefined?{}:{deadline})}));
   if(bytes.byteLength!==Number(e.size_bytes)||createHash('sha256').update(bytes).digest('hex')!==e.sha256)throw new Refusal(503,'dependency_unavailable');
   // After the bytes the input is reread: file replaced or removed in the middle delivers nothing.
   const again=await entry(c.session,b,path);if(!again||again.object_key!==e.object_key)return hidden();
   return {bytes,contentType:e.content_type??'application/octet-stream',sha256:e.sha256,sizeBytes:bytes.byteLength};
  },
 };
}
