import {change,request,segment} from '../real/api.js';
const root='/v1/hosted-apps';
const path=name=>root+'/'+segment(name);
const read=async(path,signal)=>(await request(path,{signal})).body;
const write=async(path,body,revision,method='POST')=>(await change(path,{method,...(body===undefined?{}:{body}),...(revision?{etag:`"${revision}"`}:{})})).body;
export const hostedApps={
 list:signal=>read(root,signal),
 get:(name,signal)=>read(path(name),signal),
 deployments:(name,signal)=>read(path(name)+'/deployments',signal),
 logs:(name,signal)=>read(path(name)+'/logs',signal),
 resources:(name,signal)=>read(path(name)+'/resources',signal),
 replaceResources:(name,items,revision)=>write(path(name)+'/resources',{items},revision,'PUT'),
 create:body=>write(root,body),
 deploy:(row,body)=>write(path(row.name)+'/deployments',body,row.revision),
 start:row=>write(path(row.name)+'/start',{},row.revision),
 stop:row=>write(path(row.name)+'/stop',{},row.revision),
 remove:row=>write(path(row.name),undefined,row.revision,'DELETE'),
 ticket:row=>write(path(row.name)+'/tickets',{}),
 // Authorization on user's behalf (OBO): status, owner configuration and person consent. No response brings token.
 userAuthorization:(name,signal)=>read(path(name)+'/user-authorization',signal),
 setUserAuthorization:(row,body,revision)=>write(path(row.name)+'/user-authorization',body,revision,'PUT'),
 acceptUserConsent:(row,scopes)=>write(path(row.name)+'/user-authorization/consent',{scopes},undefined,'PUT'),
 revokeUserConsent:row=>write(path(row.name)+'/user-authorization/consent',undefined,undefined,'DELETE'),
};
