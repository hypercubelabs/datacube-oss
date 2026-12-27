import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { PolarisTableDetails } from '../../src/table-details.ts';
import { tableOf,PolarisError,PolarisClient } from '../../src/iceberg.ts';
import { expectedTableKey,icebergSnapshotId,summaryKeys } from '../../src/naming.ts';
import { PublisherUnavailable } from '@datacube/catalog';

test('C-C: designs public properties and refuses divergent address or snapshot',async()=>{
 const resource={tenantId:'a',workspaceId:'origin',kind:'dataset',id:'data',version:'v1'},snapshot={resource,snapshotId:'snapshot1',digest:'sha256:'+'a'.repeat(64)};
 const raw={metadata:{'table-uuid':'uuid',location:'s3://bucket/'+expectedTableKey(resource),properties:{'write.format.default':'parquet','s3.secret-access-key':'private','custom.secret':'private'},snapshots:[{'snapshot-id':icebergSnapshotId(snapshot.snapshotId),summary:{[summaryKeys.snapshotId]:snapshot.snapshotId,[summaryKeys.metadataDigest]:snapshot.digest}}]}};
 const table=tableOf(raw),port=new PolarisTableDetails({async loadTable(){return table;}} as unknown as PolarisClient,'bucket');
 assert.deepEqual(await port.describe(snapshot),{storageLocation:raw.metadata.location,properties:{'write.format.default':'parquet'}});
 table.location='s3://bucket/warehouse/other';await assert.rejects(port.describe(snapshot),PublisherUnavailable);
 table.location=raw.metadata.location;await assert.rejects(port.describe({...snapshot,digest:'sha256:'+'b'.repeat(64)}),PublisherUnavailable);
 const unavailable=new PolarisTableDetails({async loadTable(_table:Parameters<PolarisClient['loadTable']>[0],options:Parameters<PolarisClient['loadTable']>[1]){assert.ok(options?.deadline!==undefined && options.deadline-Date.now()<=750);throw new PolarisError('LoadTable',null,'Timeout');}} as unknown as PolarisClient,'bucket');
 await assert.rejects(unavailable.describe(snapshot),PublisherUnavailable);
 const broken=new PolarisTableDetails({async loadTable(){throw new TypeError('bug interno');}} as unknown as PolarisClient,'bucket');
 await assert.rejects(broken.describe(snapshot),TypeError);
});

test('K-E: Timeout also applies after headers, during the slow body of Polaris',async()=>{
 const server=createServer((req,res)=>{
  res.setHeader('content-type','application/json');
  if(req.url?.endsWith('/oauth/tokens')){res.end(JSON.stringify({access_token:'test-only-polaris-token',expires_in:3600}));return;}
  res.writeHead(200);res.flushHeaders();res.write('{');
 });
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 try {
  const address=server.address();assert.ok(address&&typeof address==='object');
  const port=new PolarisTableDetails(new PolarisClient({endpoint:`http://127.0.0.1:${address.port}`,catalog:'test',credential:()=>({clientId:'test',clientSecret:'test-only-client-secret'})}),'bucket');
  await assert.rejects(port.describe({resource:{tenantId:'a',workspaceId:'origin',kind:'dataset',id:'data',version:'v1'},snapshotId:'snapshot1',digest:'sha256:'+'a'.repeat(64)}),PublisherUnavailable);
 } finally {server.closeAllConnections();await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
});
