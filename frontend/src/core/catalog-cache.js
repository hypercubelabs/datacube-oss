import {sessionInfo} from './session-info.js';
let epoch=0;
if(typeof window!=='undefined')window.addEventListener('datacube-session-expired',()=>{epoch++;});
export const catalogScope=()=>{const p=sessionInfo.get();return JSON.stringify([epoch,p.tenantId,p.workspaceId,p.subjectId,p.groups?.slice().sort()]);};
/** Metadata never cross an identity exchange. An asynchronous charge guard your scope before the await. */
export function catalogCache(){
 let scope=catalogScope(),map=new Map();
 const current=()=>{const next=catalogScope();if(scope!==next){scope=next;map.clear();}return map;};
 return {get:key=>current().get(key),set:(key,value)=>current().set(key,value),has:key=>current().has(key),delete:key=>current().delete(key),keys:()=>current().keys(),values:()=>current().values(),clear:()=>current().clear()};
}
