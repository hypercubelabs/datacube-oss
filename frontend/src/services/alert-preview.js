import {phrase} from '../core/i18n.js';
import {genieSources} from './genie-sources.js';
const literal=s=>{const m=s.trim().match(/^(?:'([^']*)'|(-?\d+(?:\.\d+)?)|(null))(?:\s+as\s+(\w+))?$/i);if(!m)throw Error(phrase('This SQL statement requires a backend. Local preview supports SELECT literals and retained synthetic sample tables.'));return {name:m[4],value:m[3]?null:m[1]??Number(m[2])};};
export function alertSource(data,sql){
 if(typeof sql!=='string'||sql.length>100000)throw Error(phrase('Enter a valid alert query.'));
 const text=sql.trim().replace(/;$/,'');if(!/^select\s/i.test(text)||/[;]|--|\/\*|:[a-z_]|\{\{/i.test(text))throw Error(phrase('Local alerts support one SELECT without parameters.'));
 const m=text.match(/^select\s+(.+?)\s+from\s+([\w.`]+)(?:\s+limit\s+(\d+))?$/i);
 if(!m){if(/\bfrom\b/i.test(text))throw Error(phrase('This query requires a backend.'));return {text,expression:text.replace(/^select\s+/i,''),source:null};}
 const id=m[2].replaceAll('`','');if(!/^samples\.bakehouse\.\w+$/.test(id))throw Error('Only retained synthetic samples.bakehouse tables are supported by local alerts.');
 // A persisted record with a UUID may still override this fixture by fullName.
 const records=v=>Array.isArray(v)?v:v&&typeof v==='object'?Object.values(v):[];
 const overrides=[...records(data.tables),...records(data.resourceTables),...records(data.resources).filter(r=>['Table','View','Metric view'].includes(r?.type))];
 if(overrides.some(r=>r&&[r.id,r.fullName,[r.catalog,r.schema,r.name].filter(Boolean).join('.')].includes(id)))throw Error('Only retained synthetic sample data can be evaluated; a persisted source overrides this fixture.');
 const source=genieSources.get(data,id);if(!source.synthetic)throw Error('Only retained synthetic sample data can be evaluated.');return {text,expression:m[1],source:id,limit:m[3]?Math.min(Number(m[3]),12):12};
}
export function alertQueryPreview(data,sql){
 const p=alertSource(data,sql);let rows,columns;
 if(!p.source){const values=p.expression.split(',').map(literal);rows=[Object.fromEntries(values.map((v,i)=>[v.name||'column_'+(i+1),v.value]))];}
 else {const source=genieSources.preview(data,p.source);if(!source.synthetic)throw Error('Only retained synthetic sample data can be evaluated.');columns=source.columns;rows=source.rows.slice(0,p.limit);const aggregate=p.expression.match(/^(count|sum|avg|min|max)\((\*|\w+)\)(?:\s+as\s+(\w+))?$/i);if(aggregate){const fn=aggregate[1].toLowerCase(),col=aggregate[2],values=rows.map(row=>row[col]);if(col!=='*'&&!columns.includes(col)||col==='*'&&fn!=='count')throw Error('Unknown synthetic sample column: '+col);if(fn!=='count'&&values.some(v=>typeof v!=='number'||!Number.isFinite(v)))throw Error(phrase('Choose a numeric column for this aggregation.'));const value=fn==='count'?(col==='*'?rows.length:values.filter(v=>v!==null).length):!values.length?null:fn==='sum'?values.reduce((a,b)=>a+b,0):fn==='avg'?values.reduce((a,b)=>a+b,0)/values.length:Math[fn](...values);columns=[aggregate[3]||fn];rows=[{[columns[0]]:value}];}else if(p.expression!=='*'){const cols=p.expression.split(',').map(x=>x.trim());if(cols.some(col=>!columns.includes(col)))throw Error('Unknown synthetic sample column.');columns=cols;rows=rows.map(row=>Object.fromEntries(cols.map(col=>[col,row[col]])));}}
 return {rows,columns:columns||Object.keys(rows[0]||{}),source:p.source,synthetic:true,note:'Synthetic preview, at most 12 source rows. Counts and aggregates describe this preview only.'};
}
