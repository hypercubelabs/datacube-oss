import {request,segment} from '../real/api.js';
import {SERIES as t} from '../core/time-series-strings.js';
export const seriesError=e=>[403,404].includes(e?.status)?t.noAccess:[409,412].includes(e?.status)?t.changed:t.failed;
export const timeSeriesApi={
  async query(object,property,body,signal){return (await request(`/v1/objects/${segment(object)}/time-series/${segment(property)}/query`,{method:'POST',body,signal})).body;},
};
let current=null,controller;
const range=()=>({from:new Date(Date.now()-7*86400000).toISOString().slice(0,16),to:new Date(Date.now()+86400000).toISOString().slice(0,16)});
export const seriesView=()=>current;
export function clearSeriesView(){controller?.abort();current=null;}
export function beginSeriesView(type,record,signal){
  clearSeriesView();if(!type?.timeSeries?.length)return null;
  current={typeId:type.id,objectId:record.id,properties:type.timeSeries,property:type.timeSeries[0].name,...range(),status:'idle',points:[],data:null,error:'',parent:signal};
  return current;
}
export async function querySeriesView({values}={}){
  const view=current;if(!view||view.parent?.aborted)return;
  if(values){controller?.abort();Object.assign(view,values);view.points=[];view.data=null;view.status='idle';}
  const from=Date.parse(view.from+'Z'),to=Date.parse(view.to+'Z');
  if(!Number.isFinite(from)||!Number.isFinite(to)||from>=to){view.error=t.invalidRange;return;}
  if(!view.properties.some(p=>p.name===view.property)){view.error=t.noAccess;return;}
  controller?.abort();const local=controller=new AbortController();
  const abort=()=>local.abort();view.parent?.addEventListener('abort',abort,{once:true});
  view.points=[];view.data=null;
  view.status='loading';view.error='';
  try{
    const data=await timeSeriesApi.query(view.objectId,view.property,{from:new Date(from).toISOString(),to:new Date(to).toISOString(),limit:1000,overview:true},local.signal);
    if(current!==view||local.signal.aborted)return;
    if(!data||!Array.isArray(data.points)||!['never_projected','unassigned','fresh','stale'].includes(data.state))throw Error();
    view.points=data.points;view.data=data;view.status='ready';
  }catch(e){if(current===view&&!local.signal.aborted){view.status='error';view.error=seriesError(e);view.points=[];view.data=null;}}
  finally{view.parent?.removeEventListener('abort',abort);}
}
