import {request,segment} from '../real/api.js';
import {objectView} from './object-view-state.js';
import {MEDIA as t} from '../core/media-extraction-strings.js';

const base=(view,property)=>`/v1/objects/${segment(view.record.id)}/properties/${segment(property)}/extractions`;
export function mediaState(property){
  const view=objectView();if(!view)return null;
  view.extractions??=new Map();
  if(!view.extractions.has(property))view.extractions.set(property,{busy:false,error:'',job:null,items:[],cursor:null,loaded:false,q:'',language:'auto',key:null});
  return view.extractions.get(property);
}
const current=view=>objectView()===view&&!view.signal?.aborted;
// Private text lives only in the active object view; every refresh and search reads through the protected API.
export async function readExtraction(property,{more=false}={}){
  const view=objectView(),state=mediaState(property);if(!view||!state||state.busy)return;
  const cursor=more?state.cursor:null;if(more&&!cursor)return;
  state.busy=true;state.error='';if(!more){state.items=[];state.cursor=null;}
  try{
    if(!state.job){const page=(await request(base(view,property)+'?limit=1',{signal:view.signal})).body;state.job=page.items[0]??null;}
    else state.job=(await request(base(view,property)+'/'+segment(state.job.id),{signal:view.signal})).body;
    if(!current(view))return;
    state.loaded=true;
    if(state.job?.state==='succeeded'){
      const query=new URLSearchParams({limit:'50',...(state.q?{q:state.q}:{}),...(cursor?{cursor}:{})});
      const page=(await request(base(view,property)+'/'+segment(state.job.id)+'/segments?'+query,{signal:view.signal})).body;
      if(!current(view))return;state.items=more?[...state.items,...page.items]:page.items;state.cursor=page.nextCursor;
    }else{state.items=[];state.cursor=null;}
  }catch(e){if(current(view)){state.items=[];state.cursor=null;state.job=null;state.loaded=false;state.error=[403,404,409,412].includes(e?.status)?t.unavailable:t.requestFailed;}}
  finally{state.busy=false;}
}
export async function startExtraction(property){
  const view=objectView(),state=mediaState(property),file=view?.record.properties[property];if(!view||!state||state.busy||!file?.digest)return;
  state.busy=true;state.error='';state.items=[];state.cursor=null;
  // Reuse an ambiguous request only while both its input and expected revision are unchanged.
  const body={expectedDigest:file.digest,mode:file.contentType?.startsWith('audio/')?'transcribe':'auto',language:state.language};
  const fingerprint=JSON.stringify([view.record.revision,body]);
  if(!state.key||state.keyFingerprint!==fingerprint){state.key=crypto.randomUUID();state.keyFingerprint=fingerprint;}
  try{
    const result=await request(base(view,property),{method:'POST',key:state.key,etag:`"${view.record.revision}"`,body,signal:view.signal});
    if(!current(view))return;state.job=result.body;state.loaded=true;state.key=null;
  }catch(e){if(current(view)){state.job=null;state.error=[403,404,409,412].includes(e?.status)?t.unavailable:t.requestFailed;}}
  finally{state.busy=false;}
}
