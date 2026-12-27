// Parquet flat, PLAIN/sem compression. Only receives lines already autorizadas/projetadas; no executable path or code.
// The envelope is compatible with dcparquet.py; DECIMAL uses exact integer (up to 38 digits) and never DOUBLE.
import {Refusal} from '@datacube/contracts-ts';
import type {LogicalColumn,TypedValue} from '@datacube/contracts-ts';

export const sharingMaxBytes=16*1024*1024,sharingMaxRows=100000,sharingMaxColumns=256;
const unsupported=()=>new Refusal(422,'capability_unsupported');
const invalid=()=>new Refusal(503,'dependency_unavailable');
const quota=()=>new Refusal(429,'quota_exceeded');
const i32=(n:number)=>{const b=Buffer.alloc(4);b.writeInt32LE(n);return b;};
function varint(n:bigint){const b:number[]=[];do{const v=Number(n&127n);n>>=7n;b.push(v|(n?128:0));}while(n);return Buffer.from(b);}
const zig=(n:number|bigint)=>{const v=BigInt(n);return varint((v<<1n)^(v>>63n));};
const wellFormed=(s:string)=>!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(s);
const utf=(s:string)=>{if(!wellFormed(s))throw invalid();const b=Buffer.from(s);return Buffer.concat([varint(BigInt(b.length)),b]);};
class Struct{
 private fields:Buffer[]=[];private last=0;
 private field(id:number,kind:number,value:Buffer){const delta=id-this.last;if(delta<1)throw invalid();this.fields.push(delta<=15?Buffer.from([(delta<<4)|kind]):Buffer.concat([Buffer.from([kind]),zig(id)]),value);this.last=id;return this;}
 int(id:number,n:number|bigint,big=false){return this.field(id,big?6:5,zig(n));}
 text(id:number,s:string){return this.field(id,8,utf(s));}
 struct(id:number,s:Struct){return this.field(id,12,s.bytes());}
 list(id:number,type:number,values:Buffer[]){return this.field(id,9,Buffer.concat([values.length<15?Buffer.from([(values.length<<4)|type]):Buffer.concat([Buffer.from([240|type]),varint(BigInt(values.length))]),...values]));}
 bytes(){return Buffer.concat([...this.fields,Buffer.from([0])]);}
}
interface Kind{physical:number;converted?:number;length?:number;precision?:number;scale?:number}
function kind(c:LogicalColumn):Kind{
 switch(c.type){
  case 'string':return {physical:6,converted:0};case 'binary':return {physical:6};case 'boolean':return {physical:0};
  case 'integer':return {physical:2};case 'double':return {physical:5};case 'date':return {physical:1,converted:6};
  case 'timestamp':if(c.timezone!=='UTC')throw unsupported();return {physical:2,converted:10};
  case 'decimal':if(!Number.isInteger(c.precision)||!Number.isInteger(c.scale)||c.precision!<1||c.precision!>38||c.scale!<0||c.scale!>c.precision!)throw unsupported();return {physical:c.precision!<=18?2:7,...(c.precision!>18?{length:16}:{}),converted:5,precision:c.precision,scale:c.scale};
  default:throw unsupported();
 }
}
export function sharingParquetSupported(columns:LogicalColumn[]){if(columns.length<1||columns.length>sharingMaxColumns||new Set(columns.map(c=>c.name)).size!==columns.length)throw unsupported();for(const c of columns)kind(c);}
function exactDecimal(text:string,k:Kind){
 const m=/^(-?)(\d+)(?:\.(\d+))?$/.exec(text);if(!m)throw invalid();
 const fraction=m[3]??'',scale=k.scale!;if(fraction.length>scale&&/[^0]/.test(fraction.slice(scale)))throw invalid();
 const n=BigInt(m[2]!+fraction.slice(0,scale).padEnd(scale,'0'))*(m[1]?-1n:1n);
 if((n<0n?-n:n).toString().length>k.precision!)throw invalid();return n;
}
function integer(n:bigint,k:Kind){
 if(k.length===16){if(n<-(1n<<127n)||n>=(1n<<127n))throw invalid();let value=n<0n?(1n<<128n)+n:n;const b=Buffer.alloc(16);for(let p=15;p>=0;p--){b[p]=Number(value&255n);value>>=8n;}return b;}
 if(n<-(1n<<63n)||n>=(1n<<63n))throw invalid();const b=Buffer.alloc(8);b.writeBigInt64LE(n);return b;
}
function encode(c:LogicalColumn,k:Kind,cells:TypedValue[]){
 if(c.type==='boolean'){const bits=Buffer.alloc(Math.ceil(cells.length/8));cells.forEach((cell,i)=>{if(cell.type!=='boolean')throw invalid();if(cell.value)bits[i>>3]!|=1<<(i%8);});return bits;}
 const chunks:Buffer[]=[];let bytes=0;
 for(const cell of cells){
  if(cell.type!==c.type)throw invalid();let b:Buffer;
  switch(cell.type){
   case 'string':if(!wellFormed(cell.value))throw invalid();b=Buffer.from(cell.value);b=Buffer.concat([i32(b.length),b]);break;
   case 'binary':b=Buffer.from(cell.value,'base64');if(b.toString('base64')!==cell.value)throw invalid();b=Buffer.concat([i32(b.length),b]);break;
   case 'integer':if(!/^-?\d+$/.test(cell.value))throw invalid();b=integer(BigInt(cell.value),k);break;
   case 'decimal':b=integer(exactDecimal(cell.value,k),k);break;
   case 'double':{const value=Number(cell.value);if(!cell.value.trim()||!Number.isFinite(value))throw invalid();b=Buffer.alloc(8);b.writeDoubleLE(value);break;}
   case 'date':{if(!/^\d{4}-\d{2}-\d{2}$/.test(cell.value))throw invalid();const ms=Date.parse(cell.value+'T00:00:00Z');if(!Number.isFinite(ms)||new Date(ms).toISOString().slice(0,10)!==cell.value)throw invalid();b=i32(ms/86400000);break;}
   case 'timestamp':{const m=/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?Z$/.exec(cell.value);if(!m)throw invalid();const ms=Date.parse(m[1]+'Z');if(!Number.isFinite(ms)||new Date(ms).toISOString().slice(0,19)!==m[1])throw invalid();b=integer(BigInt(ms)*1000n+BigInt((m[2]??'').padEnd(6,'0')),k);break;}
   default:throw invalid();
  }
  bytes+=b.length;if(bytes>sharingMaxBytes)throw quota();chunks.push(b);
 }
 return Buffer.concat(chunks,bytes);
}
function levels(defined:boolean[]){const parts:Buffer[]=[];for(let i=0;i<defined.length;){let end=i+1;while(end<defined.length&&defined[end]===defined[i])end++;parts.push(varint(BigInt((end-i)*2)),Buffer.from([defined[i]?1:0]));i=end;}const b=Buffer.concat(parts);return Buffer.concat([i32(b.length),b]);}
export function sharingParquet(columns:LogicalColumn[],rows:TypedValue[][]):Buffer{
 sharingParquetSupported(columns);if(rows.length>sharingMaxRows||rows.length*columns.length>1000000)throw quota();
 if(rows.some(row=>row.length!==columns.length))throw invalid();
 const body=[Buffer.from('PAR1')],schema=[new Struct().text(4,'schema').int(5,columns.length)],chunks:Struct[]=[];let size=4,total=0;
 for(const [index,c] of columns.entries()){
  const k=kind(c),element=new Struct().int(1,k.physical);if(k.length)element.int(2,k.length);element.int(3,c.nullable?1:0).text(4,c.name);
  if(k.converted!==undefined)element.int(6,k.converted);if(k.precision!==undefined)element.int(7,k.scale!).int(8,k.precision);schema.push(element);
  if(!rows.length)continue;
  const cells=rows.map(row=>row[index]!),defined=cells.map(cell=>cell.type!=='null');if(!c.nullable&&defined.some(v=>!v))throw invalid();
  const data=encode(c,k,cells.filter(cell=>cell.type!=='null')),page=Buffer.concat([...(c.nullable?[levels(defined)]:[]),data]);
  const header=new Struct().int(1,0).int(2,page.length).int(3,page.length).struct(5,new Struct().int(1,rows.length).int(2,0).int(3,3).int(4,3)).bytes();
  const length=header.length+page.length;const meta=new Struct().int(1,k.physical).list(2,5,[zig(0),zig(3)]).list(3,8,[utf(c.name)]).int(4,0).int(5,rows.length,true).int(6,length,true).int(7,length,true).int(9,size,true);
  chunks.push(new Struct().int(2,size,true).struct(3,meta));body.push(header,page);size+=length;total+=length;if(size>sharingMaxBytes)throw quota();
 }
 const groups=rows.length?[new Struct().list(1,12,chunks.map(c=>c.bytes())).int(2,total,true).int(3,rows.length,true)]:[];
 const footer=new Struct().int(1,1).list(2,12,schema.map(c=>c.bytes())).int(3,rows.length,true).list(4,12,groups.map(g=>g.bytes())).text(6,'datacube').bytes();
 size+=footer.length+8;if(size>sharingMaxBytes)throw quota();return Buffer.concat([...body,footer,i32(footer.length),Buffer.from('PAR1')],size);
}
