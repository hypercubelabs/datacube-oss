import {sampleRows} from '../data/sample-data.js';
import {schemas} from '../data/schemas.js';
import {store,uid,OWNER} from '../core/store.js';
import {syntheticProjection} from './sql-provenance.js';
const active=new Map();
export const localSqlActivity=()=>Array.from(active.values(),r=>({...r}));
// Deliberately limited local SQL preview. No remote query or compute is invoked.
export async function executeSQL(sql,{name='Query',signal,delayMs=1200,warehouseId,resourceId,source='SQL Editor',rowLimit=1000}={}){
 if(![1000,10000].includes(rowLimit))throw new Error('Choose a supported local row limit');
 const startedAt=new Date().toISOString(),start=performance.now(),id=uid(),meta={...(typeof warehouseId==='string'&&warehouseId?{warehouseId}:{}),...(typeof resourceId==='string'&&resourceId?{resourceId}:{}),source:['Notebook','Dashboard'].includes(source)?source:'SQL Editor',owner:OWNER};
 if(typeof sql!=='string')throw new Error('Enter a SQL query');
 active.set(id,{id,startedAt,...meta});
 const text=sql.trim().replace(/;$/,'');let rows,persisting=false;
 try{
  if(!text)throw new Error('Enter a SQL query');if(!/^select\s/i.test(text))throw new Error('Datacube supports SELECT statements only.');
  if(signal?.aborted)throw new DOMException('Cancelled','AbortError');
  const match=text.match(/^select\s+(.+?)\s+from\s+([\w.]+)(?:\s+limit\s+(\d+))?$/i);
  if(match){const name=match[2].split('.').at(-1);if(!schemas[name])throw new Error(`Unknown table: ${match[2]}`);if(!syntheticProjection(name,match[1]))throw new Error("This SQL projection is unsupported by Datacube.");const requested=Number(match[3]||12);if(rowLimit===10000&&requested>10000)throw new Error('Datacube supports up to 10,000 rows.');rows=sampleRows(name,Math.min(requested,rowLimit));if(/^count\(\*\)$/i.test(match[1]))rows=[{count:rows.length}];else if(match[1]!=='*'){const cols=match[1].split(',').map(s=>s.trim());rows=rows.map(row=>Object.fromEntries(cols.map(col=>{if(!(col in row))throw new Error(`Unknown column: ${col}`);return[col,row[col]];})));}}
  else {const values=text.replace(/^select\s+/i,'').split(',');rows=[Object.fromEntries(values.map((value,i)=>{const m=value.trim().match(/^('([^']*)'|\d+(?:\.\d+)?)(?:\s+as\s+(\w+))?$/i);if(!m)throw new Error('This SQL statement needs the backend. Use SELECT * FROM samples.bakehouse.sales_customers LIMIT 10 to preview.');return[m[3]||`column_${i+1}`,m[2]??Number(m[1])];}))];}
  await new Promise((resolve,reject)=>{const abort=()=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);reject(new DOMException('Cancelled','AbortError'));},timer=setTimeout(()=>{signal?.removeEventListener('abort',abort);resolve();},delayMs);signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();});
  const sampleName=match?.[2].split('.').at(-1),trustedSample=!!match&&syntheticProjection(sampleName,match[1])&&[sampleName,'samples.bakehouse.'+sampleName].includes(match[2]);
  const localPreview=!match||trustedSample?{version:1,kind:trustedSample?'sample':'literal',sourceId:trustedSample?'samples.bakehouse.'+sampleName:null,rowCount:rows.length}:undefined;
  persisting=true;store.update(s=>{if(!Array.isArray(s.queryHistory))throw new Error('Unsupported query history format; existing data was preserved');s.queryHistory.unshift({id,name,sql,startedAt,endedAt:new Date().toISOString(),...meta,status:'Succeeded',duration:Math.round(performance.now()-start),rows:rows.length,local:true,...(localPreview?{localPreview}:{})});});return rows;
 }catch(error){if(!persisting)store.update(s=>{if(!Array.isArray(s.queryHistory))throw new Error('Unsupported query history format; existing data was preserved');s.queryHistory.unshift({id,name,sql,startedAt,...meta,status:error.name==='AbortError'?'Cancelled':'Failed',duration:Math.round(performance.now()-start),error:error.message,local:true});});throw error;}finally{active.delete(id);}
}
