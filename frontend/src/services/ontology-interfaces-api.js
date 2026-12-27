import {request,mutate,pagePath,segment} from '../real/api.js';
import {activeBranch,branchApi} from './ontology-branches-api.js';
import {INTERFACES as t} from '../core/ontology-interface-strings.js';
export const interfaceState={archived:false,status:'idle',items:[],error:'',query:'',selected:null,selectedStatus:'idle',tab:'overview',objects:{status:'idle',items:[],nextCursor:null,error:'',q:'',filterProperty:'',operator:'eq',value:'',order:'',direction:'asc'}};
export const interfaceApi={
  async list({cursor,signal,archived=false}={}){
    const body=(await request(pagePath('/v1/object-interfaces',cursor,100)+(archived?'&archived=true':''),{signal})).body,branch=activeBranch();
    if(!branch||cursor||archived)return body;
    // Inside a branch the drafts of interfaces replace or join the Main ones.
    const detail=await branchApi.get(branch,signal),items=[...body.items];
    for(const c of detail.changes.filter(x=>x.resourceKind==='interface')){
      const view=(await branchApi.resource(branch,'interface',c.resourceId,signal)).view;if(!view)continue;
      const at=items.findIndex(x=>x.ref.id===c.resourceId);if(at>=0)items[at]=view;else items.push(view);
    }
    return {...body,items};
  },
  async get(id,version,signal){return (await request(`/v1/object-interfaces/${segment(id)}${version?`?version=${segment(version)}`:''}`,{signal})).body;},
  async lifecycle(item,archived){if(activeBranch())throw Error(t.mainOnly);return (await mutate(`/v1/object-interfaces/${segment(item.ref.id)}/lifecycle`,{archived,expectedRevision:item.revision,expectedLifecycleRevision:item.lifecycleRevision||1},{etag:`"${item.revision}"`})).body;},
  async create(body){
    if(activeBranch())return (await branchApi.put(activeBranch(),'interface',body.id,body)).view;
    return (await mutate('/v1/object-interfaces',body)).body;},
  async version(id,body,revision){
    if(activeBranch())return (await branchApi.put(activeBranch(),'interface',id,body)).view;
    return (await mutate(`/v1/object-interfaces/${segment(id)}/versions`,body,{etag:`"${revision}"`})).body;},
  async query(id,body,signal){return (await request(`/v1/object-interfaces/${segment(id)}/query`,{method:'POST',body,signal})).body;},
  async links(id,objectId,link,version,{cursor,signal}={}){return (await request(`${pagePath(`/v1/object-interfaces/${segment(id)}/objects/${segment(objectId)}/links/${segment(link)}`,cursor,50)}&version=${segment(version)}`,{signal})).body;},
  async propose(body){return (await mutate('/v1/interface-action-proposals',body)).body;},
};
export const interfaceError=error=>[403,404].includes(error?.status)?t.noAccess:[409,412].includes(error?.status)?error.details?.some(d=>d.field==='dependents')?t.dependents:t.changed:[400,422].includes(error?.status)?error.details?.some(d=>d.field==='id'&&d.reason==='invalid')?t.invalidInterfaceId:t.invalidDefinition:error?.status?error.message||t.notConfirmed:t.notConfirmed;
export async function loadInterfaceList(signal,archived=false){
  interfaceState.status='loading';interfaceState.error='';
  try{const items=[],seen=new Set();let cursor;do{const page=await interfaceApi.list({cursor,signal,archived});if(!Array.isArray(page?.items))throw Error();items.push(...page.items);cursor=page.nextCursor;if(cursor&&seen.has(cursor))throw Error();if(cursor)seen.add(cursor);if(items.length>2000)throw Error();}while(cursor&&!signal?.aborted);
    if(!signal?.aborted){interfaceState.items=items;interfaceState.archived=archived;interfaceState.status='ready';}
  }catch(error){if(!signal?.aborted){interfaceState.status='error';interfaceState.items=[];interfaceState.error=interfaceError(error);}}
}
