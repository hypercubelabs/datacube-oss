// The domains of Manage Discover (DAT-248, GOV-03): one source for Discover, the Catalog Add filter › Domain and the Dashboards
// Domain filter. A domain is a governed tag: an item is in it when it has the tag of the domain or the tag domain with its name.
import {request} from '../real/api.js';

const domainTag=key=>/^domain$/i.test(key);
/** Tags as the screens hold them: "key", "key:value", "key=value" or {key,value}. */
function parts(tag){
 if(tag&&typeof tag==='object')return {key:String(tag.key??''),value:tag.value==null?null:String(tag.value)};
 const text=String(tag??''),at=text.search(/[:=]/);
 return at<0?{key:text,value:null,whole:text}:{key:text.slice(0,at),value:text.slice(at+1),whole:text};
}
/** Same rule as the server (domainIdsOfTags in platform/catalog/src/discover.ts). */
export function domainMatchesTags(domain,tags=[]){
 const name=String(domain?.name??'').toLowerCase();if(!name)return false;
 return tags.some(tag=>{const p=parts(tag);if(p.key===domain.tagKey||p.whole===domain.tagKey)return true;return domainTag(p.key)&&String(p.value??'').trim().toLowerCase()===name;});
}
export const discoverDomains={
 async list({signal}={}){const body=(await request('/v1/discover/domains',{signal})).body;return (Array.isArray(body?.items)?body.items:[]).map(d=>({id:d.id,name:d.name,tagKey:d.tagKey}));},
};
