import {request,change,segment,pagePath} from '../real/api.js';
import {partnerConnectApi,partnerGroups} from './partner-connect-api.js';
import {sessionInfo} from '../core/session-info.js';
import {intlLocale,t} from '../core/i18n.js';

const root='/v1/marketplace';
export const marketplaceScope=()=>{const s=sessionInfo.get();return JSON.stringify([s.tenantId,s.workspaceId,s.subjectId,s.groups]);};
// When the server writes the reason for refusal, the screen shows this motive instead of the generic phrase of the status.
const explained=error=>{if([403,409,422].includes(error?.status)&&error.serverMessage?.trim())error.message=error.serverMessage;throw error;};
export async function marketplaceRead(path,{signal}={}){const scope=marketplaceScope(),result=await request(path,{signal}).catch(explained);if(scope!==marketplaceScope())throw Error(t('marketplace.unavailable'));return result.body;}
export async function marketplaceWrite(path,options){const scope=marketplaceScope(),result=await change(path,options).catch(explained);if(scope!==marketplaceScope())throw Error(t('marketplace.unavailable'));return result.body;}
const url=(kind,{cursor,limit=100,manage=false,signal,...filters}={})=>{let path=pagePath(root+'/'+kind,cursor,limit)+'&manage='+manage;for(const[name,value]of Object.entries(filters))for(const item of Array.isArray(value)?value:[value])if(item!==undefined&&item!==null&&item!=='')path+='&'+encodeURIComponent(name)+'='+encodeURIComponent(item);return path;};
const adapt=row=>({...row,provider:row.providerName,product:t('marketplace.tables'),categories:[row.category],free:row.access==='instant',visibility:'Private',glyphKey:'sidebar-tables',detail:{access:row.access,categories:[row.category],visibility:'Private',pricing:row.access==='instant'?t('marketplace.free'):t('marketplace.byRequest'),terms:row.terms,licenseUrl:row.licenseUrl,datasets:row.dataAssets,suggestedCatalog:row.source.catalog,lastUpdatedLabel:new Date(row.updatedAt).toLocaleDateString(intlLocale()),sections:[{paragraphs:[row.description]}]}});
export const marketplace={
 providerPage(options={}){return marketplaceRead(url('providers',options),options);},
 listingPage(options={}){return marketplaceRead(url('listings',options),options);},
 getRaw(id,{signal,manage=false}={}){return marketplaceRead(root+'/listings/'+segment(id)+'?manage='+manage,{signal});},
 async get(id,{signal}={}){const row=await this.getRaw(id,{signal}),provider=await marketplaceRead(root+'/providers/'+segment(row.providerId),{signal});const item=adapt(row);return {...item,detail:{...item.detail,provider}};},
 async provider(id,{signal,cursor}={}){const [provider,page]=await Promise.all([marketplaceRead(root+'/providers/'+segment(id),{signal}),this.listingPage({providerId:id,signal,cursor})]);return {...provider,items:page.items.map(adapt),nextCursor:page.nextCursor};},
 async providers(options={}){const page=await this.providerPage(options);return Object.assign(page.items,{nextCursor:page.nextCursor});},
 // Partner Connect (DAT-248, CON-16): Partners come from the server with privileges and the connection status of workspace.
 async integrations({signal}={}){const body=await partnerConnectApi.partners(signal);const groups=partnerGroups(body.items||[]);return {groups,categories:groups.map(g=>g.title),enabled:body.enabled!==false};},
 async list({query='',products=[],categories=[],providerFilters=[],modelTasks=[],free=false,commitDrawdown=false,instantOnly=false,sort='Relevance',signal,cursor}={}){
  const unsupported=products.length&&!products.includes(t('marketplace.tables'))||modelTasks.length||commitDrawdown;
  const [page,profiles]=await Promise.all([unsupported?Promise.resolve({items:[],nextCursor:null,total:0}):this.listingPage({q:query,categories,providers:providerFilters,access:instantOnly||free?'instant':undefined,sort,signal,cursor}),this.providerPage({signal,limit:20})]);
  const items=page.items.map(adapt),providers=profiles.items;
  return {providers,sections:items.length?[{id:'popular',title:t('marketplace.dataProducts'),items}]:[],results:{products:items,integrations:[]},providerOptions:[...new Set([...providers.map(p=>p.name),...items.map(i=>i.provider)])],productOptions:[t('marketplace.tables')],categoryOptions:[...new Set(items.map(i=>i.category))],nextCursor:page.nextCursor,total:page.total};
 },
 filter(filters={}){return this.list(filters);},
 async options(options={}){const data=await this.list(options);return {products:data.productOptions,categories:data.categoryOptions};},
 saveProvider(value,{id,revision}={}){const {name,description,website}=value;return marketplaceWrite(root+'/providers'+(id?'/'+segment(id):''),{method:id?'PUT':'POST',body:{name,description,website},...(id?{etag:'"'+revision+'"'}:{})});},
 saveListing(value,{id,revision}={}){const {providerId,name,description,category,access,source,terms,licenseUrl}=value;return marketplaceWrite(root+'/listings'+(id?'/'+segment(id):''),{method:id?'PUT':'POST',body:{providerId,name,description,category,access,source,terms,licenseUrl},...(id?{etag:'"'+revision+'"'}:{})});},
 transition(id,action,revision){return marketplaceWrite(root+'/listings/'+segment(id)+(action==='archive'?'':'/'+action),{method:action==='archive'?'DELETE':'POST',etag:'"'+revision+'"'});},
};
