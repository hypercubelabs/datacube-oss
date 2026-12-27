// Notebooks is the only owner of shared content; Catalog delivers only ephemeral and session-related capabilities.
import {consumeOpenSharingNotebookClaim,Denied,hidden} from '@datacube/catalog';
import type {OpenSharingContext,OpenSharingNotebookContent,OpenSharingNotebookPreview,OpenSharingNotebookSnapshotPort,OpenSharingNotebookClaim} from '@datacube/catalog';
import {assertValid,digest,Refusal} from '@datacube/contracts-ts';
import type {NotebookCell} from '@datacube/contracts-ts';
import type {NotebooksService} from './service.ts';
import {validateCells} from './model.ts';

type NativeNotebooks=Pick<NotebooksService,'get'|'create'>;
export function createOpenSharingNotebookSnapshotPort(notebooks:NativeNotebooks):OpenSharingNotebookSnapshotPort{
 async function read(c:OpenSharingContext,proof:OpenSharingNotebookClaim):Promise<OpenSharingNotebookPreview|Denied>{
  const grant=consumeOpenSharingNotebookClaim(c.session,c.identity,proof);
  if(grant.kind!=='read')throw new Refusal(403,'forbidden');
  const b=grant.binding;
  const row=(await c.session.query<{document:OpenSharingNotebookContent;source_digest:string;content_digest:string}>(`SELECT document,source_digest,content_digest FROM transformacao.open_notebook_snapshots
   WHERE tenant_id=$1 AND workspace_id=$2 AND snapshot_id=$3 AND share_id=$4 AND alias=$5 AND notebook_id=$6 AND source_version=$7`,
  [c.session.tenantId,b.workspaceId,b.snapshotId,b.shareId,b.alias,b.notebookId,b.version])).rows[0];
  if(!row||row.source_digest!==b.sourceDigest||row.content_digest!==b.contentDigest||digest(row.document)!==b.contentDigest)return hidden();
  validateCells(row.document.cells);
  return {alias:b.alias,version:b.version,contentDigest:b.contentDigest,language:row.document.language,cells:row.document.cells.map(cell=>assertValid<NotebookCell>('NotebookCell',cell))};
 }
 return {
  async capture(c,proof){
   const grant=consumeOpenSharingNotebookClaim(c.session,c.identity,proof);
   if(grant.kind!=='capture'||grant.workspaceId!==c.identity.principal.workspaceId)throw new Refusal(403,'forbidden');
   const r=grant.request,doc=await notebooks.get(c.session,c.identity,r.notebookId,r.version,{requestId:c.requestId});
   if(doc instanceof Denied||doc.version.state!=='published'||!doc.version.digest)return hidden();
   // Native reading, fixed version and closed projection: no output, run, artifact or runtime profile of the publisher.
   const document:OpenSharingNotebookContent={language:doc.language,cells:doc.cells.map(cell=>structuredClone(assertValid<NotebookCell>('NotebookCell',cell)))};
   validateCells(document.cells);if(Buffer.byteLength(JSON.stringify(document),'utf8')>524288)throw new Refusal(429,'quota_exceeded');
   const contentDigest=digest(document);
   await c.session.query(`INSERT INTO transformacao.open_notebook_snapshots(tenant_id,workspace_id,snapshot_id,share_id,alias,notebook_id,source_version,source_digest,content_digest,document)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)`,[c.session.tenantId,grant.workspaceId,grant.snapshotId,grant.shareId,r.alias,r.notebookId,r.version,doc.version.digest,contentDigest,JSON.stringify(document)]);
   return {sourceDigest:doc.version.digest,contentDigest};
  },
  preview:read,
  async clone(c,proof,request,key){
   const preview=await read(c,proof);if(preview instanceof Denied)return preview;
   const doc=await notebooks.create(c.session,c.identity,{name:request.name,parentId:request.parentId,language:preview.language,cells:preview.cells},key,{requestId:c.requestId});
   // Even the replay of the native receipt needs to keep reading of the current destination.
   if(doc instanceof Denied)return doc;
   const current=await notebooks.get(c.session,c.identity,doc.ref.id,null,{requestId:c.requestId});
   if(current instanceof Denied)throw new Refusal(404,'not_found');
   return current;
  },
 };
}
