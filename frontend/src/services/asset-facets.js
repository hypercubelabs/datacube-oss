import {catalogApi} from './catalog-api.js';
import {searchApi} from './search-api.js';
import {permissionsApi} from './permissions-api.js';
import {tagsApi} from './tags-api.js';
import {discoverDomains} from './discover-domains.js';
import {sessionInfo} from '../core/session-info.js';
import {t} from '../core/i18n.js';

export const ASSET_FACETS=['tagAny','domains','locations','owners','certifications'];
export const facetLabel=group=>t('assetFilters.'+group);
const escapeTag=part=>String(part).replaceAll('\\','\\\\').replaceAll(':','\\:');
export const tagFilterValue=(key,value)=>escapeTag(key)+(value===undefined?'':':'+escapeTag(value));
const contains=(value,query)=>String(value).toLocaleLowerCase().includes(query.toLocaleLowerCase());
export async function assetFacetOptions(group,{query='',tagKey='',cursor='',signal}={}){
 const me=sessionInfo.get();
 if(group==='certifications')return {items:['certified','deprecated'].map(value=>({value,label:t('assetFilters.'+value)}))};
 if(group==='owners'){
  const page=await permissionsApi.principals(query,signal,{includeServices:true}),label=me.email?t('assetFilters.me',{name:me.email}):t('assetFilters.meShort');
  const items=page.items.filter(row=>row.id!==me.subjectId&&row.id).map(row=>({value:row.id,label:row.displayName||row.id}));
  if(!query||contains(label,query))items.unshift({value:me.subjectId,label});
  return {items,hint:page.truncated?t('assetFilters.narrow'):''};
 }
 if(group==='domains')return {items:(await discoverDomains.list({signal})).filter(row=>contains(row.name,query)).map(row=>({value:row.name,label:row.name}))};
 if(group==='locations'){
  const page=query.trim()?await searchApi.page({query,kinds:['catalog'],mode:'prefix',sort:'title',limit:100,cursor,signal,labels:false}):await catalogApi.assetPage({cursor,signal});
  const rows=page.items.filter(row=>query.trim()?row.workspaceId===me.workspaceId:!row.storageWorkspaceId||row.storageWorkspaceId===me.workspaceId);
  return {items:rows.map(row=>({value:row.name,label:row.name})),cursor:page.nextCursor||''};
 }
 if(group==='tagAny'){
  const rows=await tagsApi.keys(tagKey||query,signal,tagKey?query:undefined);
  if(tagKey){const values=rows.find(row=>row.key===tagKey)?.values||[];return {items:values.map(value=>({value:tagFilterValue(tagKey,value),label:value||t('assetFilters.emptyValue'),chipLabel:tagKey+': '+(value||t('assetFilters.emptyValue'))})),hint:values.length>=100?t('assetFilters.narrow'):''};}
  return {items:rows.map(row=>({value:tagFilterValue(row.key),label:row.key,childKey:row.values?.length?row.key:''})),hint:rows.length>=200?t('assetFilters.narrow'):''};
 }
 throw new Error(t('assetFilters.invalid'));
}
