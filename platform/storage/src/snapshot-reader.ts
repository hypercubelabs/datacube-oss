// Restricted reader for snapshots published by the Datacube stage/commit protocol.
// A requested logical snapshot is never replaced with the table's current main.
import {Worker} from 'node:worker_threads';
import {MAX_FILES,MAX_DEPTH,MAX_COLUMNS,MAX_FILE,MAX_TOTAL,MAX_DESCRIPTOR,DEADLINE_MS,MAX_METADATA_TOTAL,COLUMN_LIMITS,TABLE_LIMITS,checked,invalid,logicalBatch} from './snapshot-read-limits.ts';
import type {ReadLimits} from './snapshot-read-limits.ts';
import type {ParquetEvent} from './snapshot-parquet.ts';
export {decimal,temporalMicros,decodeSnapshotParquet} from './snapshot-parquet.ts';
import type {LogicalColumn,LogicalSchema,ResourceRef,SnapshotRef,TypedValue} from '@datacube/contracts-ts';
import type {PolarisClient,IcebergSnapshot,LoadedTable} from './iceberg.ts';
import type {S3Client} from './s3.ts';
import {parseDescriptor,verifyDescriptor} from './descriptor.ts';
import type {StageDescriptor,StagedFile} from './descriptor.ts';
import {attemptPaths,icebergSnapshotId,keyOfLocation,summaryKeys,tableIdentifier,tableKeyOf} from './naming.ts';
import {sha256Hex} from './sigv4.ts';

export interface SnapshotReadRequest {tenantId:string;workspaceId:string;dataset:ResourceRef;snapshot:SnapshotRef;schema:LogicalSchema;
 /** Only these columns in this order. Without the others, the reading accepts larger tables (COLUMN_LIMITS). */
 columns?:readonly string[]}
export interface SnapshotReader {read(request:SnapshotReadRequest):AsyncIterable<TypedValue[][]>}
const text=(x:unknown)=>typeof x==='string'&&x.length>0?x:null;
const metadataFields=['operation','datacube.operation','datacube.snapshot-id','datacube.run-id','datacube.attempt-id','added-data-files','deleted-data-files','total-data-files','added-records','deleted-records','total-records','total-delete-files','total-equality-deletes','total-position-deletes'];
function checkSnapshot(actual:IcebergSnapshot,d:StageDescriptor){
 const c=d.content,stage=c.snapshot;
 checked(actual.id===stage.id&&actual.parentId===stage.parentId&&actual.sequenceNumber===stage.sequenceNumber&&actual.timestampMs===stage.timestampMs&&actual.manifestList===stage.manifestList&&actual.schemaId===stage.schemaId);
 for(const name of metadataFields)checked(actual.summary[name]===stage.summary[name]);
 const op=stage.summary['datacube.operation']??'append';
 // Replace an empty table (the first version, for example) does not remove anything, and PyIceberg records the operation as an append.
 const removed=['deleted-data-files','deleted-records'].some(key=>(stage.summary[key]??'0')!=='0');
 checked(op==='append'&&stage.summary.operation==='append'||op==='replace_snapshot'&&(stage.summary.operation==='overwrite'||stage.summary.operation==='append'&&!removed));
 for(const key of ['total-delete-files','total-equality-deletes','total-position-deletes'])checked((stage.summary[key]??'0')==='0');
 if(op==='append')checked(!removed);
 return op;
}
function count(summary:Record<string,string>,name:string):number{
 const value=summary[name]??'0';checked(/^(0|[1-9][0-9]*)$/.test(value));const n=Number(value);checked(Number.isSafeInteger(n));return n;
}
/** Backpressure keeps at most one batch in transit. Deadline can interrupt synchronous decoding. */
async function* readParquetWorker(bytes:Uint8Array,columns:LogicalColumn[],deadline:number,budget:number,limits:ReadLimits):AsyncIterable<ParquetEvent>{
 const copy=Uint8Array.from(bytes),worker=new Worker(new URL('./snapshot-parquet-worker.ts',import.meta.url),{workerData:{bytes:copy,columns,budget,limits},transferList:[copy.buffer],resourceLimits:{maxOldGenerationSizeMb:128}});
 const queue:Array<ParquetEvent|{kind:'done'}|{kind:'error'}>=[];let wake:(()=>void)|undefined;
 const push=(event:ParquetEvent|{kind:'done'}|{kind:'error'})=>{queue.push(event);wake?.();wake=undefined;};
 worker.on('message',push);worker.on('error',()=>push({kind:'error'}));worker.on('exit',code=>{if(code!==0)push({kind:'error'});});
 const timer=setTimeout(()=>{void worker.terminate();push({kind:'error'});},Math.max(0,deadline-Date.now()));
 try{for(;;){if(!queue.length)await new Promise<void>(resolve=>{wake=resolve;});const event=queue.shift()!;if(event.kind==='done')return;if(event.kind==='error')throw invalid();yield event;worker.postMessage('next');}}
 finally{clearTimeout(timer);await worker.terminate();}
}

type AvroFile={path:string;bytes:Uint8Array};
async function readAvroWorker(files:AvroFile[],deadline:number):Promise<Map<string,unknown[]>>{
 const worker=new Worker(new URL('./snapshot-avro-worker.ts',import.meta.url),{workerData:{files},resourceLimits:{maxOldGenerationSizeMb:128}});
 let timer:ReturnType<typeof setTimeout>|undefined;
 try{return await new Promise((resolve,reject)=>{
  timer=setTimeout(()=>reject(invalid()),Math.max(0,deadline-Date.now()));
  worker.once('error',()=>reject(invalid()));worker.once('exit',code=>{if(code!==0)reject(invalid());});
  worker.once('message',(message:{kind:string;result?:Array<{path:string;records:unknown[]}>})=>{
   if(message.kind!=='done'||!Array.isArray(message.result))return reject(invalid());
   resolve(new Map(message.result.map(file=>[file.path,file.records])));
  });
 });}finally{if(timer)clearTimeout(timer);await worker.terminate();}
}
function record(value:unknown):Record<string,unknown>{checked(typeof value==='object'&&value!==null&&!Array.isArray(value));return value as Record<string,unknown>;}
function exactInt(value:unknown):bigint{checked(typeof value==='bigint'||typeof value==='number'&&Number.isSafeInteger(value));return BigInt(value);}
function validateManifestStages(stages:Array<{d:StageDescriptor;files:StagedFile[];dataFiles:number}>,decoded:Map<string,unknown[]>,bucket:string,tableKey:string){
 const expected=new Map<string,StagedFile>(),known=new Map<string,StagedFile>(),knownMetadata=new Map<string,StagedFile>();let finalLive=new Map<string,{size:bigint;rows:bigint}>();
 for(const stage of stages){
  if((stage.d.content.snapshot.summary['datacube.operation']??'append')==='replace_snapshot')expected.clear();
  for(const file of stage.files)if(file.path.endsWith('.avro'))knownMetadata.set(file.path,file);
  for(const file of stage.files)if(file.path.endsWith('.parquet')){checked(!known.has(file.path));known.set(file.path,file);expected.set(file.path,file);}
  const list=decoded.get(stage.d.content.snapshot.manifestList);checked(list);const live=new Map<string,{size:bigint;rows:bigint}>();const manifests=new Set<string>();
  for(const entry of list){const m=record(entry);checked(typeof m.manifest_path==='string'&&!manifests.has(m.manifest_path));manifests.add(m.manifest_path);
   checked(m.content===undefined||m.content===0);checked(m.partition_spec_id===0);const manifestFile=knownMetadata.get(m.manifest_path);
   // Each replacement leaves in the list the manifesto that only records the files removed by it, and the following versions continue to quote it. It
   // is from a step prior to the read string and adds no line, as the list itself (checked by hash) says: it does not need to be downloaded (DAT-352).
   if(!manifestFile&&m.added_files_count!==undefined&&m.existing_files_count!==undefined&&exactInt(m.added_files_count)===0n&&exactInt(m.existing_files_count)===0n){
    const key=keyOfLocation(m.manifest_path,bucket);checked(key.startsWith(`${tableKey}/metadata/runs/`)&&key.endsWith('.avro')&&!key.split('/').includes('..'));continue;
   }
   checked(manifestFile&&exactInt(m.manifest_length)===BigInt(manifestFile.size));const rows=decoded.get(m.manifest_path);checked(rows);
   for(const row of rows){const e=record(row),f=record(e.data_file);checked(e.status===0||e.status===1||e.status===2);checked(f.content===undefined||f.content===0);checked(f.file_format==='PARQUET'&&typeof f.file_path==='string');
    const described=known.get(f.file_path),size=exactInt(f.file_size_in_bytes),rows=exactInt(f.record_count);checked(size>=0n&&rows>=0n);
    if(e.status===2){const key=keyOfLocation(f.file_path,bucket);checked(key.startsWith(`${tableKey}/data/runs/`)&&key.endsWith('.parquet')&&!key.split('/').includes('..'));if(described)checked(size===BigInt(described.size));continue;}checked(described&&size===BigInt(described.size));checked(!live.has(f.file_path));live.set(f.file_path,{size,rows});
   }
  }
  checked(live.size===expected.size);let rowCount=0n;
  for(const [path,file] of expected){const actual=live.get(path);checked(actual&&actual.size===BigInt(file.size)&&actual.rows>=0n);rowCount+=actual.rows;}
  checked(rowCount===BigInt(count(stage.d.content.snapshot.summary,'total-records')));finalLive=live;
 }
 return finalLive;
}

export function createSnapshotReader(options:{polaris:PolarisClient;s3:S3Client}):SnapshotReader{
 let busy=false;
 return {async *read(request){
  if(busy)throw invalid();busy=true;const deadline=Date.now()+DEADLINE_MS;
  const inTime=()=>checked(Date.now()<deadline);
  try{
   const {dataset,snapshot,schema}=request;
   checked(dataset.kind==='dataset'&&snapshot.resource.kind==='dataset'&&request.tenantId===dataset.tenantId&&snapshot.resource.tenantId===dataset.tenantId&&snapshot.resource.workspaceId===dataset.workspaceId&&snapshot.resource.id===dataset.id&&schema.columns.length>0&&schema.columns.length<=MAX_COLUMNS);
   checked(new Set(schema.columns.map(c=>c.name)).size===schema.columns.length);
   const columns=request.columns?request.columns.map(name=>{const column=schema.columns.find(c=>c.name===name);checked(column);return column;}):schema.columns,limits=request.columns?COLUMN_LIMITS:TABLE_LIMITS;checked(columns.length>0);
   const table=await options.polaris.loadTable(tableIdentifier(dataset),{deadline});checked(table);const tableKey=tableKeyOf(table.location,options.s3.bucket,dataset);
   let current=table.snapshots.find(s=>s.id===icebergSnapshotId(snapshot.snapshotId));checked(current&&current.summary[summaryKeys.snapshotId]===snapshot.snapshotId&&current.summary[summaryKeys.metadataDigest]===snapshot.digest);
   checked(new Set(table.snapshots.map(s=>s.id)).size===table.snapshots.length);
   const stages:{d:StageDescriptor;files:StagedFile[];dataFiles:number}[]=[],seen=new Set<string>();let files=0;
   while(current){inTime();checked(!seen.has(current.id)&&seen.size<MAX_DEPTH);seen.add(current.id);
    const logical=text(current.summary[summaryKeys.snapshotId]),metadata=text(current.summary[summaryKeys.metadataDigest]),runId=text(current.summary[summaryKeys.runId]),attemptId=text(current.summary[summaryKeys.attemptId]);checked(logical&&metadata&&runId&&attemptId&&icebergSnapshotId(logical)===current.id);
    const paths=attemptPaths(tableKey,runId,attemptId),bytes=await options.s3.getObject(paths.descriptor,{maxBytes:MAX_DESCRIPTOR,deadline});const d=parseDescriptor(bytes);
    verifyDescriptor(d,{dataset,runId,attemptId,newSnapshotId:logical,expectedSnapshotId:d.content.expectedSnapshotId,metadataDigest:metadata,bucket:options.s3.bucket,table});
    const operation=checkSnapshot(current,d);const unique=new Set<string>();const data=d.content.files.filter(f=>{const key=keyOfLocation(f.path,options.s3.bucket);checked(!unique.has(key));unique.add(key);if(key.startsWith(paths.data)){checked(key.endsWith('.parquet'));return true;}checked(key.startsWith(paths.metadata)&&key.endsWith('.avro'));return false;});
    checked(count(d.content.snapshot.summary,'added-data-files')===data.length);files+=d.content.files.length;checked(files<=MAX_FILES);stages.push({d,files:d.content.files,dataFiles:data.length});
    if(operation==='replace_snapshot'||current.parentId===null)break;
    const parent=table.snapshots.find(s=>s.id===current!.parentId);checked(parent&&parent.sequenceNumber<current.sequenceNumber&&d.content.expectedSnapshotId===parent.summary[summaryKeys.snapshotId]);current=parent;
   }
   stages.reverse();let bytesTotal=0,expandedTotal=0,rowsTotal=0,logicalTotal=0;
   const metadata:AvroFile[]=[];const allPaths=new Set<string>();let metadataBytes=0;
   // Prove metadata before yielding data: every referenced manifest must be a
   // hashed artifact from this table's verified Datacube snapshot chain.
   for(const stage of stages)for(const file of stage.files){checked(!allPaths.has(file.path));allPaths.add(file.path);checked(file.size<=MAX_FILE&&(bytesTotal+=file.size)<=MAX_TOTAL);
    if(file.path.endsWith('.avro')){checked(file.size<=MAX_DESCRIPTOR&&(metadataBytes+=file.size)<=MAX_METADATA_TOTAL);const bytes=await options.s3.getObject(keyOfLocation(file.path,options.s3.bucket),{maxBytes:file.size,deadline});checked(bytes.byteLength===file.size&&sha256Hex(bytes)===file.sha256);metadata.push({path:file.path,bytes});}
   }
   const live=validateManifestStages(stages,await readAvroWorker(metadata,deadline),options.s3.bucket,tableKey);
   let first=0;for(let n=0;n<stages.length;n++)if((stages[n]!.d.content.snapshot.summary['datacube.operation']??'append')==='replace_snapshot')first=n;
   for(const stage of stages.slice(first)){let stageRows=0;for(const file of stage.files){if(!file.path.endsWith('.parquet'))continue;inTime();const bytes=await options.s3.getObject(keyOfLocation(file.path,options.s3.bucket),{maxBytes:file.size,deadline});checked(bytes.byteLength===file.size&&sha256Hex(bytes)===file.sha256);
    for await(const event of readParquetWorker(bytes,columns,deadline,limits.logical-logicalTotal,limits)){
     inTime();if(event.kind==='metadata'){checked(live.get(file.path)?.rows===BigInt(event.rows));expandedTotal+=event.expanded;checked(expandedTotal<=MAX_TOTAL&&(rowsTotal+event.rows)<=limits.rows&&(rowsTotal+event.rows)*columns.length<=limits.cells);continue;}
     const batch=event.batch;logicalTotal+=logicalBatch(batch);checked(logicalTotal<=limits.logical);checked(rowsTotal+batch.length<=limits.rows&&(rowsTotal+batch.length)*columns.length<=limits.cells);rowsTotal+=batch.length;stageRows+=batch.length;yield batch;
    }
   }checked(stageRows===count(stage.d.content.snapshot.summary,'added-records')&&rowsTotal===count(stage.d.content.snapshot.summary,'total-records'));}
  }finally{busy=false;}
 }};
}
