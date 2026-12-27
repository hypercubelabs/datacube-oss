import type { TenantSession } from '@datacube/db';
import type { SnapshotRef } from '@datacube/contracts-ts';

/** Internal door: only receive snapshot already authorized by the Catalog. */
export interface TableStorageDetails {
  describe(snapshot: SnapshotRef): Promise<{ storageLocation: string; properties: Record<string,string> }>;
}

export async function touchTableMetadata(s:TenantSession,workspaceId:string,datasetId:string,subjectId:string,at:Date):Promise<void>{
  await s.query('UPDATE dados.table_names SET metadata_updated_by=$4,metadata_updated_at=$5 WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3',[s.tenantId,workspaceId,datasetId,subjectId,at]);
}
