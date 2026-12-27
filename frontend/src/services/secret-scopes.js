import {pagePath,request,segment} from '../real/api.js';

const root='/v1/secret-scopes';
const path=id=>root+'/'+segment(id);
const read=async(path,signal)=>(await request(path,{signal})).body;

export const secretScopes={
 list:signal=>read(root,signal),
 get:(id,signal)=>read(path(id),signal),
 async keys(id,signal){
  const items=[];
  let cursor=null;
  // Each scope has at most a thousand keys. The cursor also validates the revision.
  for(let page=0;page<5;page++){
   const next=await read(pagePath(path(id)+'/keys',cursor,200),signal);
   items.push(...next.items);
   cursor=next.nextCursor;
   if(!cursor)return items;
  }
  throw new Error('secret_scope_key_page_limit');
 },
};
