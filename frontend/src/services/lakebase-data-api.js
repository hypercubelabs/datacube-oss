// Datacube Database API Data (DAT-248, CMP-05, slice 4): PostgREST style address mount, call example and conversion of lines
// (objects) to the output component format. Pure functions only; API call is in services/lakebase.js.
import {phrase} from '../core/i18n.js';
export const DATA_API_OPS=['eq','neq','lt','lte','gt','gte','like','ilike','is','in'];
export const DATA_API_TRY_LIMIT=10;

const listItem=value=>/^[A-Za-z0-9_ .-]*$/.test(value)&&value!==''?value:`"${String(value).replaceAll('\\','\\\\').replaceAll('"','\\"')}"`;
/** Filter value: in receives list, is gets null/true/false, other text. */
export function filterValue(op,value){
 if(!DATA_API_OPS.includes(op))throw new Error(phrase`Unknown filter operator: ${op}`);
 if(op==='in')return `in.(${[].concat(value).map(item=>listItem(String(item))).join(',')})`;
 if(op==='is'){if(![null,true,false,'null','true','false'].includes(value))throw new Error(phrase('"is" accepts null, true or false.'));return `is.${value}`;}
 return `${op}.${value}`;
}
/** API Path: .../data-api/<schema>/<table>?select=&order=&limit=&offset=&column=op.valor */
export function dataApiPath(projectId,schema,table,{select=[],order=[],limit,offset,filters=[]}={}){
 const params=[];
 if(select.length)params.push(['select',select.map(listItem).join(',')]);
 if(order.length)params.push(['order',order.map(o=>`${listItem(o.column)}.${o.direction==='desc'?'desc':'asc'}`).join(',')]);
 if(limit!==undefined)params.push(['limit',String(Math.max(1,Math.min(1000,Math.trunc(Number(limit))||100)))]);
 if(offset)params.push(['offset',String(Math.max(0,Math.trunc(Number(offset))||0))]);
 for(const f of filters)params.push([f.column,filterValue(f.op,f.value)]);
 const query=params.map(([k,v])=>`${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
 return `/v1/lakebase/projects/${encodeURIComponent(projectId)}/data-api/${encodeURIComponent(schema)}/${encodeURIComponent(table)}${query?`?${query}`:''}`;
}
/** Base address of the project, without schema (the schema and table enter the end, as in the reference). */
export const dataApiBase=(origin,projectId)=>`${origin}/v1/lakebase/projects/${encodeURIComponent(projectId)}/data-api`;
/** Example of phone call with fake token: never a real token. */
export function dataApiExample(origin,projectId,schema='public',table='my_table'){
 return `curl -H "Authorization: Bearer <YOUR_API_TOKEN>" \\\n  "${origin}${dataApiPath(projectId,schema,table,{limit:DATA_API_TRY_LIMIT,order:[]})}"`;
}
/** "schema.tabela" or only "table" (public scheme). The name may have point if it comes in quotes. */
export function parseTableRef(text){
 const value=String(text??'').trim();
 if(!value)return null;
 const dot=value.indexOf('.');
 if(dot<0)return {schema:'public',table:value};
 const schema=value.slice(0,dot),table=value.slice(dot+1);
 return schema&&table?{schema,table}:null;
}
/** Lines (objects with text or null values) in resultView format: column, row in list, without types (the API does not send them). */
export function rowsToResult(rows){
 const names=[];
 for(const row of rows)for(const key of Object.keys(row))if(!names.includes(key))names.push(key);
 return {command:'SELECT',rowCount:rows.length,columns:names.map(name=>({name,type:''})),rows:rows.map(row=>names.map(name=>row[name]??null)),truncated:false};
}
