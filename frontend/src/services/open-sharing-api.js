// Local OpenSharing, no identity persistence, grants or browser credentials.
import {request,change,segment,pagePath,fetchFile} from '../real/api.js';
export const sharingMetadata=d=>({name:String(d.name||'').trim(),description:String(d.description||'')});
export const sharingDelivery=d=>({state:d.state,assets:d.assets.map(a=>({datasetId:a.datasetId,columns:[...a.columns]})),recipientIds:[...d.recipientIds]});
export const sharingRecipient=(d,target)=>({...sharingMetadata(d),workspaceId:target.workspaceId,subjectId:target.subjectId,subjectKind:target.subjectKind});
export const sharingLifetime=d=>{const value=Number(d.lifetime)*Number(d.unit);return Number.isSafeInteger(value)&&value>=1&&value<=31536000?value:null;};
export const sharingLifetimeDraft=seconds=>{const unit=[86400,3600,60,1].find(v=>seconds%v===0)||1;return {lifetime:String(seconds/unit),unit:String(unit)};};
const query=(path,q)=>q?path+(path.includes('?')?'&':'?')+'q='+encodeURIComponent(q):path;
const root='/v1/open-sharing';
const received=(target,kind)=>root+'/received/'+segment(target.publisherWorkspaceId)+'/'+segment(target.shareId)+'/'+kind+'/'+segment(target.alias);
/** Delta Sharing (JSON) profile file: only the contract fields follow; text out of format returns null. */
export function sharingProfile(text){
 let v;try{v=JSON.parse(String(text||''));}catch{return null;}
 if(!v||typeof v!=='object'||typeof v.endpoint!=='string'||typeof v.bearerToken!=='string'||!v.endpoint.trim()||!v.bearerToken.trim())return null;
 return {shareCredentialsVersion:1,endpoint:v.endpoint.trim(),bearerToken:v.bearerToken.trim(),...(typeof v.expirationTime==='string'&&v.expirationTime?{expirationTime:v.expirationTime}:{})};
}
export const sharingShareKey=share=>JSON.stringify([share.publisherWorkspaceId,share.id]);
export function mergeSharingReceived(items){
 const shares=new Map();
 for(const item of items){const key=sharingShareKey(item.share),old=shares.get(key);if(!old){shares.set(key,{...item,assets:[...(item.assets||[])],notebooks:[...(item.notebooks||[])],volumes:[...(item.volumes||[])],models:[...(item.models||[])]});continue;}
  for(const asset of item.assets||[])if(!old.assets.some(v=>v.dataset.workspaceId===asset.dataset.workspaceId&&v.dataset.id===asset.dataset.id))old.assets.push(asset);
  for(const notebook of item.notebooks||[])if(!old.notebooks.some(v=>v.alias===notebook.alias))old.notebooks.push(notebook);
  for(const volume of item.volumes||[])if(!old.volumes.some(v=>v.alias===volume.alias))old.volumes.push(volume);
  for(const model of item.models||[])if(!old.models.some(v=>v.alias===model.alias))old.models.push(model);
 }return [...shares.values()];
}
export const openSharingApi={
 catalogs:async(workspaceId,signal)=>{const items=[];let cursor;for(let n=0;n<20;n++){const body=(await request(pagePath('/v1/catalogs',cursor,100),{signal})).body;items.push(...body.items.filter(v=>v.ref.workspaceId===workspaceId));cursor=body.nextCursor;if(!cursor)break;}return items;},
 context:async(q='',signal)=>(await request(query(root+'/context',q),{signal})).body,
 list:async(kind,{q='',cursor,signal}={})=>(await request(query(pagePath(root+'/'+kind,cursor,25),q),{signal})).body,
 received:async({q='',cursor,signal}={})=>{
  const page=async(path,next)=>cursor&&next===null?{items:[],nextCursor:null}:(await request(query(pagePath(path,next||undefined,25),q),{signal})).body;
  const [tables,notebooks,volumes,models]=await Promise.all([page(root+'/received',cursor?.tables),page(root+'/notebooks/received',cursor?.notebooks),page(root+'/volumes/received',cursor?.volumes),page(root+'/models/received',cursor?.models)]);
  const items=mergeSharingReceived([...tables.items,...notebooks.items.map(v=>({share:v.share,assets:[],notebooks:[v]})),...volumes.items.map(v=>({share:v.share,assets:[],volumes:[v]})),...models.items.map(v=>({share:v.share,assets:[],models:[v]}))]);
  return {items,nextCursor:tables.nextCursor||notebooks.nextCursor||volumes.nextCursor||models.nextCursor?{tables:tables.nextCursor,notebooks:notebooks.nextCursor,volumes:volumes.nextCursor,models:models.nextCursor}:null};
 },
 notebooks:async(id,signal)=>(await request(root+'/shares/'+segment(id)+'/notebooks',{signal})).body,
 notebook:async(id,signal)=>(await request('/v1/notebooks/'+segment(id),{signal})).body,
 attachNotebook:async(id,body,revision)=>(await change(root+'/shares/'+segment(id)+'/notebooks',{body,etag:`"${revision}"`})).body,
 removeNotebook:async(id,alias,revision)=>(await change(root+'/shares/'+segment(id)+'/notebooks/'+segment(alias),{method:'DELETE',etag:`"${revision}"`})).body,
 previewNotebook:async(target,signal)=>(await request(root+'/received/'+segment(target.publisherWorkspaceId)+'/'+segment(target.shareId)+'/notebooks/'+segment(target.alias),{signal})).body,
 cloneNotebook:async(target,body)=>(await change(root+'/received/'+segment(target.publisherWorkspaceId)+'/'+segment(target.shareId)+'/notebooks/'+segment(target.alias)+'/clones',{body})).body,
 // CAT-07: Volumes and templates in share. The local recipient reads entradas/arquivos and versions/artefacts by the server itself (session), never by storage URL.
 volumes:async(id,signal)=>(await request(root+'/shares/'+segment(id)+'/volumes',{signal})).body,
 attachVolume:async(id,body,revision)=>(await change(root+'/shares/'+segment(id)+'/volumes',{body,etag:`"${revision}"`})).body,
 removeVolume:async(id,alias,revision)=>(await change(root+'/shares/'+segment(id)+'/volumes/'+segment(alias),{method:'DELETE',etag:`"${revision}"`})).body,
 models:async(id,signal)=>(await request(root+'/shares/'+segment(id)+'/models',{signal})).body,
 attachModel:async(id,body,revision)=>(await change(root+'/shares/'+segment(id)+'/models',{body,etag:`"${revision}"`})).body,
 removeModel:async(id,alias,revision)=>(await change(root+'/shares/'+segment(id)+'/models/'+segment(alias),{method:'DELETE',etag:`"${revision}"`})).body,
 volumeEntries:async(target,path,cursor,signal)=>{const params=new URLSearchParams({limit:'100'});if(path)params.set('path',path);if(cursor)params.set('cursor',cursor);return (await request(received(target,'volumes')+'/entries?'+params,{signal})).body;},
 volumeFile:(target,path,signal)=>fetchFile(received(target,'volumes')+'/files?path='+encodeURIComponent(path),{signal}),
 sharedModel:async(target,signal)=>(await request(received(target,'models'),{signal})).body,
 modelArtifact:(target,version,signal)=>fetchFile(received(target,'models')+'/versions/'+encodeURIComponent(String(version))+'/artifact',{signal}),
 get:async(kind,id,signal)=>(await request(root+'/'+kind+'/'+segment(id),{signal})).body,
 save:async(kind,id,draft,revision)=>{const path=root+'/'+kind+(id?'/'+segment(id):'');return (await change(path,{method:id?'PUT':'POST',body:sharingMetadata(draft),...(id?{etag:`"${revision}"`}:{})})).body;},
 // Delete share or recipient (CAS): 204 no body; the server cuts all access derived from the commit.
 remove:async(kind,id,revision)=>{await change(root+'/'+kind+'/'+segment(id),{method:'DELETE',etag:`"${revision}"`});},
 delivery:async(id,signal)=>(await request(root+'/shares/'+segment(id)+'/delivery',{signal})).body,
 saveDelivery:async(id,draft,revision)=>(await change(root+'/shares/'+segment(id)+'/delivery',{method:'PUT',body:sharingDelivery(draft),etag:`"${revision}"`})).body,
 recipient:async(draft,target,id,revision)=>(await change(root+'/recipients'+(id?'/'+segment(id):''),{method:id?'PUT':'POST',body:sharingRecipient(draft,target),...(id?{etag:`"${revision}"`}:{})})).body,
 openRecipient:async draft=>(await change(root+'/recipients/open',{body:{...sharingMetadata(draft),...(draft.customLifetime?{tokenLifetimeSeconds:sharingLifetime(draft)}:{}),...(String(draft.email||'').trim()?{email:String(draft.email).trim()}:{})}})).body,
 activation:async id=>(await request(root+'/recipients/'+segment(id)+'/activation')).body,
 // Federation OIDC: Emissioner, JWKS (optional) and subject; the audience comes from the server and there is never Datacube token bearer.
 oidcRecipient:async draft=>(await change(root+'/recipients/oidc',{body:{...sharingMetadata(draft),issuer:String(draft.issuer||'').trim(),subject:String(draft.subject||'').trim(),...(String(draft.jwksUri||'').trim()?{jwksUri:String(draft.jwksUri).trim()}:{}),...(String(draft.subjectClaim||'').trim()&&String(draft.subjectClaim).trim()!=='sub'?{subjectClaim:String(draft.subjectClaim).trim()}:{})}})).body,
 oidcPolicy:async id=>(await request(root+'/recipients/'+segment(id)+'/oidc-policy')).body,
 access:async(id,action,revision,draft)=>(await change(root+'/recipients/'+segment(id)+'/'+action,{body:action==='rotate'&&draft?.customLifetime?{tokenLifetimeSeconds:sharingLifetime(draft)}:{},etag:`"${revision}"`})).body,
 // CON-06 (consumer): provider imported by profile file; token goes in import body and never returns.
 providers:async({q='',cursor,signal}={})=>(await request(query(pagePath(root+'/providers',cursor,25),q),{signal})).body,
 provider:async(id,signal)=>(await request(root+'/providers/'+segment(id),{signal})).body,
 importProvider:async(draft,profile)=>(await change(root+'/providers',{body:{...sharingMetadata(draft),profile}})).body,
 replaceProfile:async(id,profile,revision)=>(await change(root+'/providers/'+segment(id)+'/profile',{method:'PUT',body:{profile},etag:`"${revision}"`})).body,
 removeProvider:async(id,revision)=>(await change(root+'/providers/'+segment(id),{method:'DELETE',etag:`"${revision}"`})).body,
 providerShares:async(id,signal)=>(await request(root+'/providers/'+segment(id)+'/shares',{signal})).body.items,
 providerTables:async(id,share,signal)=>{const schemas=(await request(root+'/providers/'+segment(id)+'/shares/'+segment(share)+'/schemas',{signal})).body.items.slice(0,20);const tables=[];for(const schema of schemas)tables.push(...(await request(root+'/providers/'+segment(id)+'/shares/'+segment(share)+'/schemas/'+segment(schema.name)+'/tables',{signal})).body.items);return tables;},
 createCatalog:async(id,body)=>(await change(root+'/providers/'+segment(id)+'/catalogs',{body})).body,
 sharedTable:async(catalog,schema,table,signal)=>(await request(root+'/catalogs/'+segment(catalog)+'/tables/'+segment(schema)+'/'+segment(table),{signal})).body,
 metastore:async()=>(await request('/v1/metastore')).body,
 settings:async(item,body)=>(await change('/v1/metastore',{method:'PATCH',body,etag:`"${item.revision}"`})).body,
};
