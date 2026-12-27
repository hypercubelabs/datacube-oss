import {parentPort,workerData} from 'node:worker_threads';
import {inflateRawSync} from 'node:zlib';
import avsc from 'avsc';
const {streams,types,Type}=avsc;

// Decode untrusted OCF in the disposable, time/heap-bounded worker. Iceberg IDs
// may exceed 2^53, so Avro long values must never pass through Number.
const long=types.LongType.__with({
 fromBuffer:(b:Buffer)=>b.readBigInt64LE(),toBuffer:(n:bigint)=>{const b=Buffer.alloc(8);b.writeBigInt64LE(n);return b;},
 fromJSON:(x:string|number)=>BigInt(x),toJSON:(x:bigint)=>x.toString(),isValid:(x:unknown)=>typeof x==='bigint',compare:(a:bigint,b:bigint)=>a<b?-1:a>b?1:0,
});
const limit=8*1024*1024;let expanded=0,records=0,resultBytes=0;
async function decode(bytes:Uint8Array):Promise<unknown[]>{
 const decoder=new streams.BlockDecoder({
  parseHook:schema=>Type.forSchema(schema,{typeHook:s=>s==='long'||typeof s==='object'&&s!==null&&'type' in s&&s.type==='long'?long:undefined}),
  codecs:{null:(b,cb)=>{expanded+=b.length;cb(expanded<=limit?null:new Error('limit'),b);},deflate:(b,cb)=>{try{const out=inflateRawSync(b,{maxOutputLength:limit});expanded+=out.length;cb(expanded<=limit?null:new Error('limit'),out);}catch(e){cb(e as Error);}}},
 });
 const result:unknown[]=[];decoder.end(Buffer.from(bytes));for await(const value of decoder){
  if(++records>4096||!value||typeof value!=='object')throw Error('limit');
  // Only fields used for validation cross the worker boundary; metrics and
  // arbitrary nested metadata in manifests are never cloned into the API.
  const v=value as Record<string,unknown>;let item:Record<string,unknown>;
  if(typeof v.manifest_path==='string')item={manifest_path:v.manifest_path,manifest_length:v.manifest_length,content:v.content,partition_spec_id:v.partition_spec_id,added_files_count:v.added_files_count,existing_files_count:v.existing_files_count};
  else{const f=v.data_file;if(!f||typeof f!=='object')throw Error('invalid');const d=f as Record<string,unknown>;item={status:v.status,data_file:{content:d.content,file_path:d.file_path,file_format:d.file_format,file_size_in_bytes:d.file_size_in_bytes,record_count:d.record_count}};}
  const path=typeof item.manifest_path==='string'?item.manifest_path:(item.data_file as Record<string,unknown>)?.file_path;if(typeof path!=='string'||path.length>4096)throw Error('limit');resultBytes+=512+path.length*2;if(resultBytes>limit)throw Error('limit');result.push(item);
 }return result;
}
const port=parentPort;if(!port)throw Error('worker required');
try{const input=workerData as {files:Array<{path:string;bytes:Uint8Array}>};const result=[];for(const file of input.files)result.push({path:file.path,records:await decode(file.bytes)});port.postMessage({kind:'done',result});}catch{port.postMessage({kind:'error'});}port.close();
