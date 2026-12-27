// Public metadata only from the physical table checked; never returns REST/credenciais configuration.
import type { TableStorageDetails } from '@datacube/catalog';
import { PublisherUnavailable } from '@datacube/catalog';
import type { SnapshotRef } from '@datacube/contracts-ts';
import type { PolarisClient } from './iceberg.ts';
import { PolarisError } from './iceberg.ts';
import { icebergSnapshotId, summaryKeys, tableIdentifier, tableKeyOf } from './naming.ts';

const publicProperty = /^(?:format-version|write\.(?:format\.default|parquet\.(?:compression-codec|row-group-size-bytes|page-size-bytes|dict-size-bytes)|target-file-size-bytes|metadata\.(?:compression-codec|delete-after-commit\.enabled|previous-versions-max))|read\.(?:split\.(?:target-size|planning-lookback|open-file-cost)|parquet\.vectorization\.(?:enabled|batch-size))|commit\.retry\.(?:num-retries|min-wait-ms|max-wait-ms|total-timeout-ms))$/;

export class PolarisTableDetails implements TableStorageDetails {
  private readonly polaris:PolarisClient;
  private readonly bucket:string;
  constructor(polaris:PolarisClient,bucket:string){this.polaris=polaris;this.bucket=bucket;}
  async describe(snapshot:SnapshotRef){
    try{
      const table=await this.polaris.loadTable(tableIdentifier(snapshot.resource),{deadline:Date.now()+750});
      if(!table)throw new PublisherUnavailable('Physical table missing');
      try { tableKeyOf(table.location,this.bucket,snapshot.resource); }
      catch (error) { if (error instanceof RangeError) throw new PublisherUnavailable('Physical location mismatch'); throw error; }
      const committed=table.snapshots.find(item=>item.id===icebergSnapshotId(snapshot.snapshotId));
      if(!committed||committed.summary[summaryKeys.snapshotId]!==snapshot.snapshotId||committed.summary[summaryKeys.metadataDigest]!==snapshot.digest)throw new PublisherUnavailable('snapshot divergente');
      const properties=Object.fromEntries(Object.entries(table.properties??{}).filter(([key,value])=>publicProperty.test(key)&&value.length<=2048));
      return {storageLocation:table.location,properties};
    }catch(error){
      if(error instanceof PolarisError || error instanceof Error && ['AbortError','TimeoutError'].includes(error.name))throw new PublisherUnavailable('Physical table metadata unavailable');
      throw error;
    }
  }
}
