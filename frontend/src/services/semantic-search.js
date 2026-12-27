import {request,segment} from '../real/api.js';
import {ontologyApi} from './ontology-api.js';
const pending=new Map();
async function post(path,body,{signal,etag}={}){const fingerprint=JSON.stringify([path,body,etag]);if(!pending.has(fingerprint))pending.set(fingerprint,crypto.randomUUID());const result=await request(path,{method:'POST',body,key:pending.get(fingerprint),etag,signal});pending.delete(fingerprint);return result.body;}
export const semanticApi={
 indexes:(signal,cursor)=>request(`/v1/semantic-indexes?limit=100${cursor?'&cursor='+encodeURIComponent(cursor):''}`,{signal}).then(r=>r.body),
 create:(body,signal)=>post('/v1/semantic-indexes',body,{signal}),
 rebuild:(index,signal)=>post(`/v1/semantic-indexes/${segment(index.ref.id)}/rebuild`,{},{signal,etag:`"${index.revision}"`}),
 start:(body,signal)=>post('/v1/semantic-searches',body,{signal}),
 get:(search,signal)=>request(`/v1/semantic-searches/${segment(search)}`,{signal}).then(r=>r.body),
 cancel:(search,updatedAt,signal)=>post(`/v1/semantic-searches/${segment(search)}/cancel`,{},{signal,etag:JSON.stringify(updatedAt)}),
 types:(signal,cursor)=>ontologyApi.types({signal,cursor,limit:100}),objects:(type,signal,cursor)=>ontologyApi.objects({type,signal,cursor,limit:100}),
 extractions:(object,property,signal,cursor)=>request(`/v1/objects/${segment(object)}/properties/${segment(property)}/extractions?limit=100${cursor?'&cursor='+encodeURIComponent(cursor):''}`,{signal}).then(r=>r.body),
 document:(doc,signal)=>request(`/v1/tess-documents/${segment(doc)}`,{signal}).then(r=>r.body),
};
export const semanticState={indexes:[],types:[],objects:[],extractions:[],results:[],sources:[],selected:'',query:'',name:'',kind:'type',typeId:'',objectId:'',property:'',docId:'',extractionId:'',properties:[],status:'idle',error:'',searchId:'',searchUpdatedAt:'',document:null,busy:false,createOpen:false};
export function clearSemanticState(){pending.clear();Object.assign(semanticState,{indexes:[],types:[],objects:[],extractions:[],results:[],sources:[],selected:'',query:'',name:'',kind:'type',typeId:'',objectId:'',property:'',docId:'',extractionId:'',properties:[],status:'idle',error:'',searchId:'',searchUpdatedAt:'',document:null,busy:false,createOpen:false});}
