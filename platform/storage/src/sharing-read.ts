// Canonical path of delivery materialization: validated snapshot, filter, governance and only then projection.
import {Refusal} from '@datacube/contracts-ts';
import type {TypedValue} from '@datacube/contracts-ts';
import type {DatasetAccess} from '@datacube/catalog';
import type {SnapshotReader} from './snapshot-reader.ts';
import {rowPredicate} from './reader.ts';
import {sharingParquet,sharingParquetSupported,sharingMaxRows,sharingMaxBytes} from './sharing-parquet.ts';

export async function materializeSharing(reader:SnapshotReader,access:DatasetAccess,columns:readonly string[],consumerWorkspace:string,requestDeadline=Date.now()+20000){
 const indexes=access.schema.columns.flatMap((c,n)=>columns.includes(c.name)&&access.decision.allowedColumns.includes(c.name)?[n]:[]);
 if(indexes.length!==columns.length||!columns.length)throw new Refusal(403,'forbidden');
 const visible=indexes.map(n=>access.schema.columns[n]!);sharingParquetSupported(visible);
 const predicate=rowPredicate(access.rowFilter,access.schema);if(predicate==='invalid')throw new Refusal(403,'forbidden');
 const rows:TypedValue[][]=[];let logical=0,scanned=0;const deadline=Math.min(requestDeadline,Date.now()+20000);
 if(Date.now()>=deadline)throw new Refusal(429,'quota_exceeded');
 for await(const batch of reader.read({tenantId:access.snapshot.resource.tenantId,workspaceId:consumerWorkspace,dataset:access.snapshot.resource,snapshot:access.snapshot,schema:access.schema})){
  if(Date.now()>deadline)throw new Refusal(429,'quota_exceeded');
  for(const row of batch){
   if(row.length!==access.schema.columns.length)throw new Refusal(503,'dependency_unavailable');
   if(++scanned>sharingMaxRows||scanned*access.schema.columns.length>500000)throw new Refusal(429,'quota_exceeded');
   if(predicate&&!predicate(row)||access.governance&&!access.governance.allows(row))continue;
   const secured=access.governance?access.governance.mask(row):row,projected=indexes.map(n=>secured[n]!);
   logical+=Buffer.byteLength(JSON.stringify(projected))+64;if(logical>sharingMaxBytes)throw new Refusal(429,'quota_exceeded');rows.push(projected);
  }
 }
 const bytes=sharingParquet(visible,rows);if(Date.now()>=deadline)throw new Refusal(429,'quota_exceeded');return {bytes,columns:visible,rows:rows.length};
}
