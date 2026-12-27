import assert from 'node:assert/strict';
import {queryExport} from '../src/services/query-export.js';

const csv=queryExport([{name:'Ada, "A"',note:'one\ntwo',amount:12,formula:' =1+1'}],'csv');
assert.equal(csv.mime,'text/csv;charset=utf-8');
assert.equal(csv.extension,'csv');
assert.equal(csv.bytes,"name,note,amount,formula\r\n\"Ada, \"\"A\"\"\",\"one\ntwo\",12,' =1+1");
assert.equal(queryExport([{name:'Ada',amount:12}],'tsv').bytes,'name\tamount\r\nAda\t12');
const book=queryExport([{name:'\u0001<&',formula:'\t@SUM(A1)',amount:12}],'xlsx');
assert(book.bytes instanceof Uint8Array);
assert.deepEqual([...book.bytes.slice(0,4)],[0x50,0x4b,0x03,0x04]);
const decoder=new TextDecoder(),u16=(bytes,at)=>bytes[at]|bytes[at+1]<<8,u32=(bytes,at)=>(bytes[at]|bytes[at+1]<<8|bytes[at+2]<<16|bytes[at+3]<<24)>>>0;
function entries(bytes){
 const out=new Map();let offset=0;
 while(u32(bytes,offset)===0x04034b50){const size=u32(bytes,offset+18),nameLength=u16(bytes,offset+26),extraLength=u16(bytes,offset+28),name=decoder.decode(bytes.slice(offset+30,offset+30+nameLength)),start=offset+30+nameLength+extraLength;out.set(name,decoder.decode(bytes.slice(start,start+size)));offset=start+size;}
 return out;
}
const files=entries(book.bytes);
assert.deepEqual([...files.keys()],["[Content_Types].xml",'_rels/.rels','xl/workbook.xml','xl/_rels/workbook.xml.rels','xl/worksheets/sheet1.xml']);
assert.match(files.get('_rels/.rels'),/Target="xl\/workbook\.xml"/);
assert.match(files.get('xl/_rels/workbook.xml.rels'),/Target="worksheets\/sheet1\.xml"/);
const sheet=files.get('xl/worksheets/sheet1.xml');
assert.match(sheet,/t="inlineStr"/);
assert.doesNotMatch(sheet,/<f[ >]/);
assert.match(sheet,/�&lt;&amp;/);
assert.match(sheet,/&apos;\t@SUM\(A1\)/);
assert.doesNotMatch(sheet,/\u0001/);
assert.throws(()=>queryExport([{unsafe:{nested:true}}],'xlsx'),/values/);
assert.throws(()=>queryExport({},'csv'),/rows/);
console.log('Query export contract passed: delimited escaping, real XLSX ZIP, formula-safe strings, and invalid-data refusal.');
