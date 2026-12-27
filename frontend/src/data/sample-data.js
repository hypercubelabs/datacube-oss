import {schemas} from './schemas.js';
// UI fixtures generated locally; these are not records exported from the reference product.
export function sampleRows(name,count=12){const columns=schemas[name]?.columns||[['id','bigint'],['name','string']];return Array.from({length:count},(_,i)=>Object.fromEntries(columns.map(([column,type])=>[column,/date|timestamp/.test(type)?`2026-10-${String(i+1).padStart(2,'0')}`:/int|double|decimal|float/.test(type)?i+1:/boolean/.test(type)?i%2===0:column.toLowerCase().includes('name')?`Sample ${i+1}`:`${column}_${i+1}`])));}
