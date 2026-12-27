// Serverless tab: the pools that run notebooks, jobs and pipelines (every pool that is not a SQL warehouse), by the same service as the
// other compute screens, after the two default objects of the workspace (who may run when nothing was chosen; they cannot be renamed,
// deleted or resized). The id is the pool's, so Edit permissions and Copy computer ID act on the pool itself. No fixtures.
import {computePools} from './compute-pools-api.js';
const pageNumber=value=>Math.max(1,Math.floor(Number(value)||1));
const pageSize=value=>Math.max(1,Math.floor(Number(value)||20));
const DEFAULTS=[
 {id:'default-interactive-compute',name:'Default Interactive Compute',type:'Interactive',creator:null},
 {id:'default-automated-compute',name:'Default Automated Compute',type:'Automated',creator:null},
];
export async function listServerless({page=1,size=20,signal}={}){
 const rows=[...DEFAULTS,...(await computePools.listServerless({signal})).map(p=>({id:p.id,name:p.name,type:p.type,creator:p.creator}))];signal?.throwIfAborted?.();
 const current=pageNumber(page),limit=pageSize(size),start=(current-1)*limit;
 return {items:rows.slice(start,start+limit),page:current,size:limit,total:rows.length,previous:current>1,next:start+limit<rows.length};
}
export const compute={listServerless};
