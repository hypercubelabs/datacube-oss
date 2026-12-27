// Export of Datacube Database results (DAT-248, CMP-05): CSV and JSON generated in the browser from the lines that the server has already returned.
// Nothing goes to the server; the server cut (1000 lines or byte limit) is warned, never hidden.

/** PostgreSQL identifier between double quotes; internal quotation marks folded. */
export const quoteIdent=name=>'"'+String(name).replace(/"/g,'""')+'"';
/** SELECT of preview of a relationship, with cited identifiers. */
export const previewSql=(schema,name,limit=100)=>`SELECT * FROM ${quoteIdent(schema)}.${quoteIdent(name)} LIMIT ${Math.max(1,Math.min(1000,Number(limit)||100))}`;

// Simple number is not formula: "-5" stays as it is; the rest that starts with = + - @ TAB or CR wins 'in front.
const PLAIN_NUMBER=/^[+-]?\d+(\.\d+)?([eE][+-]?\d+)?$/;
export function csvCell(value){
 if(value===null||value===undefined)return '';
 let text=String(value);
 if(/^[=+\-@\t\r]/.test(text)&&!PLAIN_NUMBER.test(text))text="'"+text;
 return /[",\r\n]/.test(text)||text!==text.trim()&&/^\s|\s$/.test(text)?'"'+text.replace(/"/g,'""')+'"':text;
}
export function toCsv(columns,rows){
 const line=cells=>cells.map(csvCell).join(',');
 return '﻿'+[line(columns.map(c=>c.name)),...rows.map(line)].join('\r\n')+'\r\n';
}
/** List of objects; Repeated column names gain _2 suffix, _3 to not lose values. */
export function toJson(columns,rows){
 const seen=new Map(),keys=columns.map(c=>{const n=(seen.get(c.name)||0)+1;seen.set(c.name,n);return n===1?c.name:`${c.name}_${n}`;});
 return JSON.stringify(rows.map(row=>Object.fromEntries(keys.map((key,i)=>[key,row[i]??null]))),null,2)+'\n';
}
/** File name: Safe Parts, Today Date and Extension. */
export function exportFileName(parts,extension,now=new Date()){
 const safe=parts.map(p=>String(p).replace(/[^A-Za-z0-9._-]+/g,'-').replace(/^-+|-+$/g,'')).filter(Boolean).join('-')||'lakebase';
 return `${safe.slice(0,120)}-${now.toISOString().slice(0,10)}.${extension}`;
}
export const EXPORT_TYPES={csv:['text/csv;charset=utf-8',toCsv],json:['application/json;charset=utf-8',toJson]};
/** Mounts the content of the requested format for a result from the server. */
export function exportResult(format,result){
  const [mime,build]=EXPORT_TYPES[format]||[];
  if(!build||!result?.columns?.length)return null;
  return {mime,content:build(result.columns,result.rows||[]),truncated:!!result.truncated,rowCount:(result.rows||[]).length};
}
export function download(content,mime,filename){
 const url=URL.createObjectURL(new Blob([content],{type:mime})),link=document.createElement('a');
 link.href=url;link.download=filename;document.body.appendChild(link);link.click();link.remove();
 setTimeout(()=>URL.revokeObjectURL(url),1000);
}
