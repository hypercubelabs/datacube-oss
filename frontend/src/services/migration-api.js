import {change,request,segment} from '../real/api.js';
const base='/v1/migration-projects', item=id=>base+'/'+segment(id);
const write=async(path,body,revision,method='POST')=>(await change(path,{method,body,...(revision?{etag:`"${revision}"`}:{})})).body;
export const migrationApi={
 async list(parentId,signal){const items=[];let after;do{const p=new URLSearchParams({parentId,...(after?{after}:{})});const page=(await request(base+'?'+p,{signal})).body;items.push(...page.items);after=page.next;}while(after);return items;},
 async get(id,trash,signal){return (await request(item(id)+(trash?'?trash=true':''),{signal})).body;},
 create:body=>write(base,body),
 edit:(id,body,rev)=>write(item(id),body,rev,'PUT'),
 upload:(id,body,rev)=>write(item(id)+'/sources',body,rev),
 submit:(id,body,rev)=>write(item(id)+'/analyses',body,rev),
 transition:(id,action,rev)=>write(item(id)+'/'+action,{},rev),
 async report(id,analysisId,signal){return (await request(item(id)+'/analyses/'+segment(analysisId),{signal})).body;},
};
