// What runs queries in this installation, for the Catalog, ingestion and SQL Editor toolbars. Name and state are the ones of the
// real compute pool (GET /v1/compute-pools), the same the SQL warehouses screen shows; /readyz only tells when the server is down.
import {phrase} from '../core/i18n.js';
import {computePools, poolStatus} from './compute-pools-api.js';
let state='unknown',checked=0;
const FALLBACK=phrase('SQL warehouse');
const current=()=>{const all=computePools.cachedList();return all.find(p=>p.status==='Running')||all[0]||null;};
// Ready is never said without a pool: an answering server does not mean a running warehouse.
const stateOf=()=>state==='unavailable'?phrase('Unavailable'):current()?.status||(computePools.loaded()?phrase('Unavailable'):phrase('Checking'));
export const computeInfo={
 label:()=>current()?.name||FALLBACK,
 state:stateOf,
 pools:()=>computePools.cachedList(),
 current:()=>current(),
 title:()=>phrase`${computeInfo.label()}, ${stateOf().toLowerCase()}. Switching compute is not available in this installation yet`,
 // Resolves true when something shown changed. Probed at most every 30 s.
 async refresh(force){
  if(!force&&Date.now()-checked<30000)return false;checked=Date.now();const before=state+'|'+computeInfo.label()+'|'+computePools.cachedList().map(p=>p.id+p.status).join();
  try{const response=await fetch('/readyz',{cache:'no-store',credentials:'same-origin',signal:AbortSignal.timeout(5000)});state=response.ok?'ready':'unavailable';}
  catch{state='unknown';}
  try{await computePools.list({signal:AbortSignal.timeout(8000)});}catch{/* the toolbar keeps the engine label */}
  return before!==state+'|'+computeInfo.label()+'|'+computePools.cachedList().map(p=>p.id+p.status).join();
 },
};
export {poolStatus};
