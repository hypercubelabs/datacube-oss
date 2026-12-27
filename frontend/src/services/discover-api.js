// Discover on the server (DAT-248, GOV-01 to GOV-07). Domains, the published sections and the pages come from Manage Discover
// (/v1/discover/domains, /settings, /pages); the featured assets and the domain counts from GET /v1/discover; search from
// GET /v1/search, the same index and rules as the global search. Only what the person may read comes back.
import {DISCOVER_TEXT} from '../core/discover-strings.js';
import {request,change,segment} from '../real/api.js';
import {intlLocale} from '../core/i18n.js';
import {sessionInfo} from '../core/session-info.js';
import {searchParams,rowOf,supportedType} from './search-api.js';

const reads=new WeakMap();
async function read(signal){if(!signal)return (await request('/v1/discover')).body;if(!reads.has(signal))reads.set(signal,request('/v1/discover',{signal}).then(v=>v.body));return reads.get(signal);}
// Discover type labels and the types the search index has: the label of the global search (search-api TYPES) or, for App, the
// server kind. Types the Datacube does not index have no entry and find nothing.
export const DISCOVER_TYPES={Tables:'Table',Notebooks:'Notebook',Jobs:'Job',Dashboards:'Dashboard',Alerts:'Alert',Apps:'hosted_app',Files:'File',Folders:'Folder','Git folders':'Git folder',Functions:'Function','Metric views':'Metric view','Migration Projects':'Migration Project',Models:'Model','Tess Agents':'Tess Agent',Pipelines:'Pipeline',Queries:'Query','Visual data prep':'Visual data prep',Volumes:'Volume'};
export const supportsDiscoverType=type=>type==='Pages'||Object.hasOwn(DISCOVER_TYPES,type);
/** Parameters of searchParams for the chosen Discover types: {types: search labels, kinds: server kinds}. */
export function discoverKinds(types){
 const picked=[...new Set(types.filter(type=>Object.hasOwn(DISCOVER_TYPES,type)).map(type=>DISCOVER_TYPES[type]))];
 return {types:picked.filter(v=>supportedType(v)),kinds:picked.filter(v=>!supportedType(v))};
}
const contactRef=c=>({kind:c.kind,id:c.id});
const domainOf=(d,counts)=>({...d,tag:d.tagKey,source:'existing',exists:true,derived:false,published:true,suggested:false,readOnly:!d.canEdit,assetCount:counts?.get(d.id)??0});
const asset=a=>({...a,source:'catalog',readOnly:true,updatedLabel:new Date(a.updatedAt).toLocaleDateString(intlLocale())});
const counts=overview=>new Map((overview.domains||[]).map(d=>[d.id,d.assetCount]));
const page=p=>({id:'page:'+p.id,pageId:p.id,name:p.title,type:'Page',draft:p.state==='DRAFT',namespace:p.subtitle||'',description:p.content,updatedLabel:new Date(p.updatedAt).toLocaleDateString(intlLocale()),href:'#/discover?view=page&id='+encodeURIComponent(p.id)});
const searchCard=item=>{const row=rowOf(item);return {id:row.id,name:row.name,type:row.type,namespace:row.path,description:row.description===row.type?'':row.description,updatedLabel:row.modified?new Date(row.modified).toLocaleDateString(intlLocale()):'',href:row.href,resolve:row.resolve,...(row.workspaceId&&row.workspaceId!==sessionInfo.get().workspaceId?{origin:row.workspaceId.length>12?row.workspaceId.slice(0,8):row.workspaceId}:{})};};
export function domainBody(draft){
 return {name:String(draft.name||'').trim(),source:draft.source==='existing'?'existing':'new',subtitle:String(draft.subtitle||''),description:String(draft.description||''),descriptionDoc:draft.descriptionDoc??null,icon:String(draft.icon||''),color:String(draft.color||''),technicalContacts:(draft.technicalContacts||[]).map(contactRef),businessContacts:(draft.businessContacts||[]).map(contactRef)};
}
export function pageBody(draft){return {title:String(draft.title||'').trim(),subtitle:String(draft.subtitle||''),content:String(draft.content||''),contentDoc:draft.contentDoc??null,domainId:draft.domainId||null,...(draft.state?{state:draft.state}:{})};}
let settingsRevision=0;
export const discoverApi={
 async listDomains({includeDeleted=false,signal}={}){const [list,overview]=await Promise.all([request('/v1/discover/domains'+(includeDeleted?'?includeDeleted=true':''),{signal}),read(signal)]);const n=counts(overview);return list.body.items.map(d=>domainOf(d,n));},
 async canManage({signal}={}){return !!(await request('/v1/discover/domains',{signal})).body.canManage;},
 async listLocations({signal}={}){return [...new Set((await read(signal)).assets.map(v=>v.namespace))].sort();},
 async listTags({signal}={}){return [...new Set((await read(signal)).assets.flatMap(v=>v.tags))];},
 async getSettings({signal}={}){const result=await request('/v1/discover/settings',{signal});settingsRevision=result.body.revision;return {...result.body,bannerDismissed:true,recommendationDismissals:[],section:'published'};},
 /** Save draft keeps the published page; Publish publishes the draft. */
 async saveSettings({draftSections,publish=false}){const body={draftSections:draftSections.map(s=>({id:s.id,hidden:!!s.hidden})),publish:!!publish},result=await change('/v1/discover/settings',{method:'PUT',body,etag:`"${settingsRevision}"`});settingsRevision=result.body.revision;return {...result.body,bannerDismissed:true,recommendationDismissals:[],section:'published'};},
 async listSuggestedAssets({signal}={}){return (await read(signal)).assets.slice(0,8).map(asset);},
 /** Search across the index: Discover types, domain, owner, status and location map to the parameters of GET /v1/search. */
 async search({query='',scope='current',types=[],domain='',owned=false,certified=false,deprecated=false,locationLabel='',domains=[],signal}={}){
  if(!['current','all'].includes(scope))throw Error(DISCOVER_TEXT.scope);
  const list=[...(types instanceof Set?types:types)],wantPages=list.includes('Pages'),others=list.filter(t=>t!=='Pages'),wanted=discoverKinds(others);
  const domainName=domain?(domains.find(d=>d.id===domain)?.name||''):'';
  const assets=[];
  if(!others.length&&!wantPages||wanted.types.length||wanted.kinds.length){
   const states=certified&&deprecated?['certified','deprecated']:[certified?'certified':deprecated?'deprecated':''];
   for(const certification of states){
    const params=searchParams({scope,query,types:wanted.types,kinds:wanted.kinds,owner:owned?sessionInfo.get().subjectId:'',certification,domain:domainName,location:locationLabel,limit:50});
    const body=(await request('/v1/search?'+params,{signal})).body;
    for(const item of body.items||[]){const card=searchCard(item),key=`${item.resource.workspaceId||''}|${card.id}`;if(!assets.some(a=>a.key===key))assets.push({...card,key});}
   }
  }
  // Pages: the Discover knowledge pages (title, subtitle and text), in the chosen domain.
  if(wantPages&&!owned&&!certified&&!deprecated&&!locationLabel){const params=new URLSearchParams();if(query.trim())params.set('q',query.trim().slice(0,256));if(domain)params.set('domain',domain);assets.push(...(await request('/v1/discover/pages'+(params.size?'?'+params:''),{signal})).body.items.map(page));}
  return {assets,total:assets.length};
 },
 async getDomain(id,{signal}={}){try{const [result,overview]=await Promise.all([request('/v1/discover/domains/'+segment(id),{signal}),read(signal)]);return domainOf(result.body,counts(overview));}catch(error){if(error.status===404)return null;throw error;}},
 async listDomainAssets(id,{signal}={}){return (await read(signal)).assets.filter(v=>v.domains.includes(id)).map(asset);},
 async saveDomain(draft,{id}={}){const body=domainBody(draft);const result=id?await change('/v1/discover/domains/'+segment(id),{method:'PUT',body,etag:`"${draft.revision}"`}):await change('/v1/discover/domains',{body});return domainOf(result.body);},
 async trashDomain(domain){return domainOf((await change('/v1/discover/domains/'+segment(domain.id)+'/trash',{etag:`"${domain.revision}"`})).body);},
 async restoreDomain(domain){return domainOf((await change('/v1/discover/domains/'+segment(domain.id)+'/restore',{etag:`"${domain.revision}"`})).body);},
 async listPages({signal}={}){return (await request('/v1/discover/pages',{signal})).body.items.map(page);},
 async getPage(id,{signal}={}){try{return (await request('/v1/discover/pages/'+segment(id),{signal})).body;}catch(error){if(error.status===404)return null;throw error;}},
 async savePage(draft,{id}={}){const body=pageBody(draft);return (id?await change('/v1/discover/pages/'+segment(id),{method:'PUT',body,etag:`"${draft.revision}"`}):await change('/v1/discover/pages',{body})).body;},
 /** Publish makes the page visible to the workspace; Unpublish takes it back to a draft only its owner and Manage Discover holders see. */
 async setPageState(p,publish){return (await change('/v1/discover/pages/'+segment(p.id)+(publish?'/publish':'/unpublish'),{etag:`"${p.revision}"`})).body;},
 async trashPage(p){return (await change('/v1/discover/pages/'+segment(p.id)+'/trash',{etag:`"${p.revision}"`})).body;},
 /** Existing governed tags for the Existing tag source of a domain. */
 async governedTags({signal}={}){return ((await request('/v1/governed-tags?type=all',{signal})).body.items||[]).map(t=>t.key);},
 async principals(q='',{signal}={}){const text=String(q).trim().slice(0,256);return ((await request('/v1/principals'+(text?'?q='+encodeURIComponent(text):''),{signal})).body.items||[]).map(p=>({kind:p.kind,id:p.id,displayName:p.displayName||p.id}));},
};
