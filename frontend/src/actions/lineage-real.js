import {S} from '../core/store.js';
import {sessionInfo} from '../core/session-info.js';
import {lineageGraph} from '../services/lineage-graph-api.js';
import {render} from '../shell/render.js';
import {G} from '../pages/dx-graph.js';
import {clearLineageDetails} from '../services/lineage-details.js';

export const lineageState={status:'idle',nodes:[],edges:[],truncated:false,error:'',query:'',impact:false};
let controller,generation=0;
const active=()=>['lineage','workflow-lineage'].includes(S.ui.route);
const contextKey=()=>{const i=sessionInfo.get();return JSON.stringify([i.tenantId,i.workspaceId,i.subjectId,i.groups,S.ui.route,location.hash]);};
export function cancelLineage(){controller?.abort();controller=null;++generation;Object.assign(lineageState,{status:'idle',nodes:[],edges:[],truncated:false,error:'',query:'',impact:false});delete G['lineage-real'];delete G['workflow-lineage-real'];clearLineageDetails();}
export async function loadLineage(){
 if(!active())return;
 cancelLineage();const token=generation,key=contextKey(),c=controller=new AbortController();
 lineageState.status='loading';render();
 try{const graph=await lineageGraph(c.signal);if(token!==generation||c.signal.aborted||!active()||contextKey()!==key)return;Object.assign(lineageState,graph,{status:'ready'});}
 catch(error){if(token!==generation||c.signal.aborted||!active()||contextKey()!==key)return;lineageState.status='error';lineageState.error=error.message;}
 if(token===generation&&active())render();
}
export const LGRA={lineageRefresh:loadLineage,lineageImpact(){lineageState.impact=!lineageState.impact;render();}};
export const LGRI={lineageQuery(el){lineageState.query=el.value;render();}};
window.addEventListener('focus',()=>{if(active())void loadLineage();});
window.addEventListener('datacube-session-expired',cancelLineage);
window.addEventListener('pagehide',cancelLineage);
