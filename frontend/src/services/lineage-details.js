// DAT-240: real contents of the tabs under the Data Lineage graph, read from the owner of each item when the tab opens.
// Preview and history come from the Catalog, the build timeline from the dataset history (or the job runs) and the code from the saved query.
// Answers live only in this module while the page is open; leaving the lineage clears them (actions/lineage-real.js).
import {render} from '../shell/render.js';
import {catalogApi} from './catalog-api.js';
import {jobsApi} from './jobs-api.js';
import {dashboardsApi} from './dashboards-api.js';

const cache=new Map();
let generation=0;
export function clearLineageDetails(){cache.clear();generation++;}
/** Drops one answer so the next render reads it again (the "Retry" of a tab that failed). */
export function forgetDetail(tab,id){cache.delete(`${tab}:${id}`);}

/** Tabs that have real data for the node, in the order of the reference. */
export function tabsFor(n){
 const tabs=['overview'];
 if(n.kind==='dataset'&&n.table)tabs.push('preview');
 if(n.kind==='dataset')tabs.push('history');
 if(n.kind==='query')tabs.push('code');
 if(n.kind==='dataset'||n.kind==='job')tabs.push('builds');
 if(n.kind==='dataset')tabs.push('health');
 return tabs;
}

const LOADERS={
 preview:n=>catalogApi.sample({id:`${n.table.catalog}.${n.table.schema}.${n.table.table}`,columns:n.cols.map(name=>({name}))},{limit:10}).then(r=>r.rows),
 history:n=>catalogApi.history(n.raw,{limit:20}).then(r=>r.items),
 builds:n=>n.kind==='job'?jobsApi.runs(n.raw):catalogApi.history(n.raw,{limit:20}).then(r=>r.items.filter(x=>x.producerRun)),
 code:n=>dashboardsApi.querySql(n.raw),
};

/** {status:'loading'|'ready'|'error', value, error} for the tab of the node; starts the read on first use. */
export function detail(n,tab){
 const load=LOADERS[tab];if(!load)return {status:'ready',value:null};
 const key=`${tab}:${n.id}`;
 if(!cache.has(key)){
  const entry={status:'loading',value:null,error:''},token=generation;cache.set(key,entry);
  load(n).then(value=>{entry.status='ready';entry.value=value;},error=>{entry.status='error';entry.error=error?.message||String(error);})
   .finally(()=>{if(token===generation)render();});
 }
 return cache.get(key);
}
