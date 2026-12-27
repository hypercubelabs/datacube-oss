// Manage Discover permissions on the server (DAT-248, GOV-05): the policy on the Discover page resource,
// GET/PUT /v1/permissions/discover/page, with mains from GET /v1/principals. Workspace admins and
// elders of Management Discover may grant and revoke; everyone else get 404 and sees no list.
import {phrase} from '../core/i18n.js';
import {request} from '../real/api.js';

const ROLE=phrase('Manage Discover'),PATH='/v1/permissions/discover/page';
const keyOf=principal=>`${principal.kind}:${principal.id}`;
const pending=new Map();
let etag=null;
function rowsOf(body){
 return (Array.isArray(body?.grants)?body.grants:[]).filter(grant=>grant.level==='manage'&&!grant.owner).map(grant=>({principalId:keyOf(grant.principal),principal:{kind:grant.principal.kind,id:grant.principal.id},policyId:grant.policyId,editable:grant.editable!==false,name:grant.principal.displayName||grant.principal.id,kind:grant.principal.kind==='group'?'group':'user',role:ROLE}));
}
async function put(changes){
 const body={changes},identity=`${etag}\n${JSON.stringify(body)}`;
 if(!pending.has(identity))pending.set(identity,crypto.randomUUID());
 const result=await request(PATH,{method:'PUT',body,etag,key:pending.get(identity)});
 pending.delete(identity);etag=result.etag||result.body?.etag||etag;
 return {rows:rowsOf(result.body),canManage:true};
}
export const discoverPermissions={
 /** People, service principals and groups of the workspace that can receive Manage Discover. */
 async principals({signal}={}){
  const body=(await request('/v1/principals',{signal})).body;
  return (Array.isArray(body?.items)?body.items:[]).filter(item=>['human','group','service'].includes(item.kind)).map(item=>({id:keyOf(item),principal:{kind:item.kind,id:item.id},name:item.displayName||item.id,kind:item.kind==='group'?'group':'user'}));
 },
 async get({signal}={}){
  try{const result=await request(PATH,{signal});etag=result.etag||result.body?.etag||null;return {rows:rowsOf(result.body),canManage:true};}
  catch(error){if(error.status===404){etag=null;return {rows:[],canManage:false};}throw error;}
 },
 async grant(principal){if(!principal?.kind||!principal?.id)throw new Error(phrase('Select a principal'));return put([{principal:{kind:principal.kind,id:principal.id},level:'manage'}]);},
 async revoke(row){if(!row?.policyId)throw new Error(phrase('This permission cannot be revoked here'));return put([{principal:row.principal,level:null,policyId:row.policyId}]);},
};
