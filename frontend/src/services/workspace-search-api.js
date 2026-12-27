import {searchApi} from './search-api.js';
import {WORKSPACE_SEARCH_TEXT as T} from '../core/workspace-search-strings.js';

const kinds=new Set(['folder','query','dashboard','notebook','file','pipeline','visual-prep','alert','tess_agent']);
// The index and owners revalidate the authorization on each page. Do not
// browse folders or turn search results into editing permissions.
// Visual preparation is marked by the server (kind 'visual-prep') and opens on Visual Data Prep screen.
export async function searchWorkspace(query,{cursor,signal}={}){
 const page=await searchApi.page({query,cursor,signal,limit:200,labels:false});
 const items=page.items.filter(item=>kinds.has(item.kindName));
 const labels={file:'File',tess_agent:'Tess Agent',pipeline:'ETL Pipeline','visual-prep':T.visualPrep};
 for(const item of items)if(labels[item.kindName])item.type=labels[item.kindName];
 return {...page,items};
}
