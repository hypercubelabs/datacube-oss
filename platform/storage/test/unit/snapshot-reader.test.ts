import test from 'node:test';
import {syntheticManifests} from '../fixtures/synthetic-manifests.ts';
import assert from 'node:assert/strict';
import {digest} from '@datacube/contracts-ts';
import {readFileSync} from 'node:fs';
import type {LogicalSchema,ResourceRef,SnapshotRef} from '@datacube/contracts-ts';
import {attemptPaths,expectedTableKey,icebergSnapshotId,summaryKeys,tableIdentifier} from '../../src/naming.ts';
import {sha256Hex} from '../../src/sigv4.ts';
import {sharingParquet} from '../../src/sharing-parquet.ts';
import {createSnapshotReader,decimal,temporalMicros} from '../../src/snapshot-reader.ts';
import type {S3Client} from '../../src/s3.ts';
import type {IcebergSnapshot,PolarisClient} from '../../src/iceberg.ts';

const dataset:ResourceRef={tenantId:'tenant',workspaceId:'owner',kind:'dataset',id:'join',version:'v1'};
const schema:LogicalSchema={schemaVersion:'v1',columns:[{name:'id',type:'string',nullable:false}]};
function world(){
 const objects=new Map<string,Uint8Array>(),reads:string[]=[],live=new Map<string,Array<{path:string;size:number;rows:number}>>();const location=`s3://bucket/${expectedTableKey(dataset)}`;
 const table={uuid:'fixture-uuid',location,metadataLocation:'',currentSchemaId:0,mainSnapshotId:null as string|null,snapshots:[] as IcebergSnapshot[]};
 function add(id:string,parent:string|null,operation:'append'|'replace_snapshot',data?:Uint8Array,rowCount=1,{carried=[],recorded=operation==='append'?'append':'overwrite'}:{carried?:Array<{path:string;added:number}>;recorded?:string}={}){
  const runId='run-'+id,attemptId='attempt-'+id,paths=attemptPaths(expectedTableKey(dataset),runId,attemptId),manifestUri=`s3://bucket/${paths.metadata}snap.avro`,manifestPath=`s3://bucket/${paths.metadata}manifest.avro`;
  const current=operation==='append'&&parent?[...(live.get(parent)??[])]:[];if(data)current.push({path:`s3://bucket/${paths.data}part.parquet`,size:data.length,rows:rowCount});live.set(id,current);const {manifest,list}=syntheticManifests(manifestPath,current,carried);
  const prior=operation==='append'&&parent?table.snapshots.find(s=>s.id===icebergSnapshotId(parent)):undefined;
  const totalFiles=Number(prior?.summary['total-data-files']??0)+(data?1:0),totalRows=Number(prior?.summary['total-records']??0)+(data?rowCount:0);
  const summary={operation:recorded,'datacube.operation':operation,[summaryKeys.snapshotId]:id,[summaryKeys.runId]:runId,[summaryKeys.attemptId]:attemptId,'total-delete-files':'0','total-data-files':String(totalFiles),'total-records':String(totalRows),...(data?{'added-data-files':'1','added-records':String(rowCount)}:{})};
  const snapshot={id:icebergSnapshotId(id),parentId:parent?icebergSnapshotId(parent):null,sequenceNumber:table.snapshots.length+1,timestampMs:1000+table.snapshots.length,manifestList:manifestUri,summary,schemaId:0};
  const content={version:1 as const,dataset:{tenantId:dataset.tenantId,workspaceId:dataset.workspaceId,id:dataset.id},table:{...tableIdentifier(dataset),uuid:table.uuid,location},runId,attemptId,snapshotId:id,expectedSnapshotId:parent,snapshot,schemaUpdate:null,files:[{path:manifestUri,size:list.length,sha256:sha256Hex(list)},{path:manifestPath,size:manifest.length,sha256:sha256Hex(manifest)},...(data?[{path:`s3://bucket/${paths.data}part.parquet`,size:data.length,sha256:sha256Hex(data)}]:[])]};
  const hash=digest(content);objects.set(paths.descriptor,Buffer.from(JSON.stringify({content,digest:hash})));objects.set(`${paths.metadata}snap.avro`,list);objects.set(`${paths.metadata}manifest.avro`,manifest);if(data)objects.set(`${paths.data}part.parquet`,data);
  table.snapshots.push({...snapshot,summary:{...summary,[summaryKeys.metadataDigest]:hash,'datacube.fencing-token':'1'}});table.mainSnapshotId=snapshot.id;
  return {resource:dataset,snapshotId:id,digest:hash} satisfies SnapshotRef;
 }
 const polaris={loadTable:async()=>table} as unknown as PolarisClient;
 const s3={bucket:'bucket',async getObject(key:string){reads.push(key);const bytes=objects.get(key);if(!bytes)throw Error('missing');return bytes;}} as unknown as S3Client;
 const reader=createSnapshotReader({polaris,s3});const read=async(snapshot:SnapshotRef,d=dataset,logical=schema)=>{const result=[];for await(const batch of reader.read({tenantId:'tenant',workspaceId:'consumer',dataset:d,snapshot,schema:logical}))result.push(...batch);return result;};
 return {table,objects,reads,add,read,reader};
}

test('append inherits ancestors; empty replace and old snapshot remains pinned',async()=>{
 const w=world(),one=w.add('one',null,'append'),two=w.add('two','one','append');
 assert.deepEqual(await w.read(two),[]);assert.equal(w.reads.filter(p=>p.endsWith('stage.json')).length,2);
 w.reads.length=0;assert.deepEqual(await w.read(one),[]);assert.equal(w.reads.filter(p=>p.endsWith('stage.json')).length,1);
 const three=w.add('three','two','replace_snapshot');w.reads.length=0;assert.deepEqual(await w.read(three),[]);assert.equal(w.reads.filter(p=>p.endsWith('stage.json')).length,1);
});

test('Parquet Real Arrow: negative decimal in bytes preserves exact scale',async()=>{
 // MIT fixture: hyparam/hyparquet a32933592707c833780f9cdacc2529c3b68a41d0, test/files/issue115decimal.parquet.
 const bytes=readFileSync(new URL('../fixtures/hyparquet-issue115decimal.parquet',import.meta.url));
 assert.equal(sha256Hex(bytes),'6add378b1b456778d29ab5972aa4d7b4c0389a78e14a82efcdcee9fe459fffbb');
 const w=world(),snap=w.add('real',null,'append',bytes);
 const logical={schemaVersion:'v1',columns:[{name:'amount',type:'decimal' as const,nullable:true,precision:29,scale:2}]};
 assert.deepEqual(await w.read(snap,dataset,logical),[[{type:'decimal',value:'-12345.67'}]]);
 const append=w.add('append','real','append',bytes);
 assert.deepEqual(await w.read(append,dataset,logical),[[{type:'decimal',value:'-12345.67'}],[{type:'decimal',value:'-12345.67'}]]);
 const empty=w.add('empty','append','replace_snapshot');assert.deepEqual(await w.read(empty,dataset,logical),[]);
});

test('decimal whole and microseconds do not pass through Number',()=>{
 const n=123456789012345678901234567890n;
 assert.equal(decimal(n,4,38),'12345678901234567890123456.7890');
 const bytes=Buffer.from('feffffffffffffffffffffffff','hex');
 assert.equal(decimal(bytes,2,38),'-792281625142643375935439503.37');
 assert.equal(temporalMicros(-1n),'1969-12-31T23:59:59.999999Z');
 assert.equal(temporalMicros(1700000000123456n),'2023-11-14T22:13:20.123456Z');
});

test('Physical Parquet Snappy and ZSTD preserves integers, decimals, microseconds, nulls and binary',async()=>{
 // Fictitious data generated by PyArrow 21.0.0; revenue and SHA-256 are in dat148-provenance.json.
 const logical:LogicalSchema={schemaVersion:'v1',columns:[
  {name:'source_id',type:'string',nullable:true},{name:'target_id',type:'string',nullable:true},
  {name:'large_integer',type:'integer',nullable:true},{name:'amount',type:'decimal',precision:38,scale:18,nullable:true},
  {name:'observed_at',type:'timestamp',timezone:'UTC',nullable:true},{name:'sample_date',type:'date',nullable:true},
  {name:'flag',type:'boolean',nullable:true},{name:'payload',type:'binary',nullable:true},
 ]};
 for(const codec of ['snappy','zstd']){
  const bytes=readFileSync(new URL(`../fixtures/dat148-values-${codec}.parquet`,import.meta.url));
  const w=world(),snap=w.add(codec,null,'append',bytes,3),rows=await w.read(snap,dataset,logical);
  assert.deepEqual(rows[0],[{type:'string',value:'EX-I001'},{type:'string',value:'EX-E001'},{type:'integer',value:'9007199254740993'},{type:'decimal',value:'12345678901234567890.123456789012345678'},{type:'timestamp',value:'2023-11-14T22:13:20.123456Z',timezone:'UTC'},{type:'date',value:'2026-10-30'},{type:'boolean',value:true},{type:'binary',encoding:'base64',value:Buffer.from('Fictional foundation sample').toString('base64')}]);
  assert.equal(rows[1]?.[2]?.value,'-9007199254740993');assert.equal(rows[1]?.[3]?.value,'-0.000000000000000001');assert.equal(rows[1]?.[4]?.value,'1969-12-31T23:59:59.999999Z');
  assert.deepEqual(rows[2],Array.from({length:8},()=>({type:'null',value:null})));
 }
});

test('digest refusal, tenant, adulterated ancestor and corrupted metadata object',async()=>{
 const w=world(),one=w.add('one',null,'append'),two=w.add('two','one','append');
 await assert.rejects(w.read({...two,digest:'sha256:'+'0'.repeat(64)}));
 await assert.rejects(w.read(two,{...dataset,tenantId:'another'}));
 const first=attemptPaths(expectedTableKey(dataset),'run-one','attempt-one');w.objects.set(first.descriptor,Buffer.from('{}'));
 await assert.rejects(w.read(two));
 const replaced=w.add('three','two','replace_snapshot');w.objects.set(`${attemptPaths(expectedTableKey(dataset),'run-three','attempt-three').metadata}snap.avro`,Buffer.from('changed'));
 await assert.rejects(w.read(replaced));
});

test('End file failure does not turn into normal read end',async()=>{
 const bytes=readFileSync(new URL('../fixtures/hyparquet-issue115decimal.parquet',import.meta.url));
 const w=world();w.add('first',null,'append',bytes);const snap=w.add('second','first','append',bytes);
 const path=attemptPaths(expectedTableKey(dataset),'run-second','attempt-second').data+'part.parquet';w.objects.set(path,Buffer.from('corrupt'));
 const logical={schemaVersion:'v1',columns:[{name:'amount',type:'decimal' as const,nullable:true,precision:29,scale:2}]};
 await assert.rejects(w.read(snap,dataset,logical));
});

test('Attempt path denied tampered even when the descriptor has coherent digest',async()=>{
 const w=world(),snap=w.add('one',null,'append'),paths=attemptPaths(expectedTableKey(dataset),'run-one','attempt-one');
 const stored=JSON.parse(Buffer.from(w.objects.get(paths.descriptor)!).toString());
 stored.content.files[0].path='s3://bucket/warehouse/other/stolen.avro';stored.content.snapshot.manifestList=stored.content.files[0].path;
 stored.digest=digest(stored.content);w.objects.set(paths.descriptor,Buffer.from(JSON.stringify(stored)));w.table.snapshots[0]!.manifestList=stored.content.snapshot.manifestList;w.table.snapshots[0]!.summary[summaryKeys.metadataDigest]=stored.digest;
 await assert.rejects(w.read({...snap,digest:stored.digest}));
});

test('valid manifest refusal with live file different from decryptor even with coherent hashes',async()=>{
 const bytes=readFileSync(new URL('../fixtures/hyparquet-issue115decimal.parquet',import.meta.url));
 const w=world(),snap=w.add('forged',null,'append',bytes),paths=attemptPaths(expectedTableKey(dataset),'run-forged','attempt-forged');
 const stored=JSON.parse(Buffer.from(w.objects.get(paths.descriptor)!).toString());
 const mpath=`s3://bucket/${paths.metadata}manifest.avro`,dataPath=`s3://bucket/${paths.data}different.parquet`;
 const {manifest,list}=syntheticManifests(mpath,[{path:dataPath,size:bytes.length,rows:1}]);
 const f=stored.content.files.find((file:{path:string})=>file.path===mpath);f.size=manifest.length;f.sha256=sha256Hex(manifest);const l=stored.content.files.find((file:{path:string})=>file.path===stored.content.snapshot.manifestList);l.size=list.length;l.sha256=sha256Hex(list);w.objects.set(`${paths.metadata}snap.avro`,list);
 stored.digest=digest(stored.content);w.objects.set(`${paths.metadata}manifest.avro`,manifest);w.objects.set(paths.descriptor,Buffer.from(JSON.stringify(stored)));w.table.snapshots[0]!.summary[summaryKeys.metadataDigest]=stored.digest;
 await assert.rejects(w.read({...snap,digest:stored.digest},dataset,{schemaVersion:'v1',columns:[{name:'amount',type:'decimal',nullable:true,precision:29,scale:2}]}));
});

test('table replaced several times: the old manifest that only records removals does not prevent reading; what has file, yes',async()=>{
 const old={path:`s3://bucket/${attemptPaths(expectedTableKey(dataset),'run-two','attempt-two').metadata}m1.avro`,added:0};
 const w=world();
 // The first version replaces an empty table: PyIceberg registers it as an append.
 const one=w.add('one',null,'replace_snapshot',undefined,1,{recorded:'append'});assert.deepEqual(await w.read(one),[]);
 w.add('two','one','replace_snapshot');
 assert.deepEqual(await w.read(w.add('three','two','replace_snapshot',undefined,1,{carried:[old]})),[]);
 await assert.rejects(w.read(w.add('four','three','replace_snapshot',undefined,1,{carried:[{...old,added:1}]})));
 await assert.rejects(w.read(w.add('five','four','replace_snapshot',undefined,1,{carried:[{path:'s3://bucket/outra/m1.avro',added:0}]})));
});

test('Real Avro Iceberg PyIceberg: inherited append and empty replacement',async()=>{
 const root=new URL('../fixtures/dat148-iceberg/',import.meta.url);
 const receipt=JSON.parse(readFileSync(new URL('receipt.json',root),'utf8')) as {dataset:ResourceRef;phases:Array<{name:string;id:string;runId:string;attemptId:string;snapshotId:string;sequence:number;listUri:string}>;files:Array<{uri:string;name:string;size:number;sha256:string}>};
 const ds=receipt.dataset,location=`s3://bucket/${expectedTableKey(ds)}`,objects=new Map<string,Uint8Array>();
 const table={uuid:'real-iceberg-fixture',location,metadataLocation:'',currentSchemaId:0,mainSnapshotId:null as string|null,snapshots:[] as IcebergSnapshot[]};const refs:SnapshotRef[]=[];
 for(const [index,phase] of receipt.phases.entries()){
  const previous=receipt.phases[index-1],paths=attemptPaths(expectedTableKey(ds),phase.runId,phase.attemptId);
  const files=receipt.files.filter(f=>f.uri.startsWith(`s3://bucket/${paths.metadata}`)||f.uri.startsWith(`s3://bucket/${paths.data}`));
  for(const f of files){const bytes=readFileSync(new URL(f.name,root));assert.equal(bytes.length,f.size);assert.equal(sha256Hex(bytes),f.sha256);objects.set(f.uri.slice('s3://bucket/'.length),bytes);}
  const summary={operation:index===2?'overwrite':'append','datacube.operation':index===2?'replace_snapshot':'append',[summaryKeys.snapshotId]:phase.id,[summaryKeys.runId]:phase.runId,[summaryKeys.attemptId]:phase.attemptId,'total-delete-files':'0','total-data-files':String(index===2?0:index+1),'total-records':String(index===2?0:index+1),'added-data-files':String(index===2?0:1),'added-records':String(index===2?0:1)};
  const snapshot={id:phase.snapshotId,parentId:previous?.snapshotId??null,sequenceNumber:phase.sequence,timestampMs:1000+index,manifestList:phase.listUri,summary,schemaId:0};
  const content={version:1 as const,dataset:{tenantId:ds.tenantId,workspaceId:ds.workspaceId,id:ds.id},table:{...tableIdentifier(ds),uuid:table.uuid,location},runId:phase.runId,attemptId:phase.attemptId,snapshotId:phase.id,expectedSnapshotId:previous?.id??null,snapshot,schemaUpdate:null,files:files.map(f=>({path:f.uri,size:f.size,sha256:f.sha256}))};
  const hash=digest(content);objects.set(paths.descriptor,Buffer.from(JSON.stringify({content,digest:hash})));table.snapshots.push({...snapshot,summary:{...summary,[summaryKeys.metadataDigest]:hash}});table.mainSnapshotId=snapshot.id;refs.push({resource:ds,snapshotId:phase.id,digest:hash});
 }
 const reader=createSnapshotReader({polaris:{loadTable:async()=>table} as unknown as PolarisClient,s3:{bucket:'bucket',async getObject(key:string){const data=objects.get(key);if(!data)throw Error('missing');return data;}} as unknown as S3Client});
 const logical:LogicalSchema={schemaVersion:'v1',columns:[{name:'source_id',type:'string',nullable:true},{name:'target_id',type:'string',nullable:true}]};
 const read=async(snapshot:SnapshotRef)=>{const rows=[];for await(const batch of reader.read({tenantId:ds.tenantId,workspaceId:ds.workspaceId,dataset:ds,snapshot,schema:logical}))rows.push(...batch);return rows;};
 assert.deepEqual(await read(refs[0]!),[[{type:'string',value:'EX-I001'},{type:'string',value:'EX-E001'}]]);
 assert.deepEqual(await read(refs[1]!),[[{type:'string',value:'EX-I001'},{type:'string',value:'EX-E001'}],[{type:'string',value:'EX-I002'},{type:'string',value:'EX-E002'}]]);
 assert.deepEqual(await read(refs[2]!),[]);
});

test('limits logical dictionary amplification before delivering all batches',async()=>{
 const bytes=readFileSync(new URL('../fixtures/dat148-dictionary-limit.parquet',import.meta.url));
 assert.ok(bytes.length<100000);const w=world(),snap=w.add('dictionary',null,'append',bytes,1100);
 await assert.rejects(w.read(snap));
});

test('small final replace does not read 90 previous snapshots',async()=>{
 const w=world();let parent:string|null=null;let snap:SnapshotRef|undefined;
 for(let n=0;n<90;n++){const id=`replace-${n}`;snap=w.add(id,parent,'replace_snapshot');parent=id;}
 w.reads.length=0;assert.deepEqual(await w.read(snap!),[]);assert.equal(w.reads.filter(p=>p.endsWith('stage.json')).length,1);
});

test('exact decimal called schema does not collide with root Parquet',async()=>{
 const bytes=readFileSync(new URL('../fixtures/dat148-schema-decimal.parquet',import.meta.url));const w=world(),snap=w.add('schema-name',null,'append',bytes);
 const logical:LogicalSchema={schemaVersion:'v1',columns:[{name:'schema',type:'decimal',precision:10,scale:2,nullable:true}]};
 assert.deepEqual(await w.read(snap,dataset,logical),[[{type:'decimal',value:'12.00'}]]);
});

test('few columns of a table above 100 thousand rows; whole, the same table is refused',async()=>{
 const columns=['id','code','title'].map(name=>({name,type:'string' as const,nullable:false})),logical={schemaVersion:'v1' as const,columns};
 const rows=(from:number)=>Array.from({length:60_000},(_,n)=>columns.map(column=>({type:'string' as const,value:`${column.name}-${from+n}`})));
 const w=world();w.add('half',null,'append',sharingParquet(columns,rows(0)),60_000);const snapshot=w.add('large','half','append',sharingParquet(columns,rows(60_000)),60_000);
 const count=async(only?:string[])=>{let total=0,last:unknown;for await(const batch of w.reader.read({tenantId:'tenant',workspaceId:'consumer',dataset,snapshot,schema:logical,...(only?{columns:only}:{})})){total+=batch.length;last=batch.at(-1);}return {total,last};};
 assert.deepEqual(await count(['code']),{total:120_000,last:[{type:'string',value:'code-119999'}]});
 await assert.rejects(count(),{message:'snapshot_read_unavailable'});
 await assert.rejects(count(['missing']),{message:'snapshot_read_unavailable'});
});
