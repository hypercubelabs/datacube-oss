// Disposable-worker codec only. Keep descriptor, AJV and service modules out of this graph.
import {parquetMetadataAsync,parquetScan} from 'hyparquet';
import type {AsyncBuffer,FileMetaData,SchemaElement} from 'hyparquet';
import {compressors as codecs} from 'hyparquet-compressors';
import {zstdDecompressSync} from 'node:zlib';
import type {LogicalColumn,TypedValue} from '@datacube/contracts-ts';
import {MAX_COLUMNS,MAX_GROUPS,MAX_FILE,MAX_LOGICAL,MAX_BATCH,MAX_CELL,BATCH,TABLE_LIMITS,checked,invalid,logicalCell} from './snapshot-read-limits.ts';
import type {ReadLimits} from './snapshot-read-limits.ts';
const nonnegative=(n:bigint)=>n>=0n&&n<=BigInt(Number.MAX_SAFE_INTEGER);
function primitive(element:SchemaElement,column:LogicalColumn):boolean{
 const logical=element.logical_type,converted=element.converted_type;
 if(element.num_children||element.repetition_type==='REPEATED')return false;
 switch(column.type){
 case 'string':return element.type==='BYTE_ARRAY'&&(converted==='UTF8'||logical?.type==='STRING');
 case 'integer':return element.type==='INT64'&&(!converted||converted==='INT_64')&&(!logical||logical.type==='INTEGER'&&logical.bitWidth===64&&logical.isSigned);
 case 'double':return element.type==='DOUBLE'&&!converted&&!logical;
 case 'boolean':return element.type==='BOOLEAN'&&!converted&&!logical;
 case 'binary':return element.type==='BYTE_ARRAY'&&!converted&&!logical;
 case 'date':return element.type==='INT32'&&(converted==='DATE'||logical?.type==='DATE');
 case 'timestamp':return column.timezone==='UTC'&&element.type==='INT64'&&(converted==='TIMESTAMP_MICROS'||logical?.type==='TIMESTAMP'&&logical.unit==='MICROS'&&logical.isAdjustedToUTC);
 case 'decimal':return ['INT32','INT64','FIXED_LEN_BYTE_ARRAY','BYTE_ARRAY'].includes(element.type??'')&&(converted==='DECIMAL'||logical?.type==='DECIMAL')&&(element.precision??(logical?.type==='DECIMAL'?logical.precision:undefined))===column.precision&&(element.scale??(logical?.type==='DECIMAL'?logical.scale:undefined))===column.scale;
 default:return false;
 }
}
function validateFooter(meta:FileMetaData,columns:LogicalColumn[],maxRows:number){
 checked(meta.schema.length<=MAX_COLUMNS+1&&meta.schema[0]?.num_children===meta.schema.length-1&&meta.row_groups.length<=MAX_GROUPS&&nonnegative(meta.num_rows)&&meta.num_rows<=BigInt(maxRows));
 const fields=meta.schema.slice(1),byName=new Map<string,SchemaElement>();
 for(const field of fields){checked(!byName.has(field.name)&&!field.num_children&&field.repetition_type!=='REPEATED');byName.set(field.name,field);}
 for(const column of columns){const field=byName.get(column.name);if(!field){checked(column.nullable);continue;}checked(primitive(field,column));}
 let total=0n,rows=0n;
 for(const group of meta.row_groups){checked(nonnegative(group.num_rows)&&nonnegative(group.total_byte_size)&&group.columns.length===fields.length);rows+=group.num_rows;const names=new Set<string>();
  for(const part of group.columns){const md=part.meta_data;checked(md&&!part.file_path&&md.path_in_schema.length===1&&byName.has(md.path_in_schema[0]!)&&!names.has(md.path_in_schema[0]!)&&nonnegative(md.num_values)&&md.num_values===group.num_rows&&nonnegative(md.total_uncompressed_size)&&nonnegative(md.total_compressed_size));names.add(md.path_in_schema[0]!);checked(['UNCOMPRESSED','SNAPPY','ZSTD'].includes(md.codec));total+=md.total_uncompressed_size;}
 }
 checked(rows===meta.num_rows&&total<=BigInt(MAX_FILE));return {total:Number(total),fields:byName};
}
export function decimal(value:unknown,scale:number,precision:number):string{
 let n:bigint;
 if(typeof value==='bigint')n=value;else if(typeof value==='number'&&Number.isSafeInteger(value))n=BigInt(value);else if(value instanceof Uint8Array){checked(value.length>0&&value.length<=16);n=0n;for(const byte of value)n=(n<<8n)|BigInt(byte);if(value[0]!&128)n-=1n<<BigInt(value.length*8);}else throw invalid();
 const sign=n<0n?'-':'',digits=(n<0n?-n:n).toString();checked(digits.length<=precision);if(!scale)return sign+digits;const padded=digits.padStart(scale+1,'0');return `${sign}${padded.slice(0,-scale)}.${padded.slice(-scale)}`;
}
export function temporalMicros(value:unknown):string{
 checked(typeof value==='bigint');let seconds=value/1000000n,remainder=value%1000000n;if(remainder<0n){seconds--;remainder+=1000000n;}
 const ms=Number(seconds*1000n);checked(Number.isSafeInteger(ms));const d=new Date(ms);checked(Number.isFinite(d.getTime()));const iso=d.toISOString();checked(/^\d{4}-/.test(iso));return iso.replace('.000Z',`.${remainder.toString().padStart(6,'0')}Z`);
}
function cell(column:LogicalColumn,value:unknown):TypedValue{
 if(value===null||value===undefined){checked(column.nullable);return {type:'null',value:null};}
 switch(column.type){
 case 'string':checked(typeof value==='string');return {type:'string',value};
 case 'integer':checked(typeof value==='bigint'||typeof value==='number'&&Number.isSafeInteger(value));return {type:'integer',value:String(value)};
 case 'double':checked(typeof value==='number'&&Number.isFinite(value));return {type:'double',value:Object.is(value,-0)?'-0':String(value)};
 case 'boolean':checked(typeof value==='boolean');return {type:'boolean',value};
 case 'decimal':return {type:'decimal',value:decimal(value,column.scale!,column.precision!)};
 case 'date':{checked(typeof value==='number'&&Number.isSafeInteger(value));const date=new Date(value*86400000);checked(Number.isFinite(date.getTime()));const iso=date.toISOString();checked(/^\d{4}-/.test(iso));return {type:'date',value:iso.slice(0,10)};}
 case 'timestamp':return {type:'timestamp',value:temporalMicros(value),timezone:'UTC'};
 case 'binary':checked(value instanceof Uint8Array&&value.byteLength<=MAX_CELL/2);return {type:'binary',encoding:'base64',value:Buffer.from(value).toString('base64')};
 default:throw invalid();
 }
}
const compressors=Object.fromEntries(['SNAPPY','ZSTD'].map(name=>[name,(input:Uint8Array,length:number)=>{checked(Number.isSafeInteger(length)&&length>=0&&length<=MAX_FILE);const fn=codecs[name as 'SNAPPY'|'ZSTD'];checked(fn);const out=name==='ZSTD'?zstdDecompressSync(input,{maxOutputLength:Math.max(1,length)}):fn(input,length);checked(out.length===length);return out;}]));

export type ParquetEvent={kind:'metadata';rows:number;expanded:number}|{kind:'batch';batch:TypedValue[][]};
/** Only called inside the disposable decoding worker. */
export async function* decodeSnapshotParquet(bytes:Uint8Array,columns:LogicalColumn[],budget=MAX_LOGICAL,limits:ReadLimits=TABLE_LIMITS):AsyncIterable<ParquetEvent>{
 const buffer:AsyncBuffer={byteLength:bytes.byteLength,slice:(start,end=bytes.byteLength)=>{checked(Number.isSafeInteger(start)&&Number.isSafeInteger(end)&&start>=0&&end>=start&&end<=bytes.byteLength);return bytes.buffer.slice(bytes.byteOffset+start,bytes.byteOffset+end) as ArrayBuffer;}};
 const meta=await parquetMetadataAsync(buffer,{parsers:{timestampFromMicroseconds:x=>x,dateFromDays:x=>x},geoparquet:false});const footer=validateFooter(meta,columns,limits.rows);
 const expected=Number(meta.num_rows);checked(expected<=limits.rows&&expected*columns.length<=limits.cells);yield {kind:'metadata',rows:expected,expanded:footer.total};
 const names=columns.filter(c=>footer.fields.has(c.name)).map(c=>c.name),clean=structuredClone(meta);
 // Keep decimal values in their exact physical representation, never Number.
 for(const column of columns)if(column.type==='decimal'){const field=clean.schema.slice(1).find(e=>e.name===column.name);if(field){delete field.converted_type;delete field.logical_type;}}
 const scan=await parquetScan({file:buffer,metadata:clean,columns:names,utf8:false,compressors,parsers:{timestampFromMicroseconds:x=>x,dateFromDays:x=>x},geoparquet:false,useOffsetIndex:false});
 let seen=0,logical=0;for(const range of scan.ranges){const arrays=new Map<string,Awaited<ReturnType<typeof scan.readColumn>>>();for(const name of names)arrays.set(name,await scan.readColumn({column:name,...range}));
  const length=range.rowEnd-range.rowStart;checked(Number.isSafeInteger(length)&&length>=0);for(const arr of arrays.values())checked(arr.length===length);
  for(let offset=0;offset<length;){const batch:TypedValue[][]=[];let size=64;while(offset<length&&batch.length<BATCH){const row:TypedValue[]=[];let rowSize=64;for(const col of columns){const value=cell(col,arrays.get(col.name)?.[offset]);rowSize+=logicalCell(value);checked(rowSize+64<=MAX_BATCH);row.push(value);} if(batch.length&&size+rowSize>MAX_BATCH)break;size+=rowSize;logical+=rowSize+(batch.length===0?64:0);checked(logical<=budget);batch.push(row);offset++;}seen+=batch.length;checked(seen<=expected);yield {kind:'batch',batch};}
 }checked(seen===expected);
}
