import {phrase} from '../core/i18n.js';
const encoder=new TextEncoder();
const plain=value=>!!value&&typeof value==='object'&&!Array.isArray(value);
const formats={csv:{delimiter:',',mime:'text/csv;charset=utf-8',extension:'csv'},tsv:{delimiter:'\t',mime:'text/tab-separated-values;charset=utf-8',extension:'tsv'},xlsx:{mime:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',extension:'xlsx'}};
const xml=value=>String(value).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g,'�').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&apos;');
const formula=value=>typeof value==='string'&&/^\s*[=+\-@]/.test(value)?`'${value}`:value;
function cells(rows){
 if(!Array.isArray(rows))throw new TypeError(phrase('Query export rows must be an array'));
 const columns=[],seen=new Set();
 for(const row of rows){
  if(!plain(row))throw new TypeError(phrase('Query export rows must contain plain objects'));
  for(const key of Object.keys(row)){if(!seen.has(key)){seen.add(key);columns.push(key);}}
 }
 for(const row of rows)for(const key of columns){const value=row[key];if(value!==null&&value!==undefined&&typeof value!=='string'&&typeof value!=='number'&&typeof value!=='boolean')throw new TypeError(phrase('Query export values must be string, number, boolean, null, or undefined'));if(typeof value==='number'&&!Number.isFinite(value))throw new TypeError(phrase('Query export numbers must be finite'));}
 return {columns,rows};
}
function display(value){return value===null||value===undefined?'':String(value);}
function delimited(data,delimiter){
 const field=value=>{const text=display(formula(value));return text.includes(delimiter)||/["\r\n]/.test(text)?`"${text.replace(/"/g,'""')}"`:text;};
 return [data.columns,...data.rows.map(row=>data.columns.map(column=>row[column]))].map(row=>row.map(field).join(delimiter)).join('\r\n');
}
function crc32(bytes){let crc=0xffffffff;for(const byte of bytes){crc^=byte;for(let bit=0;bit<8;bit++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}return(crc^0xffffffff)>>>0;}
function u16(value){return[value&255,(value>>>8)&255];}
function u32(value){return[value&255,(value>>>8)&255,(value>>>16)&255,(value>>>24)&255];}
function zip(files){
 let offset=0;const locals=[],central=[];
 for(const [name,text] of files){const filename=encoder.encode(name),body=encoder.encode(text),crc=crc32(body),local=new Uint8Array([...u32(0x04034b50),...u16(20),...u16(0),...u16(0),...u16(0),...u16(0),...u32(crc),...u32(body.length),...u32(body.length),...u16(filename.length),...u16(0),...filename,...body]);locals.push(local);central.push(new Uint8Array([...u32(0x02014b50),...u16(20),...u16(20),...u16(0),...u16(0),...u16(0),...u16(0),...u32(crc),...u32(body.length),...u32(body.length),...u16(filename.length),...u16(0),...u16(0),...u16(0),...u16(0),...u32(0),...u32(offset),...filename]));offset+=local.length;}
 const directory=central.reduce((total,file)=>total+file.length,0),end=new Uint8Array([...u32(0x06054b50),...u16(0),...u16(0),...u16(files.length),...u16(files.length),...u32(directory),...u32(offset),...u16(0)]),all=[...locals,...central,end],size=all.reduce((total,file)=>total+file.length,0),out=new Uint8Array(size);let position=0;for(const file of all){out.set(file,position);position+=file.length;}return out;
}
function columnName(index){let value=index+1,name='';while(value){const remainder=(value-1)%26;name=String.fromCharCode(65+remainder)+name;value=Math.floor((value-1)/26);}return name;}
function stringCell(ref,value){const safe=formula(value);return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xml(safe)}</t></is></c>`;}
function worksheet(data){
 const row=(values,index,headers=false)=>`<row r="${index+1}">${values.map((value,column)=>{const ref=`${columnName(column)}${index+1}`;if(headers||typeof value==='string')return stringCell(ref,value);if(typeof value==='number')return `<c r="${ref}"><v>${value}</v></c>`;if(typeof value==='boolean')return `<c r="${ref}" t="b"><v>${value?1:0}</v></c>`;return '';}).join('')}</row>`;
 const rows=[row(data.columns,0,true),...data.rows.map((entry,index)=>row(data.columns.map(column=>entry[column]),index+1))];
 const dimension=data.columns.length?`<dimension ref="A1:${columnName(data.columns.length-1)}${Math.max(1,data.rows.length+1)}"/>`:'';
 return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${dimension}<sheetData>${rows.join('')}</sheetData></worksheet>`;
}
function xlsx(data){return zip([
 ['[Content_Types].xml','<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>'],
 ['_rels/.rels','<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
 ['xl/workbook.xml','<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Results" sheetId="1" r:id="rId1"/></sheets></workbook>'],
 ['xl/_rels/workbook.xml.rels','<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'],
 ['xl/worksheets/sheet1.xml',worksheet(data)]
 ]);}

/** Export synthetic query result rows without persistence or network access. */
export function queryExport(rows,format){
 if(!Object.hasOwn(formats,format))throw new TypeError(phrase('Choose csv, tsv, or xlsx for query export'));
 const data=cells(rows),info=formats[format];
 return {bytes:format==='xlsx'?xlsx(data):delimited(data,info.delimiter),mime:info.mime,extension:info.extension};
}
