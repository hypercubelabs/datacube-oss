// Minimal Avro OCF fixtures; production Iceberg manifests are additionally tested
// against independently generated PyIceberg files.
import avsc from 'avsc';
const {Type}=avsc;
const sync=Buffer.from('00112233445566778899aabbccddeeff','hex');
const header=Type.forSchema({type:'record',name:'Header',fields:[{name:'magic',type:{type:'fixed',name:'Magic',size:4}},{name:'meta',type:{type:'map',values:'bytes'}},{name:'sync',type:{type:'fixed',name:'Sync',size:16}}]});
const count=Type.forSchema('long');
function ocf(schema:object,records:object[]):Buffer{
 const type=Type.forSchema(schema as Parameters<typeof Type.forSchema>[0]),body=Buffer.concat(records.map(r=>type.toBuffer(r)));
 return Buffer.concat([header.toBuffer({magic:Buffer.from([79,98,106,1]),meta:{'avro.schema':Buffer.from(JSON.stringify(schema)),'avro.codec':Buffer.from('null')},sync}),...(records.length?[count.toBuffer(records.length),count.toBuffer(body.length),body,sync]:[])]);
}
const manifestSchema={type:'record',name:'manifest_entry',fields:[{name:'status',type:'int'},{name:'data_file',type:{type:'record',name:'data_file',fields:[{name:'content',type:'int'},{name:'file_path',type:'string'},{name:'file_format',type:'string'},{name:'file_size_in_bytes',type:'long'},{name:'record_count',type:'long'}]}}]};
const listSchema={type:'record',name:'manifest_file',fields:[{name:'manifest_path',type:'string'},{name:'manifest_length',type:'long'},{name:'content',type:'int'},{name:'partition_spec_id',type:'int'},{name:'added_files_count',type:'int'},{name:'existing_files_count',type:'int'}]};
export function syntheticManifests(manifestPath:string,files:Array<{path:string;size:number;rows:number}>,carried:Array<{path:string;added:number}>=[]){
 const manifest=ocf(manifestSchema,files.map(f=>({status:1,data_file:{content:0,file_path:f.path,file_format:'PARQUET',file_size_in_bytes:f.size,record_count:f.rows}})));
 return {manifest,list:ocf(listSchema,[{manifest_path:manifestPath,manifest_length:manifest.length,content:0,partition_spec_id:0,added_files_count:files.length,existing_files_count:0},
  // Manifest from a previous version that the new list continues to quote.
  ...carried.map(m=>({manifest_path:m.path,manifest_length:100,content:0,partition_spec_id:0,added_files_count:m.added,existing_files_count:0}))])};
}
