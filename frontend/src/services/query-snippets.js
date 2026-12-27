import {request,change,segment,pagePath} from '../real/api.js';
import {sessionInfo} from '../core/session-info.js';
import {t} from '../core/i18n.js';

export const snippetScope=()=>{const s=sessionInfo.get();return JSON.stringify([s.tenantId,s.workspaceId,s.subjectId,s.groups]);};
async function read(path,options){const scope=snippetScope(),result=await request(path,options);if(scope!==snippetScope())throw new Error(t('snippets.unavailable'));return result.body;}
async function write(path,options){const scope=snippetScope(),result=await change(path,options);if(scope!==snippetScope())throw new Error(t('snippets.unavailable'));return result.body;}
// No data from the prototype is imported, persisted in the browser or used as fallback.
export const querySnippets={
 list({includeDeleted=false,cursor,limit=10,signal,prefix}={}){return read(pagePath('/v1/query-snippets',cursor,limit)+`&includeDeleted=${includeDeleted}`+(prefix?'&prefix='+encodeURIComponent(prefix):''),{signal});},
 get(id,signal){return read('/v1/query-snippets/'+segment(id),{signal});},
 create(body){return write('/v1/query-snippets',{body});},
 update(id,body,{revision}){return write('/v1/query-snippets/'+segment(id),{method:'PUT',body,etag:`"${revision}"`});},
 remove(id,{revision}){return write('/v1/query-snippets/'+segment(id),{method:'DELETE',etag:`"${revision}"`});},
 restore(id,{revision}){return write('/v1/query-snippets/'+segment(id)+'/restore',{etag:`"${revision}"`});},
 async suggestions({signal,prefix}={}){return (await this.list({limit:100,signal,prefix})).items.map(row=>({...row,description:row.description||t('snippets.snippet')}));},
};
